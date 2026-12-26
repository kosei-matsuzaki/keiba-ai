"""JRA-VAN の時系列オッズの取得・解析・比較 (JV-Link は使わず、同じ応答をする代役で確かめる)。"""

from __future__ import annotations

import gzip
import math
from datetime import datetime, timedelta

import numpy as np
import pandas as pd
import pytest
from sqlalchemy import select

from ai.edge import timing
from ai.edge.model import VARIANTS
from db.base import Base
from db.jravan_db import (
    OddsLive,
    iter_series,
    make_jravan_engine,
    parse_win_place,
    save_series,
    saved_races,
)
from db.models.race import Race
from db.odds_db import odds_session_scope
from db.session import make_engine, session_scope
from jobs import fetch_jravan_odds as job
from jobs import record_jravan_odds as record
from scraper import stop_flag
from scraper.jvlink import ALL_ODDS, QUINELLA, WIN_PLACE, JVLink, JVLinkError, race_key

POST = datetime(2026, 12, 20, 15, 40)
RID = "202606050811"


def o1(stamp: str, odds: dict[int, tuple[str, str, str]], kind: str = "1") -> bytes:
    """仕様書の配置どおりの O1 レコード (962 バイト)。"""
    head = f"O1{kind}20261220" + "2026122006050811" + stamp + "1616" + "777" + "3"
    win = "".join(f"{no:02}{odds[no][0]}01" if no in odds else " " * 8 for no in range(1, 29))
    place = "".join(f"{no:02}{odds[no][1]}{odds[no][2]}01" if no in odds else " " * 12 for no in range(1, 29))
    record = (head + win + place + " " * (36 * 9) + "0" * 33 + "\r\n").encode("ascii")
    assert len(record) == 962
    return record


class FakeCom:
    """``answers`` は {(種別, キー): レコードのリスト | エラーコード}。"""

    def __init__(self, answers: dict) -> None:
        self.answers, self.opened, self.calls = answers, False, []

    def JVInit(self, _sid):  # noqa: N802
        return 0

    def JVRTOpen(self, spec, key):  # noqa: N802
        assert not self.opened, "前回の取得が閉じられていない"
        self.opened = True
        self.calls.append((spec, key))
        answer = self.answers.get((spec, key), -1)
        if isinstance(answer, int):
            return answer
        self.queue = [(-3, None, ""), *[(len(r), memoryview(r + b"\0" * 9), "f") for r in answer], (-1, None, "f"), (0, None, "")]
        return 0

    def JVGets(self, _buff, _size, _name):  # noqa: N802
        return self.queue.pop(0)

    def JVClose(self):  # noqa: N802
        self.opened = False
        return 0


@pytest.fixture(autouse=True)
def _quick(monkeypatch):
    monkeypatch.setattr("scraper.jvlink._DOWNLOADING_WAIT", 0)
    stop_flag.clear_stopped()
    yield
    stop_flag.clear_stopped()


@pytest.fixture
def store(tmp_path):
    return make_jravan_engine(tmp_path / "jravan.db")


def test_parse_reads_odds_and_skips_unavailable_horses():
    parsed = parse_win_place(
        o1("12201531", {1: ("0024", "0011", "0015"), 2: ("----", "----", "----"), 3: ("9999", "0999", "1203"),
                        4: ("****", "****", "****"), 5: ("0000", "0000", "0000")}),
        POST,
    )
    assert parsed.announced_at == datetime(2026, 12, 20, 15, 31)
    assert parsed.odds == {1: (2.4, 1.1, 1.5), 3: (999.9, 99.9, 120.3)}


def test_confirmed_record_has_no_time_and_is_ignored():
    assert parse_win_place(o1("00000000", {1: ("0024", "0011", "0015")}, kind="4"), POST) is None


def test_new_year_race_uses_the_previous_year_for_december_odds():
    race = datetime(2027, 1, 5, 9, 50)
    assert parse_win_place(o1("12311900", {1: ("0024", "0011", "0015")}), race).announced_at.year == 2026


def test_race_key():
    assert race_key(RID, "2026-12-20") == "2026122006050811"
    with pytest.raises(ValueError):
        race_key("2026", "2026-12-20")


def test_fetch_returns_records_without_the_buffer_padding_and_closes():
    records = [o1("12201531", {1: ("0024", "0011", "0015")}), o1("12201536", {1: ("0022", "0011", "0014")})]
    com = FakeCom({(WIN_PLACE, "k"): records, (WIN_PLACE, "bad"): -303})
    link = JVLink(com)
    assert link.fetch(WIN_PLACE, "k") == records
    assert link.fetch(WIN_PLACE, "none") == []
    with pytest.raises(JVLinkError, match="利用キー") as e:
        link.fetch(WIN_PLACE, "bad")
    assert not e.value.transient and not com.opened


def _races(days: int, per_day: int = 2) -> list[tuple[str, str]]:
    return [(f"2026060508{r:02}", f"2026-12-{28 - d:02}") for d in range(days) for r in range(1 + d * per_day, 1 + (d + 1) * per_day)]


