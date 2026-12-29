"""シミュレーション用データ (ai/edge/simulation) のテスト。"""

import itertools

import pandas as pd
import pytest
from sqlalchemy.orm import Session

from ai.edge import simulation
from core.paths import db_path
from db.models.race import Race
from db.session import make_engine

A, B = "202606050811", "202601010101"


@pytest.fixture
def data(app_with_temp_db):
    engine = make_engine(db_path())
    with Session(engine) as s:
        s.add(Race(race_id=A, date="2026-12-26", course="中山", surface="芝", distance=2500, race_class="G1",
                   track_condition="良", name="有馬記念(G1)"))
        s.add(Race(race_id=B, date="2026-07-25", course="札幌", surface="ダ", distance=1000, race_class="未勝利",
                   track_condition="稍", name="3歳未勝利"))
        s.commit()
    wf = pd.DataFrame(
        [
            # race, no, odds, place_payout, p_win, p_top3, ev_win, ev_place, pay_win, pay_place
            (A, 1, 2.0, 1.2, 0.40, 0.70, 0.80, 0.90, 0.0, 1.1),
            (A, 2, 10.0, 2.0, 0.11, 0.35, 1.10, 1.05, 10.0, 2.4),
            (A, 3, 70.0, 9.0, 0.05, 0.10, 3.50, 1.01, 0.0, 0.0),
            (B, 1, 3.0, 2.0, 0.30, 0.60, 0.90, 1.0499, 0.0, 1.3),
            (B, 2, 4.0, 2.0, 0.35, 0.50, 1.40, 0.95, 4.0, 1.5),
        ],
        columns=["race_id", "no", "win_odds", "place_payout", "p_win", "p_top3", "ev_win", "ev_place", "pay_win", "pay_place"],
    ).astype({"ev_win": "float32", "ev_place": "float32"})
    combos = pd.DataFrame(
        [(A, "trio", 1.25, 200, 31.4), (B, "trio", 1.5, 100, 0.0), ("202699999999", "trio", 1.5, 100, 0.0)],
        columns=["race_id", "bet", "ev", "stake", "pay"],
    )
    return simulation.build(engine, wf, combos)


def rows(data, method, bet):
    return next(r for r in data["rows"] if (r["method"], r["bet"]) == (method, bet))


def test_races_are_sorted_by_date_and_labelled(data):
    assert (data["days"], data["races_per_day"]) == (["2026-07-25", "2026-12-26"], [1, 1])

    def labels(dim):
        d = data["race_dims"][dim]
        return [d["labels"][int(c)] for c in d["codes"]]

    assert labels("course") == ["札幌", "中山"]
    assert labels("class") == ["未勝利", "G1"]
    assert labels("surface") == ["ダート", "芝"]
    assert labels("distance") == ["1300m以下", "2100m以上"]
    assert labels("going") == ["稍重", "良"]


def test_only_bets_with_a_stake_are_listed(data):
    """期待値が 1.0 を超えても、100 円に満たない馬は含めない。単勝 60 倍以上の馬も対象にする。"""
    win, place = rows(data, "edge", "win"), rows(data, "edge", "place")
    assert (win["level"], win["pay"], win["stake"]) == ([140, 110, 350], [40, 100, 0], [5, 1, 4])
    assert (place["level"], place["pay"], place["stake"]) == ([104, 105], [13, 24], [5, 5])
    assert list(itertools.accumulate(place["race"])) == [0, 1]


def test_combos_are_listed_without_the_odds_of_a_single_horse(data):
    trio = rows(data, "edge", "trio")
    assert (trio["level"], trio["pay"], trio["stake"]) == ([150, 125], [0, 314], [1, 2])
    assert (list(itertools.accumulate(trio["race"])), trio["odds"], trio["rank"]) == ([0, 1], "--", "--")
    assert data["rules"]["trio"] == 1.0
    assert rows(data, "edge", "exacta")["pay"] == []


def test_baselines_have_one_row_per_race(data):
    assert rows(data, "favorite", "place")["pay"] == [13, 11]
    assert rows(data, "top_pick", "win")["pay"] == [40, 0]
    assert "level" not in rows(data, "favorite", "win")


@pytest.mark.parametrize(
    ("race_class", "name", "expected"),
    [
        (None, "3歳以上500万下", "1勝クラス"), (None, "4歳以上1000万下", "2勝クラス"),
        (None, "名古屋城ステークス(3勝)", "3勝クラス"), ("OP", "イルミネーションJS(OP)", "障害"),
        ("未勝利", "障害3歳以上未勝利", "障害"), ("Listed", "リステッド", "オープン・L"), (None, None, None),
    ],
)
def test_class_is_read_from_the_name_when_missing(race_class, name, expected):
    assert simulation.class_of(race_class, name) == expected


def test_api_without_model(api_client):
    assert api_client.get("/api/edge/simulation").status_code == 404
