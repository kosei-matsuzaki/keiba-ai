"""Tests for jobs.capture_odds: schedule building and capture loop (no network)."""

from __future__ import annotations

import json
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest

from db.odds_db import (
    init_odds_db,
    load_odds_snapshots,
    load_race_odds,
    make_odds_engine,
    odds_session_scope,
)
from jobs.capture_odds import (
    ALL_TYPES,
    JST,
    WIN_PLACE_TYPES,
    Capture,
    build_schedule,
    capture_one,
    fetch_post_times,
    fetch_post_times_with_retry,
    run_capture,
)
from scraper import stop_flag
from scraper.stop_flag import ScraperStopped

FIXTURES = Path(__file__).parent / "fixtures"
RID = "202606050401"
POST = "2026-12-19T10:00:00+09:00"


@pytest.fixture
def engine(tmp_path):
    eng = make_odds_engine(tmp_path / "odds.db")
    init_odds_db(eng)
    return eng


@pytest.fixture(autouse=True)
def _clear_stop():
    stop_flag.clear_stopped()
    yield
    stop_flag.clear_stopped()


def _feed(status: str) -> dict[int, dict]:
    def wrap(odds: dict) -> dict:
        return {"status": status, "data": {"official_datetime": "x", "odds": odds}}

    feed = {code: wrap({str(code): {"0102": ["5.0", "0.0", "1"]}}) for code in ALL_TYPES}
    feed[1] = wrap({"1": {"01": ["2.4", "", "1"]}, "2": {"01": ["1.2", "1.5", "1"]}})
    return feed


class FakeClient:
    def __init__(self, feed: dict[int, dict]) -> None:
        self._feed = feed
        self.calls: list[int] = []

    async def fetch(self, url: str, **_kw) -> str:
        code = int(parse_qs(urlparse(url).query)["type"][0])
        self.calls.append(code)
        return json.dumps(self._feed[code])


class FakeClock:
    def __init__(self, now: datetime) -> None:
        self.now = now
        self.slept: list[float] = []

    def __call__(self) -> datetime:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.now += timedelta(seconds=seconds)


def test_schedule_orders_by_time_and_fetches_all_types_only_at_full_offset() -> None:
    now = datetime(2026, 12, 19, 9, 0, tzinfo=JST)
    sched = build_schedule(
        {RID: POST, "202606050402": "2026-12-19T10:30:00+09:00"},
        (30, 10, 5, 3),
        5,
        now,
        60,
    )
    assert [c.at for c in sched] == sorted(c.at for c in sched)
    first = [c for c in sched if c.race_id == RID]
    assert [c.offset_min for c in first] == [30, 10, 5, 3]
    assert {c.offset_min: c.type_codes for c in first}[5] == ALL_TYPES
    assert {c.offset_min: c.type_codes for c in first}[3] == WIN_PLACE_TYPES


def test_schedule_drops_captures_already_late() -> None:
    # 09:55 開始: -5m (09:55) は猶予内、-10m (09:50) は 5 分遅れのため除外する。
    now = datetime(2026, 12, 19, 9, 55, 30, tzinfo=JST)
    sched = build_schedule({RID: POST}, (30, 10, 5, 3), 5, now, 60)
    assert [c.offset_min for c in sched] == [5, 3]


async def test_capture_appends_snapshots_without_touching_race_odds(engine) -> None:
    clock = FakeClock(datetime(2026, 12, 19, 9, 0, tzinfo=JST))
    sched = [
        Capture(datetime(2026, 12, 19, 9, 50, tzinfo=JST), RID, POST, 10, WIN_PLACE_TYPES),
        Capture(datetime(2026, 12, 19, 9, 55, tzinfo=JST), RID, POST, 5, WIN_PLACE_TYPES),
    ]
    counters = await run_capture(
        FakeClient(_feed("middle")), engine, sched, clock=clock, sleep=clock.sleep
    )
    assert counters == {"captured": 2, "empty": 0, "errors": 0}
    assert clock.now >= datetime(2026, 12, 19, 9, 55, tzinfo=JST)
    assert max(clock.slept) <= 5.0  # 停止フラグを確認する間隔

    with odds_session_scope(engine) as s:
        snapshots_written = load_odds_snapshots(s, RID, "単勝")
        assert load_race_odds(s, RID) == {}
    assert snapshots_written
    assert all(post == POST for _, post, _ in snapshots_written)
    assert snapshots_written[0][2] == {"1": [2.4, 0.0, 1]}


async def test_capture_skips_results_after_post(engine) -> None:
    clock = FakeClock(datetime(2026, 12, 19, 10, 5, tzinfo=JST))
    sched = [Capture(datetime(2026, 12, 19, 10, 5, tzinfo=JST), RID, POST, 3, WIN_PLACE_TYPES)]
    counters = await run_capture(
        FakeClient(_feed("result")), engine, sched, clock=clock, sleep=clock.sleep
    )
    assert counters == {"captured": 0, "empty": 1, "errors": 0}
    with odds_session_scope(engine) as s:
        assert load_odds_snapshots(s, RID, "単勝") == []