def test_run_fetch_saves_resumes_and_stops_outside_the_period(store, monkeypatch):
    races = _races(12)
    posts = {r: datetime.fromisoformat(d + "T15:40:00") for r, d in races}
    record = o1("12201531", {1: ("0024", "0011", "0015")})
    com = FakeCom({(WIN_PLACE, race_key(r, d)): [record] for r, d in races[:4]})
    assert job.run_fetch(JVLink(com), races, posts, store, pause=0)["saved"] == 4
    assert len(com.calls) == 4 + 2 * job._EMPTY_DAYS  # 残りの開催日は問い合わせない
    com.calls.clear()
    job.run_fetch(JVLink(com), races, posts, store, pause=0)
    assert not {k for _, k in com.calls} & {race_key(r, d) for r, d in races[:4]}
    with odds_session_scope(store) as s:
        assert saved_races(s, WIN_PLACE) == {r for r, _ in races[:4]}
        assert not saved_races(s, QUINELLA)


def test_without_all_only_the_latest_day_is_requested():
    races = _races(3)
    assert job.latest_day(races) == races[:2]
    assert job.latest_day([]) == []


def test_run_fetch_obeys_the_stop_flag(store, monkeypatch):
    com = FakeCom({})
    stop_flag.set_stopped()
    job.run_fetch(JVLink(com), _races(2), {r: POST for r, _ in _races(2)}, store, pause=0)
    assert com.calls == []


def test_transient_errors_are_retried_and_others_are_not(store, monkeypatch):
    waits = []
    for code, calls in ((-421, job._RETRIES), (-301, 1)):
        com = FakeCom({(WIN_PLACE, race_key(RID, "2026-12-20")): code})
        with pytest.raises(JVLinkError):
            job.run_fetch(JVLink(com), [(RID, "2026-12-20")], {RID: POST}, store, sleep=waits.append)
        assert len(com.calls) == calls
    assert len(waits) == job._RETRIES - 1


def test_post_times_come_from_the_database_and_racing_hours_are_avoided(tmp_path, store):
    engine = make_engine(tmp_path / "k.db")
    Base.metadata.create_all(engine)
    with session_scope(engine) as s:
        s.add(Race(race_id=RID, date="2026-12-20", course="中山", surface="芝", distance=2500, post_time="2026-12-20T15:40:00+09:00"))
        s.commit()
    assert job.post_times(engine, [(RID, "2026-12-20")]) == {RID: POST}
    assert job.racing_now(engine, datetime(2026, 12, 20, 9))
    assert not job.racing_now(engine, datetime(2026, 12, 20, 17))
    assert not job.racing_now(engine, datetime(2026, 12, 21, 12))

    com, answers, waits = FakeCom({}), [True, True, False], []
    job.run_fetch(JVLink(com), [(RID, "2026-12-20")], {RID: POST}, store, sleep=waits.append, busy=lambda: answers.pop(0))
    assert waits.count(job._BUSY_SECONDS) == 2 and len(com.calls) == 1


def test_snapshots_use_only_odds_announced_by_the_decision_time(store):
    one = {1: ("0024", "0011", "0015")}
    records = [o1("12201524", one), o1("12201533", {1: ("0030", "0012", "0016")}), o1("12201538", {1: ("0050", "0020", "0030")}),
               o1("00000000", {1: ("0099", "0040", "0050")}, kind="4")]
    with odds_session_scope(store) as s:
        save_series(s, RID, WIN_PLACE, POST, records)
        assert [r for *_, r in iter_series(s, WIN_PLACE)] == [records]
    got = timing.snapshots(store, (30, 10, 5, 2)).set_index("offset")
    assert 30 not in got.index  # 30 分前までに発表された値が無い
    assert got["snap_win"].to_dict() == {10: 2.4, 5: 3.0, 2: 5.0}
    assert got["minutes"].to_dict() == {10: 16, 5: 7, 2: 2}


def _runners() -> pd.DataFrame:
    df = pd.DataFrame({"race_id": ["a"] * 3 + ["b"] * 2, "no": [1, 2, 3, 1, 2], "win_odds": [2.0, 4.0, 8.0, 1.6, 2.4]})
    inv = 1 / df["win_odds"]
    df["win_share"] = inv / inv.groupby(df["race_id"]).transform("sum")
    for c in VARIANTS["full"]:
        if c != "win_share":
            df[c] = df["win_share"] * (3 if c in ("trio_any", "wide_any") else 1)
    return df


def _snap(df: pd.DataFrame, win: list[float]) -> pd.DataFrame:
    return df[["race_id", "no"]].assign(snap_win=win, snap_low=1.5, snap_high=2.5)


