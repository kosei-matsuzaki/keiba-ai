"""地方の交流重賞は、馬の過去走にだけ使い、対象のレースには混ぜないことのテスト。"""

from __future__ import annotations

from datetime import date

import pytest
from sqlalchemy import select

from core.tracks import is_central_race_id, is_local_race_id
from db.models.entry import Entry
from db.models.horse import Horse
from db.models.jockey import Jockey
from db.models.race import Race, is_central_race
from db.models.trainer import Trainer
from features.builder import build_training_frame
from features.extractors.horse_history import build_horse_history_cache
from features.extractors.jockey import build_jockey_history_cache, compute_jockey_stats
from features.extractors.pedigree import build_pedigree_cache
from features.extractors.trainer import build_trainer_history_cache, compute_trainer_stats
from features.history_sequence import (
    TOKEN_FEATURE_NAMES,
    build_history_sequences,
    build_inference_history,
)
from jobs.ingest_odds import _select_race_ids
from scraper.parsers.common import normalize_race_class
from scraper.parsers.race_calendar import parse_race_ids_from_calendar

CENTRAL_OLD = "202606010111"
LOCAL = "202644070111"  # 大井 7/1 11R
CENTRAL_NEW = "202607040211"


@pytest.fixture()
def seeded(db_session):
    """中央 → 地方の交流重賞 → 中央の順に走った馬 2 頭。"""
    s = db_session
    s.add(Jockey(jockey_id="J1", name="騎手"))
    s.add(Trainer(trainer_id="T1", name="調教師"))
    for h in ("H1", "H2"):
        s.add(Horse(horse_id=h, name=h, sire="父", dam="母"))
    s.flush()
    for rid, day, course, cls in (
        (CENTRAL_OLD, "2026-01-05", "中山", "G3"),
        (LOCAL, "2026-07-01", "大井", "G1"),
        (CENTRAL_NEW, "2026-07-20", "中京", "G1"),
    ):
        s.add(Race(race_id=rid, date=day, course=course, surface="ダ", distance=1800,
                   race_class=cls, n_runners=2, payout_win=200))
        s.flush()
        for i, h in enumerate(("H1", "H2")):
            s.add(Entry(race_id=rid, horse_id=h, post_position=i + 1, jockey_id="J1",
                        trainer_id="T1", finish_position=i + 1, finish_time=110.0 + i,
                        odds_win=2.0 + i, popularity=i + 1))
    s.commit()
    return s


def test_race_id_predicates():
    assert is_central_race_id(CENTRAL_NEW) and not is_local_race_id(CENTRAL_NEW)
    assert is_local_race_id(LOCAL) and not is_central_race_id(LOCAL)
    assert is_local_race_id("202665080401")  # 名前の表に無い帯広も地方


def test_sql_condition_drops_only_local(seeded):
    ids = set(seeded.scalars(select(Race.race_id).where(is_central_race())))
    assert ids == {CENTRAL_OLD, CENTRAL_NEW}


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("帝王賞競走(JpnI)", "G1"),
        ("日本テレビ盃(JpnII)", "G2"),
        ("レパードS(JpnIII)", "G3"),
        ("東京大賞典(GI)", "G1"),
        ("エルムS(GIII)", "G3"),
        ("目黒記念(GII)", "G2"),
        ("ダイヤモンドC(重賞)", "重賞"),
    ],
)
def test_jpn_grades_are_normalized(raw, expected):
    assert normalize_race_class(raw) == expected


def test_calendar_keeps_local_graded_only():
    html = """
      <a href="/race/202406050901/" title="2歳未勝利">2歳未勝利</a>
      <a href="/race/202444062610/" title="C2八組">C2八組</a>
      <a href="/race/202444062611/" title="帝王賞競走(JpnI)">帝王賞競走(JpnI)</a>
      <a href="/race/202444122909/" title="東京大賞典競走(GI)">東京大賞典競走(GI)</a>
      <a href="/race/202435080411/" title="OROカ(重賞)">OROカ(重賞)</a>
    """
    assert parse_race_ids_from_calendar(html) == [
        "202406050901", "202444062611", "202444122909",
    ]


