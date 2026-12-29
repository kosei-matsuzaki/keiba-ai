"""シミュレーション用データ (ai/edge/simulation) のテスト。"""

import itertools

import numpy as np
import pandas as pd
import pytest
from sqlalchemy.orm import Session

from ai.edge import simulation
from ai.edge.staking import BANK, MAX_BANK, UNIT, shares, stakes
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
            (A, 3, 70.0, 9.0, 0.05, 0.10, 3.50, 1.02, 0.0, 0.0),
            (B, 1, 3.0, 2.0, 0.30, 0.60, 0.90, 1.0499, 0.0, 1.3),
            (B, 2, 4.0, 2.0, 0.35, 0.50, 1.40, 0.95, 4.0, 1.5),
        ],
        columns=["race_id", "no", "win_odds", "place_payout", "p_win", "p_top3", "ev_win", "ev_place", "pay_win", "pay_place"],
    ).astype({"ev_win": "float32", "ev_place": "float32"})
    combos = pd.DataFrame(
        [(A, "trio", 1.25, 26.0, 31.4), (A, "trio", 1.01, 41.0, 0.0), (B, "trio", 1.5, 101.0, 0.0),
         ("202699999999", "trio", 1.5, 101.0, 0.0)],
        columns=["race_id", "bet", "ev", "price", "pay"],
    )
    return simulation.build(engine, wf, combos)


def rows(data, bet):
    return next(r for r in data["rows"] if r["bet"] == bet)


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


def test_shares_of_the_bank_are_listed(data):
    """割合は (期待値 - 1) / (倍率 - 1) で、上限は 5%。期待値が 1.0 以下の馬は含めない。端数は切り捨てる。"""
    win, place = rows(data, "win"), rows(data, "place")
    assert (win["level"], win["pay"], win["share"]) == ([140, 110, 350], [40, 100, 0], [5000, 1111, 3623])
    # 割合が 0.249% の馬は、採用中の基準額では 0 円でも、上限の基準額なら購入するため含める
    assert (place["level"], place["pay"], place["share"]) == ([104, 105, 102], [13, 24, 0], [4990, 4999, 249])
    assert list(itertools.accumulate(place["race"])) == [0, 1, 1]
    assert (data["bank"], data["max_bank"], data["share_unit"]) == (10_000, 30_000, 100_000)


def test_stakes_from_the_sent_shares_match_the_adopted_stakes():
    """送った割合から画面で計算する購入額が、購入候補の購入額と一致する。"""
    rng = np.random.default_rng(0)
    df = pd.DataFrame({"ev": rng.uniform(1, 1.4, 50_000), "price": rng.uniform(1.1, 80, 50_000), "race": 0, "pay": 0.0})
    df["share"] = shares(df["ev"], df["price"])
    expected = stakes(df["ev"], df["price"])
    sent = np.array(simulation._rows("win", df)["share"])
    kept = expected[(df["share"] * MAX_BANK >= UNIT / 2).to_numpy()]
    assert ((BANK * sent + UNIT * simulation.SHARE_UNIT // 2) // (UNIT * simulation.SHARE_UNIT) * UNIT).tolist() == kept.tolist()
    assert kept.sum() == expected.sum()


def test_combos_are_listed_without_the_odds_of_a_single_horse(data):
    # 上限の基準額でも 100 円に満たない組 (割合 0.025%) は含めない
    trio = rows(data, "trio")
    assert (trio["level"], trio["pay"], trio["share"]) == ([150, 125], [0, 314], [500, 1000])
    assert (list(itertools.accumulate(trio["race"])), "odds" in trio, "rank" in trio) == ([0, 1], False, False)
    assert data["rules"]["trio"] == 1.0
    assert rows(data, "exacta")["pay"] == []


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
