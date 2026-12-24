"""Tests for jobs.ingest_odds resume / no-odds handling (no network)."""

from __future__ import annotations

import json
from urllib.parse import parse_qs, urlparse

import pytest

from db.odds_db import (
    fetched_bet_types,
    init_odds_db,
    load_odds_snapshots,
    load_race_odds,
    make_odds_engine,
    odds_session_scope,
    upsert_race_odds,
)
from jobs.ingest_odds import _ingest_race, ingest_live_odds_for_race
from scraper.parsers.odds import parse_odds_payload

RID = "201906010101"


def _full_feed() -> dict[int, dict]:
    """Canned JSON keyed by netkeiba type for a 3-horse race."""
    def wrap(odds: dict) -> dict:
        return {"status": "result", "data": {"official_datetime": "2019-x", "odds": odds}}

    return {
        1: wrap({"1": {"01": ["2.0", "0.0", "1"]}, "2": {"01": ["1.1", "1.3", "1"]}}),
        3: wrap({"3": {"0102": ["3.0", "0.0", "1"]}}),
        4: wrap({"4": {"0102": ["5.0", "0.0", "1"]}}),
        5: wrap({"5": {"0102": ["2.0", "3.0", "1"]}}),
        6: wrap({"6": {"0102": ["8.0", "0.0", "1"]}}),
        7: wrap({"7": {"010203": ["20.0", "0.0", "1"]}}),
        8: wrap({"8": {"010203": ["50.0", "0.0", "1"]}}),
    }


class FakeClient:
    def __init__(self, feed: dict[int, dict]) -> None:
        self._feed = feed
        self.calls: list[int] = []

    async def fetch(self, url: str, **_kw) -> str:
        type_code = int(parse_qs(urlparse(url).query)["type"][0])
        self.calls.append(type_code)
        return json.dumps(self._feed[type_code])


@pytest.fixture
def engine(tmp_path):
    eng = make_odds_engine(tmp_path / "odds.db")
    init_odds_db(eng)
    return eng


async def test_full_ingest_stores_all_bet_types(engine) -> None:
    client = FakeClient(_full_feed())
    status = await _ingest_race(client, engine, RID)
    assert status == "done"
    with odds_session_scope(engine) as s:
        loaded = load_race_odds(s, RID)
    assert set(loaded) == {"単勝", "複勝", "枠連", "馬連", "ワイド", "馬単", "三連複", "三連単"}
    assert loaded["三連単"] == {"1→2→3": [50.0, 0.0, 1]}
    assert client.calls == [1, 3, 4, 5, 6, 7, 8]


async def test_second_run_skips_without_fetching(engine) -> None:
    await _ingest_race(FakeClient(_full_feed()), engine, RID)
    client2 = FakeClient(_full_feed())
    status = await _ingest_race(client2, engine, RID)
    assert status == "resumed_skip"
    assert client2.calls == []  # nothing re-fetched


async def test_partial_resume_only_fetches_missing(engine) -> None:
    # Simulate an interrupted run where only 単複 (type=1) got stored.
    _, parsed = parse_odds_payload(_full_feed()[1])
    with odds_session_scope(engine) as s:
        for bt, combos in parsed.items():
            upsert_race_odds(s, RID, bt, "dt", combos)

    client = FakeClient(_full_feed())
    status = await _ingest_race(client, engine, RID)
    assert status == "done"
    # type=1 already had 単複 → not re-fetched; the rest are.
    assert client.calls == [3, 4, 5, 6, 7, 8]


def _live_feed() -> dict[int, dict]:
    """status="middle"（発走前のライブオッズ）の feed。単勝には人気を含む。"""
    def wrap(odds: dict) -> dict:
        return {"status": "middle", "data": {"official_datetime": "2026-x", "odds": odds}}

    return {
        1: wrap({"1": {"01": ["2.4", "", "1"], "02": ["5.5", "", "2"]},
                 "2": {"01": ["1.2", "1.5", "1"]}}),
        3: wrap({"3": {"0102": ["3.0", "0.0", "1"]}}),
        4: wrap({"4": {"0102": ["5.0", "0.0", "1"]}}),
        5: wrap({"5": {"0102": ["2.0", "3.0", "1"]}}),
        6: wrap({"6": {"0102": ["8.0", "0.0", "1"]}}),
        7: wrap({"7": {"010203": ["20.0", "0.0", "1"]}}),
        8: wrap({"8": {"010203": ["50.0", "0.0", "1"]}}),
    }


