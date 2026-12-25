"""三連複の購入候補 (ai/edge/trio) のテスト。"""

from __future__ import annotations

from itertools import combinations, permutations

import numpy as np
import pandas as pd
import pytest

from ai.edge import service, trio


def _odds(n: int = 6) -> dict[str, dict]:
    nos = range(1, n + 1)
    return {
        "単勝": {str(i): [2.0 * i, 0.0, i] for i in nos},
        "馬連": {f"{a}-{b}": [3.0 * a * b, 0.0, 1] for a, b in combinations(nos, 2)},
        "ワイド": {f"{a}-{b}": [1.0 * a * b, 1.5 * a * b, 1] for a, b in combinations(nos, 2)},
        "三連複": {f"{a}-{b}-{c}": [1.0 * a * b * c, 0.0, 1] for a, b, c in combinations(nos, 3)},
        "三連単": {f"{a}→{b}→{c}": [6.0 * a * b * c, 0.0, 1] for a, b, c in permutations(nos, 3)},
    }


def _runners(n: int = 6, lift: dict[int, float] | None = None) -> pd.DataFrame:
    no = np.arange(1, n + 1)
    top3 = np.linspace(0.8, 0.2, n)
    return pd.DataFrame({
        "race_id": "R", "no": no, "market_win": 1 / n, "p_win": 1 / n, "market_top3": top3,
        "p_top3": [p * (lift or {}).get(int(i), 1.0) for i, p in zip(no, top3, strict=True)],
    })


def test_combo_table_adds_up_the_orders_of_the_same_three_horses():
    table = trio.combo_table(_odds(), [1, 2, 3, 4, 5, 6])
    assert len(table) == 20
    # 三連単の 6 通りを足した支持率は、同じ比率で付けた三連複の支持率と一致する
    assert table["trifecta"].to_numpy() == pytest.approx(table["own"].to_numpy())
    assert np.exp(table["own"]).sum() == pytest.approx(1.0)


def test_scratched_horse_never_appears():
    odds = _odds()
    odds["三連複"]["1-2-3"] = [0.0, 0.0, 0]  # 発売の無い組
    table = trio.combo_table(odds, [1, 2, 3, 4, 5])  # 6 番は取消
    assert len(table) == 9
    assert not (table[["a", "b", "c"]] == 6).any().any()


def test_picks_need_enough_value_and_short_odds():
    # 係数は「3 着内の補正」だけに反応させる
    model = trio.TrioModel(np.zeros(9), np.ones(9), np.eye(9)[8] * 3 + np.eye(9)[0])
    assert trio.trio_picks(model, _odds(), _runners()) == []  # 市場どおりなら控除率の分だけ割高
    found = trio.trio_picks(model, _odds(), _runners(lift={5: 2.0}))
    assert found
    assert all(5 in f["numbers"] and f["ev"] >= trio.RULE and f["odds"] < trio.MAX_ODDS for f in found)
    assert [f["ev"] for f in found] == sorted((f["ev"] for f in found), reverse=True)
    assert trio.trio_picks(model, _odds(), _runners(4)) == []


def test_fit_recovers_the_direction_of_the_signal():
    rng = np.random.default_rng(0)
    races, field = 800, 10
    x = rng.normal(size=(races * field, 2)).astype("float32")
    race = np.repeat(np.arange(races), field)
    score = x[:, 0] + rng.gumbel(size=len(x))
    hit = np.zeros(len(x))
    hit[pd.Series(score).groupby(race).idxmax()] = 1.0
    model = trio.TrioModel.fit(x, hit, race)
    assert model.coef[0] == pytest.approx(1.0, abs=0.15)
    assert abs(model.coef[1]) < 0.15
    assert np.bincount(race, model.probability(x, race)) == pytest.approx(1.0)


def test_payout_is_matched_by_combo(app_with_temp_db):
    from sqlalchemy.orm import Session

    from core.paths import db_path
    from db.models.payout import Payout
    from db.models.race import Race
    from db.session import make_engine

    engine = make_engine(db_path())
    with Session(engine) as s:
        s.add(Race(race_id="202606050811", date="2026-12-26", course="中山", surface="芝", distance=2500))
        s.flush()
        s.add(Payout(race_id="202606050811", bet_type="単勝", combo="3", amount=250, popularity=1))
        s.add(Payout(race_id="202606050811", bet_type="三連複", combo="3 - 5 - 12", amount=4210, popularity=1))
        s.commit()
    races = {"202606050811": {"runners": [], "trio": [{"numbers": [3, 5, 12]}, {"numbers": [1, 2, 3]}]}}
    service._attach_facts(engine, races)
    assert [t["paid"] for t in races["202606050811"]["trio"]] == [4210, 0]
