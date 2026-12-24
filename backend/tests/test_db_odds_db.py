"""Tests for db.odds_db: schema, (de)compression, upsert/resume/load."""

from __future__ import annotations

import pytest

from db.odds_db import (
    append_odds_snapshot,
    compress_odds,
    decompress_odds,
    fetched_bet_types,
    init_odds_db,
    load_odds_snapshots,
    load_race_odds,
    make_odds_engine,
    odds_session_scope,
    upsert_race_odds,
)


@pytest.fixture
def engine(tmp_path):
    eng = make_odds_engine(tmp_path / "odds.db")
    init_odds_db(eng)
    return eng


def test_compress_roundtrip() -> None:
    combos = {"1-2": [22.7, 0.0, 8], "1-3": [73.5, 0.0, 21]}
    assert decompress_odds(compress_odds(combos)) == combos


def test_upsert_and_load(engine) -> None:
    with odds_session_scope(engine) as s:
        upsert_race_odds(s, "RID1", "馬連", "2025-12-14 11:23:52", {"1-2": [22.7, 0.0, 8]})
        upsert_race_odds(s, "RID1", "ワイド", "2025-12-14 11:23:52", {"1-2": [7.2, 8.6, 8]})

    with odds_session_scope(engine) as s:
        loaded = load_race_odds(s, "RID1")
    assert loaded == {"馬連": {"1-2": [22.7, 0.0, 8]}, "ワイド": {"1-2": [7.2, 8.6, 8]}}


def test_upsert_replaces_existing(engine) -> None:
    with odds_session_scope(engine) as s:
        upsert_race_odds(s, "RID1", "馬連", None, {"1-2": [10.0, 0.0, 1]})
    with odds_session_scope(engine) as s:
        upsert_race_odds(s, "RID1", "馬連", "dt", {"1-2": [22.7, 0.0, 8], "1-3": [5.0, 0.0, 2]})
    with odds_session_scope(engine) as s:
        loaded = load_race_odds(s, "RID1")
    assert loaded["馬連"] == {"1-2": [22.7, 0.0, 8], "1-3": [5.0, 0.0, 2]}


def test_fetched_bet_types_for_resume(engine) -> None:
    with odds_session_scope(engine) as s:
        upsert_race_odds(s, "RID1", "馬連", None, {"1-2": [1.0, 0.0, 1]})
        upsert_race_odds(s, "RID1", "三連単", None, {"1→2→3": [1.0, 0.0, 1]})
        upsert_race_odds(s, "RID2", "馬連", None, {"1-2": [1.0, 0.0, 1]})
    with odds_session_scope(engine) as s:
        assert fetched_bet_types(s, "RID1") == {"馬連", "三連単"}
        assert fetched_bet_types(s, "RID2") == {"馬連"}
        assert fetched_bet_types(s, "RID_MISSING") == set()


def test_load_missing_race_empty(engine) -> None:
    with odds_session_scope(engine) as s:
        assert load_race_odds(s, "NOPE") == {}


def test_snapshots_accumulate_and_are_separate_from_race_odds(engine) -> None:
    post = "2026-12-19T10:00:00+09:00"
    with odds_session_scope(engine) as s:
        append_odds_snapshot(
            s, "RID1", "単勝", None, {"1": [3.0, 0.0, 1]},
            post_time=post, fetched_at="2026-12-19T00:30:00+00:00",
        )
        append_odds_snapshot(
            s, "RID1", "単勝", None, {"1": [2.5, 0.0, 1]},
            post_time=post, fetched_at="2026-12-19T00:55:00+00:00",
        )
        upsert_race_odds(s, "RID1", "単勝", "final", {"1": [2.2, 0.0, 1]})

    with odds_session_scope(engine) as s:
        snaps = load_odds_snapshots(s, "RID1", "単勝")
        latest = load_race_odds(s, "RID1")
        resume = fetched_bet_types(s, "RID1", confirmed_only=True)
    assert [(f, c["1"][0]) for f, _, c in snaps] == [
        ("2026-12-19T00:30:00+00:00", 3.0),
        ("2026-12-19T00:55:00+00:00", 2.5),
    ]
    assert all(p == post for _, p, _ in snaps)
    assert latest["単勝"]["1"][0] == 2.2
    assert resume == {"単勝"}  # snapshot は resume 判定の対象外


def test_init_adds_snapshot_table_to_existing_db(tmp_path) -> None:
    """snapshot テーブルが無い既存の odds.db にも、init でテーブルが追加されること。"""
    import sqlite3

    path = tmp_path / "old.db"
    con = sqlite3.connect(path)
    con.execute(
        "CREATE TABLE race_odds (race_id TEXT, bet_type TEXT, official_datetime TEXT,"
        " n_combos INTEGER, data BLOB, fetched_at TEXT, PRIMARY KEY (race_id, bet_type))"
    )
    con.commit()
    con.close()

    eng = make_odds_engine(path)
    init_odds_db(eng)
    with odds_session_scope(eng) as s:
        append_odds_snapshot(s, "RID1", "単勝", None, {"1": [3.0, 0.0, 1]}, post_time="p")
    with odds_session_scope(eng) as s:
        assert len(load_odds_snapshots(s, "RID1", "単勝")) == 1
