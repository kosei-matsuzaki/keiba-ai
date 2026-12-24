"""odds に依存しない特徴量を追加すると、odds なし GBDT と市場の差が縮まるかを検証する。

回収率では判定しない。単勝で 0.05 の差を検出するには 5.6 年分のデータが必要で、2 年の
test では効果の有無を判断できない。代わりに、odds を使用しない GBDT の field NLL が
市場にどれだけ近づくかを評価する。こちらは 6,000 レースで区間が ±0.015 程度に収まる。

追加する候補 (2026-12-17。Qiita umaro_ai/items/d1e0b61f90098ee7fbcb が使用していて、
builder.py に無いもの):

  jockey_horse  同じ騎手がこの馬に騎乗した過去の回数・その騎乗での 3 着内率・
                前走から乗り替わったか
  transport     厩舎の所属 (美浦/栗東) と開催場が東西で違うか・北海道開催か
  pci           過去 3 走の PCI (前半の 3F 換算ペース / 上がり 3F) と、
                そのレース内での相対値 (差し・追込で大きく、逃げ・先行で小さい)

すべて race_date より厳密に過去の走のみから算出する。例外は厩舎の所属で、DB に列が
無いため、**全期間**の出走場から推定している (東京+中山 と 京都+阪神 のどちらが多いか)。
所属は年単位で変わらない属性のため、未来の走を集計に含めてもリークにはならないとみなした。

Usage:
    PYTHONPATH=src uv run python -m scripts.odds_free_feature_check \\
        --frame-pickle ../data/cache/training_frames/<key>.pkl
"""

from __future__ import annotations

import argparse

import numpy as np
import pandas as pd
from sqlalchemy import text

from core.logging import configure_logging, get_logger
from core.paths import db_path
from db.session import make_engine, session_scope
from features.builder import FEATURE_COLUMNS, ODDS_FEATURE_COLUMNS, build_training_frame
from scripts.gbdt_probability_check import (
    _market_probs,
    _prepare,
    _race_normalised,
    _scores,
    _split,
)

log = get_logger(__name__)

_EAST = {"03", "04", "05", "06"}       # 福島 新潟 東京 中山
_WEST = {"07", "08", "09", "10"}       # 中京 京都 阪神 小倉
_HOKKAIDO = {"01", "02"}               # 札幌 函館 (東西とも滞在するため別に扱う)
_EAST_MAIN = {"05", "06"}
_WEST_MAIN = {"08", "09"}

GROUPS = {
    "jockey_horse": ["jh_prev_rides", "jh_prev_place_rate", "jockey_changed"],
    "transport": ["is_away", "is_hokkaido"],
    "pci": ["recent_avg_pci", "recent_avg_pci_rel"],
}


def _load_history(session) -> pd.DataFrame:
    rows = session.execute(text(
        "SELECT e.race_id, e.horse_id, e.jockey_id, e.trainer_id, e.finish_position,"
        " e.finish_time, e.agari_3f, r.date, r.distance"
        " FROM entries e JOIN races r ON r.race_id = e.race_id"
    )).all()
    h = pd.DataFrame(rows, columns=[
        "race_id", "horse_id", "jockey_id", "trainer_id", "finish_position",
        "finish_time", "agari_3f", "date", "distance",
    ])
    h["place"] = (h["finish_position"] <= 3).astype(float)
    h.loc[h["finish_position"].isna(), "place"] = np.nan
    h["venue"] = h["race_id"].str[4:6]
    return h.sort_values(["horse_id", "date"]).reset_index(drop=True)


def _trainer_region(h: pd.DataFrame) -> pd.Series:
    east = h["venue"].isin(_EAST_MAIN).groupby(h["trainer_id"]).sum()
    west = h["venue"].isin(_WEST_MAIN).groupby(h["trainer_id"]).sum()
    region = pd.Series(np.where(east > west, "east", "west"), index=east.index)
    return region[(east + west) > 0]


def _add_features(h: pd.DataFrame) -> pd.DataFrame:
    """各行 (= 1 出走) に、その走より前の情報のみから算出した特徴量を追加する。"""
    by_horse = h.groupby("horse_id", sort=False)

    prev_jockey = by_horse["jockey_id"].shift(1)
    h["jockey_changed"] = np.where(prev_jockey.isna(), np.nan, (prev_jockey != h["jockey_id"]).astype(float))

    pair = h.groupby(["horse_id", "jockey_id"], sort=False)
    h["jh_prev_rides"] = pair.cumcount().astype(float)
    place0 = h["place"].fillna(0.0)
    prev_places = place0.groupby([h["horse_id"], h["jockey_id"]], sort=False).cumsum() - place0
    h["jh_prev_place_rate"] = np.where(h["jh_prev_rides"] > 0, prev_places / h["jh_prev_rides"], np.nan)

    region = h["trainer_id"].map(_trainer_region(h))
    venue_region = np.select(
        [h["venue"].isin(_EAST), h["venue"].isin(_WEST)], ["east", "west"], default="hokkaido",
    )
    h["is_hokkaido"] = (venue_region == "hokkaido").astype(float)
    h["is_away"] = np.where(
        region.isna() | (venue_region == "hokkaido"), np.nan, (region != venue_region).astype(float),
    )

    # PCI = 前半 (距離 - 600m) を 3F に換算したタイム / 上がり 3F × 100 - 50
    front = h["finish_time"] - h["agari_3f"]
    ok = (h["distance"] > 600) & (h["agari_3f"] > 0) & (front > 0)
    pci = (front / (h["distance"] - 600) * 600) / h["agari_3f"] * 100 - 50
    h["pci"] = pci.where(ok)
    h["pci_rel"] = h["pci"] - h.groupby("race_id")["pci"].transform("median")
    for src, dst in [("pci", "recent_avg_pci"), ("pci_rel", "recent_avg_pci_rel")]:
        last3 = pd.concat([by_horse[src].shift(k) for k in (1, 2, 3)], axis=1)
        h[dst] = last3.mean(axis=1, skipna=True)
    return h