async def test_stop_flag_aborts_while_waiting(engine) -> None:
    clock = FakeClock(datetime(2026, 12, 19, 9, 0, tzinfo=JST))
    client = FakeClient(_feed("middle"))
    sched = [Capture(datetime(2026, 12, 19, 9, 50, tzinfo=JST), RID, POST, 10, WIN_PLACE_TYPES)]

    async def sleep_then_stop(seconds: float) -> None:
        await clock.sleep(seconds)
        stop_flag.set_stopped()

    with pytest.raises(ScraperStopped):
        await run_capture(client, engine, sched, clock=clock, sleep=sleep_then_stop)
    assert client.calls == []


def test_schedule_without_full_offset_fetches_win_place_only() -> None:
    now = datetime(2026, 12, 19, 9, 0, tzinfo=JST)
    sched = build_schedule({RID: POST}, (10, 3), None, now, 60)
    assert [c.offset_min for c in sched] == [10, 3]
    assert all(c.type_codes == WIN_PLACE_TYPES for c in sched)


def test_full_offset_outside_offsets_is_added() -> None:
    now = datetime(2026, 12, 19, 9, 0, tzinfo=JST)
    sched = build_schedule({RID: POST}, (10, 3), 5, now, 60)
    assert [(c.offset_min, c.type_codes) for c in sched] == [
        (10, WIN_PLACE_TYPES), (5, ALL_TYPES), (3, WIN_PLACE_TYPES)
    ]


async def test_full_capture_stores_every_bet_type(engine) -> None:
    client = FakeClient(_feed("middle"))
    cap = Capture(datetime(2026, 12, 19, 9, 55, tzinfo=JST), RID, POST, 5, ALL_TYPES)
    n = await capture_one(client, engine, cap)
    assert client.calls == list(ALL_TYPES)
    assert n == 8  # type=1 は単勝と複勝の 2 券種
    with odds_session_scope(engine) as s:
        assert load_odds_snapshots(s, RID, "三連単")


class FlakyClient(FakeClient):
    def __init__(self, feed, fail: set[int], exc: Exception) -> None:
        super().__init__(feed)
        self._fail = fail
        self._exc = exc

    async def fetch(self, url: str, **kw) -> str:
        code = int(parse_qs(urlparse(url).query)["type"][0])
        if code in self._fail:
            self.calls.append(code)
            raise self._exc
        return await super().fetch(url, **kw)


async def test_one_failed_bet_type_does_not_drop_the_rest(engine) -> None:
    client = FlakyClient(_feed("middle"), {3}, RuntimeError("503"))
    cap = Capture(datetime(2026, 12, 19, 9, 55, tzinfo=JST), RID, POST, 5, ALL_TYPES)
    n = await capture_one(client, engine, cap)
    assert client.calls == list(ALL_TYPES)
    assert n == 7
    with odds_session_scope(engine) as s:
        assert load_odds_snapshots(s, RID, "枠連") == []
        assert load_odds_snapshots(s, RID, "三連単")


async def test_stop_inside_capture_propagates(engine) -> None:
    client = FlakyClient(_feed("middle"), {1}, ScraperStopped("stop"))
    clock = FakeClock(datetime(2026, 12, 19, 9, 55, tzinfo=JST))
    sched = [Capture(clock.now, RID, POST, 5, ALL_TYPES)]
    with pytest.raises(ScraperStopped):
        await run_capture(client, engine, sched, clock=clock, sleep=clock.sleep)
    assert client.calls == [1]


class ListClient:
    def __init__(self, pages: list) -> None:
        self._pages = pages
        self.calls = 0

    async def fetch(self, url: str, **_kw) -> str:
        page = self._pages[min(self.calls, len(self._pages) - 1)]
        self.calls += 1
        if isinstance(page, Exception):
            raise page
        return page


async def test_post_times_from_race_list() -> None:
    html = (FIXTURES / "race_card_calendar_20261213.html").read_text(encoding="utf-8")
    times = await fetch_post_times(ListClient([html]), "2026-12-13")
    assert len(times) == 36


async def test_no_kaisai_day_returns_empty() -> None:
    html = '<div class="RaceList_Box"></div>'
    assert await fetch_post_times(ListClient([html]), "2026-12-16") == {}


async def test_races_without_any_time_is_an_error() -> None:
    html = (
        '<ul><li class="RaceList_DataItem"><a href="../race/shutuba.html?race_id=202606050501">'
        '<span class="RaceList_Itemtime"> </span></a></li></ul>'
    )
    with pytest.raises(RuntimeError):
        await fetch_post_times(ListClient([html]), "2026-12-19")


async def test_race_list_is_retried() -> None:
    html = (FIXTURES / "race_card_calendar_20261213.html").read_text(encoding="utf-8")
    client = ListClient([RuntimeError("502"), html])
    clock = FakeClock(datetime(2026, 12, 13, 9, 0, tzinfo=JST))
    times = await fetch_post_times_with_retry(
        client, "2026-12-13", clock=clock, sleep=clock.sleep
    )
    assert len(times) == 36
    assert client.calls == 2
    assert sum(clock.slept) >= 300
