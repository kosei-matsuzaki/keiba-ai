"""Edge (ai/edge) のテスト。"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from ai.edge import features
from ai.edge.features import compute_features
from ai.edge.market import FULL_COLUMNS, horse_signals
from ai.edge.model import EdgeModel, softmax_by, usable_variant
from ai.edge.train import RULES, build_report, interval, picks
from core.dates import today_jst


def test_horse_signals_sum_pools_per_horse():
    odds = {
        "単勝": {"1": [2.0, 0.0, 1], "2": [4.0, 0.0, 2], "3": [4.0, 0.0, 3]},
        "複勝": {"1": [1.1, 1.3, 1], "2": [1.5, 2.0, 2], "3": [1.6, 2.1, 3]},
        "馬単": {"1→2": [4.0, 0.0, 1], "2→1": [8.0, 0.0, 2], "3→1": [8.0, 0.0, 3]},
    }
    df = horse_signals(odds).set_index("no")
    assert df.loc[1, "win_share"] == pytest.approx(0.5)
    assert df.loc[1, "exacta_first"] == pytest.approx(0.5)
    assert df.loc[1, "exacta_second"] == pytest.approx(0.5)
    assert df.loc[3, "place_high"] == 2.1
    assert df["trio_any"].isna().all()  # 取得していない券種は欠損
    assert usable_variant(df.reset_index()) == "win_place"


def test_scratched_horse_is_dropped():
    df = horse_signals({"単勝": {"1": [2.0, 0.0, 1], "2": [0.0, 0.0, 0]}})
    assert df["no"].tolist() == [1]
    assert usable_variant(df) is None
    assert horse_signals({}).empty


def test_softmax_is_per_race():
    p = softmax_by(np.array([0.0, 0.0, 5.0]), np.array([0, 0, 1]))
    assert p.tolist() == pytest.approx([0.5, 0.5, 1.0])


def _entries(n_days: int = 6) -> pd.DataFrame:
    rows = []
    for d in range(n_days):
        for no in range(1, 5):
            rows.append({
                "race_id": f"20260601{d + 1:02d}11", "no": no, "horse_id": f"H{no}", "jockey_id": f"J{no}",
                "trainer_id": f"T{no}", "carried": 55.0, "age": 4, "sex": "牡", "body": 480, "body_diff": 0,
                "odds": 2.0 + no, "finish": no, "time": 96.0 + no * 0.2, "last3f": 34.0 + no * 0.1,
                "passing": f"{no}-{no}", "date": f"2026-01-{d * 5 + 1:02d}", "course": "中山", "surface": "芝",
                "distance": 1600, "going": "良", "race_class": "G3", "sire": f"S{no}", "dam": f"D{no}",
            })
    return pd.DataFrame(rows)


_NO_MARKET = pd.DataFrame({"race_id": pd.Series(dtype=str), "no": pd.Series(dtype=int),
                           "win_share": pd.Series(dtype=float), "trio_any": pd.Series(dtype=float)})


def test_features_do_not_see_the_race_itself_or_the_future():
    """当日以降の結果をどう変えても、そのレースの特徴量は変わらない。"""
    base = _entries()
    day = "2026-01-16"
    changed = base.copy()
    later = changed["date"] >= day
    changed.loc[later, "finish"] = 5 - changed.loc[later, "no"]
    changed.loc[later, ["time", "last3f"]] += 9.0
    changed.loc[later, "passing"] = "4-4"
    target = base.loc[base["date"] == day, "race_id"].iloc[0]
    a, b = (compute_features(x, _NO_MARKET) for x in (base, changed))
    a, b = (x[x["race_id"] == target].reset_index(drop=True) for x in (a, b))
    pd.testing.assert_frame_equal(a, b)
    after = base.loc[base["date"] == "2026-01-21", "race_id"].iloc[0]
    x, y = (f[f["race_id"] == after] for f in (compute_features(e, _NO_MARKET) for e in (base, changed)))
    assert not x["last_finish_pct"].equals(y["last_finish_pct"])  # 翌走には反映される


def test_upcoming_race_without_results_gets_features():
    e = _entries()
    last = e["date"] == e["date"].max()
    e.loc[last, ["finish", "time", "last3f"]] = np.nan
    e.loc[last, "passing"] = None
    f = compute_features(e, _NO_MARKET)
    row = f[f["race_id"] == e.loc[last, "race_id"].iloc[0]].iloc[0]
    assert row["starts"] == 5
    assert row["days_since"] == 5
    assert row["jockey_n"] == 5

def test_prediction_reuses_features_while_odds_are_being_added(monkeypatch, tmp_path):
    from sqlalchemy import create_engine, text

    engine = create_engine("sqlite://")
    with engine.begin() as con:
        con.execute(text("CREATE TABLE entries (finish_position, horse_weight, post_position, jockey_id, race_id)"))
        con.execute(text("CREATE TABLE races (race_id, distance, date)"))
        con.execute(text("CREATE TABLE horses (sire)"))
    odds = pd.DataFrame({"race_id": ["a"]})
    built = []
    monkeypatch.setattr(features, "cache_dir", lambda since: tmp_path)
    monkeypatch.setattr(features, "market_table", lambda since: odds)
    monkeypatch.setattr(features, "_ENTRY_SQL", "SELECT * FROM entries")
    monkeypatch.setattr(features, "compute_features", lambda e, m: built.append(len(m)) or pd.DataFrame({"race_id": ["2009", "9999"], "n": len(m)}))

    assert features.feature_table(engine)["race_id"].tolist() == ["9999"]  # 予測では、最近の年だけを読む
    odds = pd.DataFrame({"race_id": ["a", "b"]})
    features.feature_table(engine)
    assert built == [1]  # 予測では、オッズが増えただけなら作り直さない
    assert len(features.feature_table(engine, odds)) == 2
    assert built == [1, 2]  # 学習では作り直す
    with engine.begin() as con:
        con.execute(text("INSERT INTO entries VALUES (NULL, NULL, 1, '1', 'today'), (NULL, NULL, 1, '1', 'past')"))
        con.execute(text("INSERT INTO races VALUES ('today', 2000, :d), ('past', 2000, '2020-01-05')"), {"d": today_jst().isoformat()})
    features.feature_table(engine)
    assert built == [1, 2, 2]  # 出馬表が増えたら予測でも作り直す
    with engine.begin() as con:
        con.execute(text("UPDATE entries SET finish_position = 1 WHERE race_id = 'today'"))
    features.feature_table(engine)
    assert built == [1, 2, 2]  # 当日の結果は特徴量に使わないため、開催中は作り直さない
    with engine.begin() as con:
        con.execute(text("UPDATE entries SET finish_position = 1 WHERE race_id = 'past'"))
    features.feature_table(engine)
    assert built == [1, 2, 2, 2]


def test_local_race_counts_only_as_horse_history():
    e = _entries()
    local = e["date"] == "2026-01-16"
    e.loc[local, "race_id"] = "202644010111"
    f = compute_features(e, _NO_MARKET)
    assert "202644010111" not in set(f["race_id"])
    row = f[f["race_id"] == e.loc[e["date"] == "2026-01-21", "race_id"].iloc[0]].iloc[0]
    assert row["starts"] == 4  # 馬の過去走には入る
    assert row["jockey_n"] == 3  # 騎手の集計には入らない


@pytest.fixture(scope="module")
def table() -> pd.DataFrame:
    """``skill`` を市場が知らず、特徴量には出ている人工データ。"""
    rng = np.random.default_rng(0)
    races, field = 1500, 8
    strength, skill = rng.normal(0, 1, (races, field)), rng.normal(0, 0.8, (races, field))
    order = np.argsort(-(strength + skill + rng.gumbel(size=(races, field))), axis=1).argsort(axis=1)
    share = np.exp(strength) / np.exp(strength).sum(axis=1, keepdims=True)
    df = pd.DataFrame({
        "race_id": np.repeat([f"R{i:05d}" for i in range(races)], field),
        "no": np.tile(np.arange(1, field + 1), races),
        "date": np.repeat([f"2026-{1 + i % 12:02d}-{1 + i % 28:02d}" for i in range(races)], field),
        "year": 2026, "jockey_top3": skill.ravel(), "noise": rng.normal(size=races * field),
    })
    for c in FULL_COLUMNS:
        df[c] = share.ravel()
    df["win_odds"] = 0.8 / share.ravel()
    df["place_low"] = (0.35 / share.ravel()).clip(1.0)
    df["place_high"] = df["place_low"] * 1.4
    df["win"], df["top3"] = (order.ravel() == 0).astype(float), (order.ravel() < 3).astype(float)
    df["pay_win"], df["pay_place"] = df["win"] * df["win_odds"], df["top3"] * df["place_low"] * 1.2
    return df


@pytest.mark.parametrize("variant", ["full", "win_place"])
def test_model_beats_market_when_features_carry_information(table, variant, tmp_path):
    pytest.importorskip("lightgbm")
    cut = "R01000"
    train, test = table[table["race_id"] < cut], table[table["race_id"] >= cut].reset_index(drop=True)
    model = EdgeModel.fit(train.reset_index(drop=True), variant, seeds=1, threads=2)
    model.save(tmp_path / "m.pkl")
    pred = EdgeModel.load(tmp_path / "m.pkl").predict(test, explain=True)
    won = test["win"] > 0
    assert -np.log(pred.loc[won, "p_win"]).mean() < -np.log(pred.loc[won, "market_win"]).mean() - 0.02
    assert pred.groupby("race_id")["p_win"].sum().to_numpy() == pytest.approx(1.0)
    # ズレの主因は、情報を持つ騎手の特徴量に割り当てられる
    for bet, change in (("win", pred["p_win"] - pred["market_win"]), ("place", pred["p_top3"] - pred["market_top3"])):
        why = pred.filter(like=f"why_{bet}_")
        assert why.abs().mean().idxmax() == f"why_{bet}_騎手"
        # 内訳の合計は、AI の予測と市場の予測の差に一致する
        assert why.sum(axis=1).to_numpy() == pytest.approx(change.to_numpy(), abs=1e-4)


def test_first_time_starters_show_missing_runs_instead_of_past_results(table):
    pytest.importorskip("lightgbm")
    rng = np.random.default_rng(3)
    first = rng.random(len(table)) < 0.2
    df = table.assign(starts=np.where(first, 0, 5), last_finish_pct=np.where(first, np.nan, rng.random(len(table))))
    pred = EdgeModel.fit(df, "win_place", seeds=1, threads=2).predict(df, explain=True)
    assert (pred.loc[first, "why_place_前走の着順"] == 0).all()
    assert (pred.loc[~first, "why_place_過去走なし"] == 0).all()
    change = pred["p_top3"] - pred["market_top3"]
    assert pred.filter(like="why_place_").sum(axis=1).to_numpy() == pytest.approx(change.to_numpy(), abs=1e-5)


def test_picks_respect_level_and_odds_cap():
    df = pd.DataFrame({"ev_win": [1.2, 1.2, 1.0], "win_odds": [5.0, 80.0, 5.0]})
    assert picks(df, "win").tolist() == [True, False, False]


def test_report_uses_only_undrifted_rows_for_the_headline():
    rng = np.random.default_rng(1)
    n = 400
    base = pd.DataFrame({
        "race_id": np.repeat([f"R{i}" for i in range(n // 4)], 4), "no": np.tile([1, 2, 3, 4], n // 4),
        "date": np.repeat([f"2025-{1 + i % 12:02d}-01" for i in range(n // 4)], 4), "year": 2025,
        "win_odds": 3.0, "ev_win": 1.2, "ev_place": 1.2, "market_win": 0.25, "p_win": 0.25,
        "market_top3": 0.7, "p_top3": 0.7, "win": np.tile([1.0, 0, 0, 0], n // 4),
        "top3": np.tile([1.0, 1, 1, 0], n // 4), "variant": "full", "drift": 0.0,
        "place_payout": 1.4, "pay_win": np.tile([3.0, 0, 0, 0], n // 4), "pay_place": rng.choice([0.0, 1.4], n),
    })
    report = build_report(pd.concat([base, base.assign(drift=0.1, pay_win=0.0)]))
    win = report["variants"]["full"]["bets"]["win"]
    assert win["chosen"]["roi"] == pytest.approx(0.75)
    assert win["chosen"]["level"] == RULES["win"]
    assert [d["roi"] for d in win["drift"]] == [0.75, 0.0]
    assert interval(base, "pay_win") == [0.75, 0.75]
    methods = {m["method"]: m for m in report["methods"]["win"]}
    assert "win_place" not in methods  # 単複だけの型を検証していなければ載せない
    assert methods["favorite"]["bets"] == methods["top_pick"]["bets"] == base["race_id"].nunique()
    assert methods["full"]["roi"] == win["chosen"]["roi"]
    bands = report["bands"]["win"]
    assert sum(b["bets"] for b in bands) == win["chosen"]["bets"]
    assert sum(b["runners"] for b in bands) == int((base["win_odds"] < bands[-1]["high"]).sum())


def test_api_without_model(api_client):
    assert api_client.get("/api/edge/report").status_code == 404
    assert api_client.get("/api/edge/races/202607040211").status_code == 404
    assert api_client.get("/api/edge/days/2026-12-06").json() == {"date": "2026-12-06", "races": []}


def test_sharing_strings_keeps_missing_values():
    df = pd.DataFrame({"jockey": ["01", None, "02", "01"], "empty": [None] * 4, "n": [1.0, np.nan, 3.0, 4.0]})
    shared = features._share_strings(df.copy())
    pd.testing.assert_frame_equal(shared, df)
    assert shared["jockey"].iloc[0] is shared["jockey"].iloc[3]