def _fit_predict(train, valid, test, cols, rounds):
    import lightgbm as lgb

    booster = lgb.train(
        {
            "objective": "binary", "metric": "binary_logloss", "learning_rate": 0.03,
            "num_leaves": 63, "min_data_in_leaf": 200, "feature_fraction": 0.8,
            "bagging_fraction": 0.8, "bagging_freq": 1, "verbosity": -1, "seed": 42,
        },
        lgb.Dataset(_prepare(train, cols), label=(train["finish_position"] == 1).astype(int)),
        num_boost_round=rounds,
        valid_sets=[lgb.Dataset(_prepare(valid, cols), label=(valid["finish_position"] == 1).astype(int))],
        callbacks=[lgb.early_stopping(100, verbose=False)],
    )
    raw = booster.predict(_prepare(test, cols), num_iteration=booster.best_iteration)
    gain = pd.Series(booster.feature_importance("gain"), index=cols)
    return _race_normalised(test, np.asarray(raw)), gain / gain.sum()


def _paired_ci(a: pd.Series, b: pd.Series, iters: int, seed: int = 42) -> tuple[float, float, float]:
    """レース単位の NLL 差 (a - b) の平均と 95% 区間。"""
    d = (a - b).dropna().to_numpy()
    rng = np.random.default_rng(seed)
    boots = d[rng.integers(0, len(d), size=(iters, len(d)))].mean(axis=1)
    return float(d.mean()), float(np.quantile(boots, 0.025)), float(np.quantile(boots, 0.975))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--train-end", default="2024-04-30")
    ap.add_argument("--valid-end", default="2024-10-31")
    ap.add_argument("--frame-start", default="2015-01-01")
    ap.add_argument("--frame-pickle", help="build_training_frame の結果 (cache の .pkl) を直接読み込む")
    ap.add_argument("--rounds", type=int, default=2000)
    ap.add_argument("--bootstrap-iters", type=int, default=2000)
    args = ap.parse_args()

    configure_logging()
    engine = make_engine(db_path())
    with session_scope(engine) as session:
        frame = pd.read_pickle(args.frame_pickle) if args.frame_pickle else build_training_frame(session)
        hist = _add_features(_load_history(session))
    engine.dispose()

    new_cols = [c for g in GROUPS.values() for c in g]
    frame = frame.merge(hist[["race_id", "horse_id", *new_cols]], on=["race_id", "horse_id"], how="left")
    frame = frame[frame["date"] >= args.frame_start]
    frame = frame[frame["finish_position"].notna() & frame["odds_win"].notna()].reset_index(drop=True)
    train, valid, test = _split(frame, args.train_end, args.valid_end)
    log.info("rows train=%d valid=%d test=%d (test %s..%s)",
             len(train), len(valid), len(test), test["date"].min(), test["date"].max())
    print("\n新しい列の充足率 (test):")
    for c in new_cols:
        print(f"  {c:22s} {test[c].notna().mean():6.1%}  平均 {test[c].mean():.3f}")

    odds_set = set(ODDS_FEATURE_COLUMNS)
    base_free = [c for c in FEATURE_COLUMNS if c in frame.columns and c not in odds_set]
    base_odds = [c for c in FEATURE_COLUMNS if c in frame.columns]
    variants = {"odds なし": base_free}
    for g, cols in GROUPS.items():
        variants[f"odds なし + {g}"] = base_free + cols
    variants["odds なし + 3 つ全部"] = base_free + new_cols
    variants["odds あり"] = base_odds
    variants["odds あり + 3 つ全部"] = base_odds + new_cols

    market = _market_probs(test)
    results = {}
    for label, cols in variants.items():
        probs, gain = _fit_predict(train, valid, test, cols, args.rounds)
        results[label] = (_scores(test, probs, label, market), gain)
        log.info("%s done", label)

    races = next(iter(results.values()))[0]["races"]
    print(f"\n評価: {races:,} レース ({test['date'].min()}..{test['date'].max()})")
    print(f"\n{'':24s} {'field NLL':>10} {'対市場':>9} {'対ベース':>9} {'95% 区間':>20} {'corr':>7}")
    for label, (r, _) in results.items():
        base = "odds あり" if label.startswith("odds あり") else "odds なし"
        rb = results[base][0]
        if label == base:
            delta = "—"
            ci = ""
        else:
            # per_race はどちらも「モデル - 市場」。差を取ると市場の項が相殺され、モデル間の差になる
            m, lo, hi = _paired_ci(r["per_race"], rb["per_race"], args.bootstrap_iters)
            delta = f"{m:+.4f}"
            ci = f"[{lo:+.4f}, {hi:+.4f}]"
        print(f"{label:24s} {r['field_nll']:>10.4f} {r['field_nll'] - r['field_nll_market']:>+9.4f} "
              f"{delta:>9} {ci:>20} {r['corr']:>7.3f}")

    _, gain = results["odds なし + 3 つ全部"]
    print("\n「odds なし + 3 つ全部」での gain の割合 (新しい列):")
    for c in new_cols:
        print(f"  {c:22s} {gain[c]:6.2%}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