def test_at_snapshot_moves_every_share_and_keeps_race_totals():
    df = _runners()
    out = timing.at_snapshot(df, _snap(df, [4.0, 4.0, 8.0, 1.6, 2.4]))
    assert out["win_odds"].tolist() == [4.0, 4.0, 8.0, 1.6, 2.4]
    assert np.allclose(out["win_share"], [0.4, 0.4, 0.2, 0.6, 0.4])
    assert np.allclose(out["trio_any"], out["win_share"] * 3)
    assert np.allclose(out.groupby("race_id")["wide_any"].sum(), df.groupby("race_id")["wide_any"].sum())
    assert (out["place_low"] == 1.5).all()


def test_at_snapshot_drops_races_with_missing_horses():
    df = _runners()
    assert set(timing.at_snapshot(df, _snap(df, [4.0, math.nan, 8.0, 1.6, 2.4]))["race_id"]) == {"b"}


def test_compare_counts_agreement_with_confirmed_picks():
    base = pd.DataFrame({
        "race_id": "a", "no": [1, 2, 3], "variant": "win_place", "date": "2026-12-20",
        "pay_win": [5.0, 0.0, 0.0], "pay_place": [2.0, 0.0, 0.0], "place_payout": 2.0, "ev_place": 0.5,
    })
    final = base.assign(offset=0, win_odds=[5.0, 10.0, 20.0], ev_win=[1.2, 0.9, 1.0])
    before = base.assign(offset=5, win_odds=[6.0, 12.0, 20.0], ev_win=[1.4, 1.1, 1.0])
    rows = {(r["offset"], r["bet"]): r for r in timing.compare(pd.concat([final, before], ignore_index=True))}
    assert rows[0, "win"]["bets"] == 1 and rows[0, "win"]["roi"] == 5.0
    assert rows[5, "win"]["bets"] == 2 and rows[5, "win"]["roi"] == 2.5
    assert rows[5, "win"]["still_picked"] == 0.5
    assert rows[5, "win"]["picked_move"] == pytest.approx(5 / 6, abs=1e-3)
    assert rows[5, "place"]["bets"] == 0 and rows[5, "place"]["roi"] is None


# ── 開催中の記録 ──────────────────────────────────────────────────────────────


@pytest.fixture
def raceday_db(tmp_path):
    engine = make_engine(tmp_path / "keiba.db")
    Base.metadata.create_all(engine)
    with session_scope(engine) as s:
        for rid, post in [(RID, "2026-12-20T15:40:00+09:00"), ("202654050811", "2026-12-20T15:40:00+09:00")]:
            s.add(Race(race_id=rid, date="2026-12-20", course="中山", surface="芝", distance=2000, post_time=post))
    return engine


def _live(kind: str) -> list[bytes]:
    head = f"{kind}20261220".encode()
    return [f"O{i}".encode() + head + b" " * i + b"\r\n" for i in range(1, 7)]


def test_recorder_saves_every_minute_until_the_final_odds(raceday_db, store):
    key = (ALL_ODDS, race_key(RID, "2026-12-20"))
    com = FakeCom({key: _live("1")})
    rec = record.Recorder(lambda: JVLink(com), raceday_db, store, ["2026-12-20"])

    assert rec.tick(POST - timedelta(minutes=11))
    assert com.calls == []  # 10 分前より早い時刻には取得しない
    assert rec.tick(POST - timedelta(minutes=10))
    assert rec.tick(POST - timedelta(minutes=9, seconds=30))
    assert com.calls == [key]  # 1 分たつまで取得しない。地方のレースも取得しない

    com.answers[key] = -421  # サーバーのエラーは次の回に取得し直す
    assert rec.tick(POST - timedelta(minutes=8))
    com.answers[key] = _live("3")
    assert rec.tick(POST + timedelta(minutes=1))
    assert rec.tick(POST + timedelta(minutes=3))
    assert len(com.calls) == 3  # 最終オッズを保存した後は取得しない
    assert rec.saved == 2
    assert not rec.tick(POST + timedelta(minutes=11))

    with odds_session_scope(store) as s:
        rows = s.scalars(select(OddsLive).order_by(OddsLive.kind)).all()
        assert {r.kind for r in rows} == {f"O{i}" for i in range(1, 7)}
        assert gzip.decompress(rows[0].data)[:2] == b"O1"


def test_recorder_follows_a_changed_post_time(raceday_db, store):
    com = FakeCom({(ALL_ODDS, race_key(RID, "2026-12-20")): _live("1")})
    rec = record.Recorder(lambda: JVLink(com), raceday_db, store, ["2026-12-20"])
    assert rec.tick(POST - timedelta(minutes=12))
    with session_scope(raceday_db) as s:
        s.get(Race, RID).post_time = "2026-12-20T16:00:00+09:00"
    assert rec.tick(POST - timedelta(minutes=10))
    assert com.calls == []
    assert rec.tick(POST + timedelta(minutes=11))
    assert len(com.calls) == 1


def test_is_final():
    assert record.is_final(_live("3"))
    assert not record.is_final(_live("1"))
    assert not record.is_final(_live("2"))  # 前日売最終は、当日も発売が続く
    assert not record.is_final([])