async def test_live_ingest_stores_all_bet_types_and_returns_win_map(engine) -> None:
    """ライブオッズ (status=middle) でも全券種が odds.db に保存され、type=1 から取得した
    単勝オッズ・人気が返ること（出馬表 ingest が entries に反映するため）。"""
    client = FakeClient(_live_feed())
    win_map = await ingest_live_odds_for_race(client, engine, RID)

    with odds_session_scope(engine) as s:
        loaded = load_race_odds(s, RID)
    assert set(loaded) == {"単勝", "複勝", "枠連", "馬連", "ワイド", "馬単", "三連複", "三連単"}
    assert loaded["三連単"] == {"1→2→3": [50.0, 0.0, 1]}
    assert win_map[1] == (2.4, 1)
    assert win_map[2] == (5.5, 2)
    assert client.calls == [1, 3, 4, 5, 6, 7, 8]


async def test_live_ingest_overwrites_existing_no_resume_skip(engine) -> None:
    """ライブ取得は resume-skip せず、毎回上書きして最新のオッズに更新する。"""
    with odds_session_scope(engine) as s:
        upsert_race_odds(s, RID, "単勝", "old", {"1": [9.9, 0.0, 9]})

    await ingest_live_odds_for_race(FakeClient(_live_feed()), engine, RID)

    with odds_session_scope(engine) as s:
        loaded = load_race_odds(s, RID)
    assert loaded["単勝"]["1"] == [2.4, 0.0, 1]  # 古い値は上書きされる


async def test_confirmed_backfill_overwrites_live_rows(engine) -> None:
    """発走前ライブ行 (is_confirmed=0) は確定バックフィルで skip されず、確定値に更新される。

    この動作がないと、ライブ取得で全券種を保存したレースを後の確定バックフィルが
    resume-skip し、暫定オッズが残り続ける（odds.db の値が確定値だと保証できなくなる）。
    """
    from sqlalchemy import select

    from db.odds_db import RaceOdds

    # 1) ライブ取得で全券種を保存（is_confirmed=0）
    await ingest_live_odds_for_race(FakeClient(_live_feed()), engine, RID)
    with odds_session_scope(engine) as s:
        # 行は存在するが confirmed_only では「未取得」として扱う
        assert "馬連" in fetched_bet_types(s, RID)
        assert fetched_bet_types(s, RID, confirmed_only=True) == set()

    # 2) 確定バックフィルは skip せずに再取得し、確定値で上書きする
    status = await _ingest_race(FakeClient(_full_feed()), engine, RID)
    assert status == "done"

    with odds_session_scope(engine) as s:
        rows = s.execute(select(RaceOdds).where(RaceOdds.race_id == RID)).scalars().all()
    assert rows and all(r.is_confirmed == 1 for r in rows)  # 全行が確定済みになる


async def test_confirmed_rows_are_resume_skipped(engine) -> None:
    """確定行 (is_confirmed=1) は従来どおり resume-skip される（再取得しない）。"""
    await _ingest_race(FakeClient(_full_feed()), engine, RID)  # 確定保存
    client2 = FakeClient(_full_feed())
    assert await _ingest_race(client2, engine, RID) == "resumed_skip"
    assert client2.calls == []


async def test_no_odds_writes_sentinel_and_skips_on_rerun(engine) -> None:
    empty = {"status": "result", "data": {"official_datetime": None, "odds": {}}}
    client = FakeClient({t: empty for t in (1, 3, 4, 5, 6, 7, 8)})
    status = await _ingest_race(client, engine, RID)
    assert status == "no_odds"
    assert client.calls == [1]  # stops after type=1 comes back empty
    with odds_session_scope(engine) as s:
        assert "__none__" in fetched_bet_types(s, RID)

    client2 = FakeClient({t: empty for t in (1, 3, 4, 5, 6, 7, 8)})
    assert await _ingest_race(client2, engine, RID) == "resumed_skip"
    assert client2.calls == []


async def test_live_ingest_keeps_snapshots_that_backfill_cannot_overwrite(engine) -> None:
    """ライブ取得は snapshot を保存し、確定バックフィルの後も判断時点の値を取得できること。"""
    post = "2026-12-19T10:00:00+09:00"
    await ingest_live_odds_for_race(FakeClient(_live_feed()), engine, RID, post_time=post)
    await _ingest_race(FakeClient(_full_feed()), engine, RID)

    with odds_session_scope(engine) as s:
        assert load_race_odds(s, RID)["単勝"]["1"] == [2.0, 0.0, 1]  # 確定値
        snaps = load_odds_snapshots(s, RID, "単勝")
    assert len(snaps) == 1
    _, snap_post, combos = snaps[0]
    assert snap_post == post
    assert combos["1"] == [2.4, 0.0, 1]  # 発走前の値


async def test_live_ingest_after_post_does_not_record_snapshot(engine) -> None:
    await ingest_live_odds_for_race(FakeClient(_full_feed()), engine, RID)
    with odds_session_scope(engine) as s:
        assert load_odds_snapshots(s, RID, "単勝") == []
