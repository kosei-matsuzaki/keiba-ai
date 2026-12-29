"""購入額の配分 (ai/edge/staking) と、連系の購入候補 (ai/edge/combo)。"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from ai.edge import combo
from ai.edge.combo import KINDS, ComboModel, PairShares, combos, horses, pair_rows, pair_table
from ai.edge.staking import result, stakes


def test_stake_is_rounded_to_100_yen_and_capped():
    # 割合は (期待値 - 1) / (倍率 - 1)。基準額 1 万円、上限 5%
    assert stakes([1.10, 1.10, 1.10, 1.0, 0.9, 1.5], [6.0, 14.0, 30.0, 3.0, 3.0, 1.05]).tolist() == [200, 100, 0, 0, 0, 500]
    assert stakes([1.10, 1.10, 1.5], [6.0, 30.0, 1.05], bank=50_000).tolist() == [1000, 200, 2500]


def test_result_weights_the_payout_by_the_stake():
    q = pd.DataFrame({"date": ["a", "a", "b"], "stake": [100, 300, 100], "pay": [0.0, 2.0, 0.0]})
    r = result(q)
    assert (r["bets"], r["stake"], r["roi"], r["hit_rate"]) == (3, 500, 1.2, 0.3333)
    assert r["ci"][0] <= 1.2 <= r["ci"][1]
    assert result(q[:0])["roi"] is None


@pytest.fixture()
def pred() -> pd.DataFrame:
    """4 頭立てと 5 頭立て。馬番の順と人気の順は違う。"""
    rows = [("r1", n, o) for n, o in ((1, 8.0), (2, 2.0), (3, 4.0), (4, 9.0))]
    rows += [("r2", n, o) for n, o in ((1, 3.0), (2, 3.5), (3, 6.0), (4, 12.0), (5, 20.0))]
    p = pd.DataFrame(rows, columns=["race_id", "no", "win_odds"])
    inverse = 1 / p["win_odds"]
    p["market_win"] = inverse / inverse.groupby(p["race_id"]).transform("sum")
    return p.assign(market_top3=p["market_win"].clip(upper=0.3) * 2, ev_win=0.8, ev_place=0.85, date="2020-01-05", year=2020)


NONE = PairShares.of(pair_table([]))


@pytest.mark.parametrize(("bet", "count"), [("quinella", 6 + 10), ("wide", 6 + 10), ("exacta", 12 + 20), ("trio", 4 + 10), ("trifecta", 24 + 60)])
def test_every_combination_is_listed_once(pred, bet, count):
    x, q, no, at = combos(horses(pred), KINDS[bet], NONE)
    race = horses(pred)["race_id"].to_numpy()[at]
    assert len({(r, *n) for r, n in zip(race, no.tolist(), strict=True)}) == len(x) == count
    # 的中する組は 1 つ (ワイドは 3 つ) なので、確率の合計はレースごとに一致する
    assert np.allclose(pd.Series(q).groupby(race).sum(), 3 if bet == "wide" else 1)
    if not KINDS[bet].ordered:
        assert (np.diff(no.astype(int), axis=1) > 0).all()


def test_exacta_keeps_the_order_of_arrival(pred):
    _, q, no, at = combos(horses(pred), KINDS["exacta"], NONE)
    p = {tuple(n): v for n, v, a in zip(no.tolist(), q, at, strict=True) if a < 4}
    share = pred.set_index(["race_id", "no"])["market_win"]["r1"]
    assert p[(2, 1)] == pytest.approx(share[2] * share[1] / (1 - share[2]))
    assert p[(2, 1)] > p[(1, 2)]


def test_wide_uses_the_place_odds_when_three_places_are_paid():
    """8 頭以上は複勝の支持率から求める。7 頭以下の複勝は 2 着までなので、単勝の支持率から求める。"""
    p = pd.DataFrame({"race_id": "r", "no": range(1, 9), "win_odds": range(2, 10), "market_win": 1 / 8, "market_top3": 3 / 8})
    p = p.assign(ev_win=0.8, ev_place=0.8)
    _, q, *_ = combos(horses(p), KINDS["wide"], NONE)
    assert np.allclose(q, 0.8 * (3 / 8) ** 2)
    p = p[:7].assign(market_win=1 / 7, market_top3=2 / 7)
    _, q, *_ = combos(horses(p), KINDS["wide"], NONE)
    assert np.allclose(q, 3 / 21)


def test_pair_odds_are_compared_with_the_win_odds(pred):
    odds = {"1-2": [5.0, 0], "1-3": [9.0, 0], "2-3": [3.0, 0], "1-4": [0.0, 0]}
    pairs = PairShares.of(pair_table(pair_rows("r1", odds)))
    x, q, no, at = combos(horses(pred), KINDS["quinella"], pairs)
    gap = {tuple(n): g for n, g, a in zip(no.tolist(), x[:, -1], at, strict=True) if a < 4}
    total = 1 / 5 + 1 / 9 + 1 / 3
    share = {tuple(n): v for n, v, a in zip(no.tolist(), q, at, strict=True) if a < 4}
    assert gap[(1, 2)] == pytest.approx(np.log(1 / 5 / total / share[(1, 2)]), abs=1e-5)
    assert gap[(1, 4)] == 0  # オッズの無い組
    assert (x[at >= 4, -1] == 0).all()  # オッズの無いレース


def test_candidates_are_chosen_by_the_stake(pred):
    """人気の高い組ほど高く購入し、100 円に満たない組は候補にしない。"""
    width = {2: 3 * 2 + 2 + 2 + 1, 3: 3 * 3 + 3 + 2 + 4}
    models = {b: ComboModel(np.log(1.15), np.zeros(width[k.size]), np.zeros(width[k.size]), np.ones(width[k.size])) for b, k in KINDS.items()}
    found = combo.candidates(models, pred, pair_table([]))
    pairs = [c for c in found["r1"] if c["bet"] == "quinella"]
    top = max(pairs, key=lambda c: c["stake"])
    assert top["numbers"] == [2, 3] and top["ev"] == 1.15
    by_price = [c["stake"] for c in sorted(pairs, key=lambda c: c["price"])]
    assert by_price == sorted(by_price, reverse=True)
    order = [c["bet"] for c in found["r1"]]
    assert order == sorted(order, key=list(KINDS).index)
    assert min(c["stake"] for r in found.values() for c in r) >= 100
    assert combo.candidates(models, pred[:0], pair_table([])) == {}


def test_walk_never_learns_from_the_year_it_predicts(monkeypatch):
    """割安な馬の組ほど払戻が多いデータから、その関係を前の年までで学習する。"""
    rng = np.random.default_rng(0)
    parts, paid = [], {}
    for year in range(2009, 2014):
        for i in range(150):
            race, share = f"{year}{i:08d}", rng.dirichlet(np.full(7, 3.0))
            good = rng.random(7) < 0.3
            true = share * np.where(good, 1.5, 0.8)
            won = rng.choice(7, 2, replace=False, p=true / true.sum())
            parts.append(pd.DataFrame({
                "race_id": race, "date": f"{year}-01-{i % 28 + 1:02d}", "year": year, "no": range(1, 8), "win_odds": 0.8 / share,
                "market_win": share, "market_top3": share, "ev_win": np.where(good, 1.2, 0.7), "ev_place": 0.8,
            }))  # fmt: skip
            a, b = sorted(won)
            pair = share[a] * share[b] * (1 / (1 - share[a]) + 1 / (1 - share[b]))
            paid[(race, (a + 1) * 100 + b + 1)] = 0.775 / pair
    monkeypatch.setattr(combo, "FIRST_TEST_YEAR", 2012)
    runners = horses(pd.concat(parts))
    pay = pd.Series(paid)
    model, past = combo.walk("quinella", runners, pay, NONE)
    assert set(past["year"]) == {2012, 2013}
    assert model.coef[:2].sum() > 0.1  # 1 頭ごとの期待値が高いほど、組の期待値も高い
    # 最後の年の結果を変えても、その年の候補は変わらない
    changed = pay.where(pay.index.get_level_values(0) < "2013", pay * 5)
    again = combo.walk("quinella", runners, changed, NONE)[1]
    columns = ["race_id", "n0", "n1", "ev", "stake"]
    pd.testing.assert_frame_equal(past[columns], again[columns])
    # 採用中の基準額では 0 円の組も、シミュレーションのために残す。画面の候補には出さない
    assert len(combo.as_dicts(past)) == (past["stake"] > 0).sum()
    hits = past[past["pay"] > 0]
    assert all(pay[(r, a * 100 + b)] == p for r, a, b, p in zip(hits["race_id"], hits["n0"], hits["n1"], hits["pay"], strict=True))
    report = combo.build_report(past, pd.Series(runners["date"].unique()))
    assert report["bets"]["quinella"]["chosen"]["bets"] == (past["stake"] > 0).sum() < len(past)
    assert report["bets"]["trio"]["chosen"]["roi"] is None
