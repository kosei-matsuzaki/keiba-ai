"""割安さを直接学習するモデル (ai/edge/value) と、その前進検証 (ai/edge/prerace) のテスト。"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from ai.edge import prerace, service, value
from ai.edge.features import KEYS
from ai.edge.path import path_features
from ai.edge.value import MARKET, OTHER_REASON, Payout, Reasons, ValueModel

_FIELD = 8


def _table(years: range, races: int = 220, seed: int = 0) -> pd.DataFrame:
    """``skill`` を市場が知らず、騎手の特徴量にだけ出ている人工データ。オッズは確定値。"""
    rng = np.random.default_rng(seed)
    parts = []
    for year in years:
        strength, skill = rng.normal(0, 1, (races, _FIELD)), rng.normal(0, 0.9, (races, _FIELD))
        order = np.argsort(-(strength + skill + rng.gumbel(size=strength.shape)), axis=1).argsort(axis=1).ravel()
        share = (np.exp(strength) / np.exp(strength).sum(axis=1, keepdims=True)).ravel()
        parts.append(pd.DataFrame({
            "race_id": np.repeat([f"{year}060508{i:03d}" for i in range(races)], _FIELD),
            "no": np.tile(np.arange(1, _FIELD + 1), races), "year": year,
            "date": np.repeat([f"{year}-{1 + i % 12:02d}-{1 + i % 28:02d}" for i in range(races)], _FIELD),
            "jockey_top3": skill.ravel(), "work_t4": rng.normal(size=races * _FIELD), "starts": 5.0,
            "win_share": share, "win_odds": (0.8 / share).clip(1.0), "place_low": (0.3 / share).clip(1.0),
            "win": (order == 0).astype(float), "top3": (order < 3).astype(float),
        }))  # fmt: skip
    df = pd.concat(parts, ignore_index=True)
    df["place_high"] = df["place_low"] * 1.4
    df["pay_win"], df["pay_place"] = df["win"] * df["win_odds"], df["top3"] * df["place_low"] * 1.2
    return df


def _inputs(table: pd.DataFrame) -> prerace.Table:
    table = table.sort_values("date", kind="stable").reset_index(drop=True)
    features = ["jockey_top3", "work_t4", "starts"]
    return prerace.Table(table, features, table[features].to_numpy("float32"))


def _paths(table: pd.DataFrame) -> pd.DataFrame:
    """6 分前のオッズは、確定オッズから少しずれている。"""
    rng = np.random.default_rng(1)
    move = np.exp(rng.normal(0, 0.05, len(table)))
    raw = table[KEYS].assign(
        win_5=table["win_odds"] * move, low_5=table["place_low"], high_5=table["place_high"],
        votes_5=1e5, place_votes_5=1e5, hour=15.0,
    )  # fmt: skip
    x = path_features(raw)
    now = table[[*KEYS, "date", "pay_win", "pay_place", "starts"]].assign(
        minutes=6.0, win_odds=raw["win_5"], place_low=raw["low_5"], place_high=raw["high_5"],
        **{f"close_{c}": table[c] for c in ("win_odds", "place_low", "place_high")},
    )
    out = pd.concat([now, x], axis=1)
    out["win_share"] = np.exp(out["share"])
    out.attrs["features"] = list(x)
    return out


@pytest.fixture(scope="module")
def history() -> tuple[pd.DataFrame, pd.DataFrame, prerace.History]:
    pytest.importorskip("lightgbm")
    table = _table(range(2006, 2011))
    now = _paths(table)
    return table, now, prerace.walk(_inputs(table), now, [2007, 2008, 2009, 2010], None)


def test_walk_predicts_only_the_years_after_the_first(history):
    _, _, h = history
    assert sorted(h.pred["year"].unique()) == [2009, 2010]  # それより前は 2 段目の学習にだけ使う
    assert sorted(h.frame["date"].str[:4].unique()) == ["2007", "2008", "2009", "2010"]
    for bet, p, odds in (("win", "p_win", "win_odds"), ("place", "p_top3", "place_payout")):
        q = h.pred[h.pred[p] < 0.98]  # 確率は 99% を上限にしている
        assert q[f"ev_{bet}"].to_numpy() == pytest.approx((q[p] * q[odds]).to_numpy(), rel=1e-3)
    assert h.pred.groupby("race_id")["market_win"].sum().to_numpy() == pytest.approx(1, abs=0.02)
    # 市場が知らない情報を使うので、期待値の高い馬の回収率が上がる
    good = h.pred["ev_win"] >= 1.0
    assert h.pred.loc[good, "pay_win"].mean() > h.pred.loc[~good, "pay_win"].mean() + 0.2


def test_results_of_the_year_never_change_its_predictions(history):
    table, now, h = history
    rng = np.random.default_rng(9)
    late = table["year"] == 2010
    changed, moved = table.copy(), now.copy()
    moved.attrs = now.attrs
    for df in (changed, moved):
        for c in ("pay_win", "pay_place"):
            df.loc[late, c] = rng.permutation(df.loc[late, c].to_numpy())
    changed.loc[late, "win"] = 0.0
    # 締切後のオッズも、予測には使わない
    moved.loc[late, "close_win_odds"] *= 3
    changed.loc[late, ["win_odds", "win_share", "place_low", "place_high"]] *= 2
    again = prerace.walk(_inputs(changed), moved, [2010], h.frame[h.frame["date"] < "2010"])
    a, b = (x[x["year"] == 2010].reset_index(drop=True) for x in (h.pred, again.pred))
    assert a["ev_win"].to_numpy() == pytest.approx(b["ev_win"].to_numpy(), rel=1e-6)
    assert a["ev_place"].to_numpy() == pytest.approx(b["ev_place"].to_numpy(), rel=1e-6)


def test_reasons_add_up_to_the_difference_from_the_market(history):
    _, _, h = history
    for i in (0, 57, 311):
        row = h.pred.iloc[i]
        found = h.reasons.of(i, "win")
        assert found[0][0] == "騎手"  # 情報を持つ特徴量
        assert OTHER_REASON not in dict(found) or dict(found)[OTHER_REASON] == 0
        assert np.sign(found[0][1]) == np.sign(row["p_win"] - row["market_win"]) or abs(found[0][1]) < 0.05
    biggest = np.abs(h.reasons.effect["win"])
    assert (np.diff(biggest, axis=1) <= 1e-9).all()  # 大きい順


def test_all_contributions_sum_to_the_probability_gap():
    pred = pd.DataFrame({"p_win": [0.2, 0.05], "market_win": [0.1, 0.05], "p_top3": [0.3, 0.2], "market_top3": [0.3, 0.4]})
    names = value._ORDER
    parts = {b: np.zeros((2, len(names))) for b in value.BETS}
    parts["win"][0, names.index("騎手")] = np.log(2)
    parts["place"][1, [names.index("調教"), names.index("馬主")]] = [np.log(0.5) * 0.75, np.log(0.5) * 0.25]
    got = value.reasons_of(pred, parts, pd.Series([5, 5]))
    assert dict(got.of(0, "win"))["騎手"] == pytest.approx(0.1)
    assert dict(got.of(1, "place"))["調教"] == pytest.approx(-0.15)
    assert dict(got.of(1, "place"))["馬主"] == pytest.approx(-0.05)


def test_first_time_starters_show_missing_runs_instead_of_past_results():
    pred = pd.DataFrame({"p_win": [0.2], "market_win": [0.1], "p_top3": [0.3], "market_top3": [0.2]})
    names = value._ORDER
    parts = {b: np.zeros((1, len(names))) for b in value.BETS}
    parts["win"][0, names.index("獲得賞金")] = np.log(2)
    got = dict(value.reasons_of(pred, parts, pd.Series([0])).of(0, "win"))
    assert got["過去走なし"] == pytest.approx(0.1)
    assert got.get("獲得賞金", 0) == 0


def test_final_odds_are_moved_by_whole_horses():
    table = _table(range(2020, 2021))
    now = table[[*KEYS, *MARKET]].copy()
    now["place_low"] *= 1.1
    moved = value.shake(table, value.moves(table, now), 0)
    assert moved["place_low"].to_numpy() == pytest.approx((table["place_low"] * 1.1).to_numpy(), rel=1e-5)
    assert (moved["place_high"] >= moved["place_low"]).all()
    total = moved["win_share"].groupby(table["race_id"]).sum().to_numpy()
    assert total == pytest.approx(table.groupby("race_id")["win_share"].sum().to_numpy(), rel=1e-5)


def test_model_is_saved_and_gives_the_same_prediction(history, tmp_path):
    table, now, h = history
    t = _inputs(table)
    first, payout = value.fit_first(t.rows, t.features, t.x, value.moves(table, now))
    model = ValueModel(first, value.fit_second(h.frame, now.attrs["features"]), payout)
    model.save(tmp_path / value.FILE)
    race = table[table["race_id"] == table["race_id"].iloc[-1]].reset_index(drop=True)
    x = now[now["race_id"] == race["race_id"].iloc[0]].reset_index(drop=True)
    df = pd.concat([race.drop(columns=[c for c in race if c in x and c not in KEYS]), x.drop(columns=KEYS)], axis=1)
    a, why = model.predict(df)
    b, _ = ValueModel.load(tmp_path / value.FILE).predict(df)
    pd.testing.assert_frame_equal(a, b)
    rows = service._runners(a, why)
    assert [r["post_position"] for r in rows] == list(range(1, _FIELD + 1))
    assert rows[0]["pick_win"] == (a["ev_win"].iloc[0] >= 1.0 and a["win_odds"].iloc[0] < 60)


def test_inputs_on_disk_are_removed_after_training(history, tmp_path, monkeypatch):
    monkeypatch.setattr(value, "_SMALL", 0)
    table, now, _ = history
    t = _inputs(table)
    path = tmp_path / "inputs.bin"
    path.write_bytes(t.x.tobytes(order="F"))
    on_disk = prerace.Table(t.rows, t.features, np.memmap(path, "float32", "r", shape=t.x.shape, order="F"))
    moved = value.moves(table, now)
    a, _ = value.fit_first(t.rows, t.features, t.x, moved)
    b, _ = value.fit_first(on_disk.rows, on_disk.features, on_disk.x, moved)
    assert a.trees == b.trees
    on_disk.discard()
    assert not path.exists()


def test_place_payout_is_estimated_from_the_paid_amounts():
    low = pd.Series([1.2, 1.5, 2.0, 3.0, 5.0] * 20)
    fitted = Payout.fit(low, low * 1.5, low * 1.2 * np.tile([1, 1, 1, 1, 0], 20))  # 外れは使わない
    assert fitted.expected(low, low * 1.5) == pytest.approx((low * 1.2).to_numpy(), rel=1e-6)


def test_report_has_the_numbers_the_screen_shows(history):
    _, _, h = history
    report = prerace.build_report(h.pred)
    win = report["bets"]["win"]
    assert (report["first_year"], report["minutes"], win["rule"]) == (2009, 6, 1.0)
    assert sum(y["bets"] for y in win["years"]) == win["chosen"]["bets"]
    methods = {m["method"]: m for m in report["methods"]["win"]}
    assert set(methods) == {"favorite", "top_pick", "first", "value"}
    assert methods["value"]["roi"] == win["chosen"]["roi"]
    assert methods["favorite"]["bets"] == methods["top_pick"]["bets"] == h.pred["race_id"].nunique()
    calibration = report["calibration"]["win"]
    assert sum(c["bets"] for c in calibration) == int((h.pred["win_odds"] < 60).sum())
    assert all(c["low"] <= c["expected"] < c["high"] for c in calibration)
    assert sum(b["bets"] for b in report["bands"]["win"]) == win["chosen"]["bets"]
    assert win["moved"]["all"] == pytest.approx(1.0, abs=0.02)


def test_reasons_can_be_joined_and_picked():
    one = Reasons(["a", "b"], {"win": np.array([[1, 0]]), "place": np.array([[0, 1]])},
                  {"win": np.array([[0.2, 0.1]]), "place": np.array([[0.3, 0.0]])})  # fmt: skip
    both = Reasons.concat([one, one.take(np.array([0]))])
    assert both.of(1, "win") == [("b", 0.2), ("a", 0.1)]