def test_training_frame_targets_central_but_uses_local_history(seeded):
    frame = build_training_frame(seeded, use_cache=False)
    assert set(frame["race_id"]) == {CENTRAL_OLD, CENTRAL_NEW}
    row = frame[(frame["race_id"] == CENTRAL_NEW) & (frame["horse_id"] == "H1")].iloc[0]
    # 前走は中央の 1 月ではなく、地方の 7/1 (19 日前)
    assert row["days_since_last_race"] == 19


def test_history_tokens_include_local_run(seeded):
    i_days = TOKEN_FEATURE_NAMES.index("days_since_prev")
    i_class = TOKEN_FEATURE_NAMES.index("class_rank")
    bulk = build_history_sequences(seeded).seqs[(CENTRAL_NEW, "H1")]
    single = build_inference_history(seeded, ["H1"], date(2026, 7, 20))["H1"]
    for tokens in (bulk, single):
        assert len(tokens) == 2
        assert tokens[-1][i_class] == 8  # JpnI は G1 と同じ
        assert tokens[-1][i_days] == 177


def test_people_and_pedigree_stats_ignore_local(seeded):
    """騎手・調教師・血統の集計は中央だけ。SQL 版と一括版の両方で確かめる。"""
    on = date(2026, 7, 20)
    assert len(build_jockey_history_cache(seeded).df) == 4
    assert len(build_trainer_history_cache(seeded).df) == 4
    assert len(build_pedigree_cache(seeded).by_sire["父"]) == 4
    assert len(build_horse_history_cache(seeded).df) == 6  # 馬の過去走には残す
    # 直近 30 日には地方の 1 走しか無いので、集計できず NaN になる
    recent = compute_jockey_stats(seeded, "J1", on)["jockey_recent_win_rate"]
    assert recent != recent
    rate = compute_trainer_stats(seeded, "T1", on, course="大井")["trainer_course_place_rate"]
    assert rate != rate


def test_odds_backfill_skips_local(seeded):
    assert set(_select_race_ids(seeded, None, None, True, None)) == {CENTRAL_OLD, CENTRAL_NEW}


def test_api_lists_hide_local(api_client):
    from core.paths import db_path
    from db.session import make_engine, session_scope

    engine = make_engine(db_path())
    with session_scope(engine) as s:
        for rid, course in ((LOCAL, "大井"), ("202607010111", "中京")):
            s.add(Race(race_id=rid, date="2026-07-01", course=course, surface="ダ",
                       distance=2000, race_class="G1", name=course, n_runners=1))
    engine.dispose()

    days = api_client.get(
        "/api/races/calendar", params={"from": "2026-07-01", "to": "2026-07-01"}
    ).json()["days"]
    assert days[0]["race_count"] == 1
    assert days[0]["courses"] == ["中京"]
    recent = api_client.get(
        "/api/races/recent", params={"from": "2026-07-01", "to": "2026-07-01"}
    ).json()["races"]
    assert [r["race_id"] for r in recent] == ["202607010111"]
    assert api_client.get("/api/races/coverage").json()["race_count"] == 1


def test_ingest_odds_skips_races_without_confirmed_odds(seeded, monkeypatch):
    """当日以降のレースを「オッズなし」と記録すると、確定後も取得されなくなる。"""
    newest = max(seeded.get(Race, r).date for r in (CENTRAL_OLD, CENTRAL_NEW))
    monkeypatch.setattr("jobs.ingest_odds.today_jst", lambda: date.fromisoformat(newest))
    assert CENTRAL_NEW not in _select_race_ids(seeded, None, None, True, None)
    assert CENTRAL_NEW not in _select_race_ids(seeded, None, "2999-12-31", True, None)
