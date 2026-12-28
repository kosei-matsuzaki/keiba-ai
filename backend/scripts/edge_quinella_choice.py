"""馬連の時系列オッズを、割安さのモデル (ai/edge/value) の入力に加えるかを決める比較。

2 段目の入力だけを変え、2009〜2025 年の各年を、それより前の年だけで学習して予測する。1 段目は共通。
直近 1 年 (2025-12-27 以降) は最後の評価に残し、ここでは使わない。

結果を見る前に決めた基準: 期待値の当てはまり (払戻のポアソン損失) の差で決める。単勝の差の 95% 区間が
すべて改善の側にあり、複勝の差も改善の側にあれば、馬連を加える。どちらかを満たさなければ加えない。
回収率は、差を言うのに必要な年数が足りないため、参考として表示する。

2026-12-28 に表の持ち方と学習の開始年を変えたため、再現するにはコミット afc0ff9 のコードで実行する。

Usage:
    python -m ai.edge.prerace early && python scripts/edge_quinella_choice.py
"""

from __future__ import annotations

import sys
import time

import numpy as np
import pandas as pd

from ai.edge import prerace
from ai.edge.train import picks
from ai.edge.value import BETS, RULES, _exposure, fit_second, outputs
from core.logging import configure_logging, get_logger
from core.paths import db_path, jravan_dir
from db.jravan_db import make_jravan_engine
from db.session import make_engine

log = get_logger(__name__)
UNTIL = "2025-12-27"
_PERIODS = {"2009〜2017": (2009, 2017), "2018〜2025": (2018, 2025), "2009〜2025": (2009, 2025)}


def frames() -> pd.DataFrame:
    """1 段目の予測と推移の特徴量を持つ、2005 年以降の全出走馬。"""
    path = jravan_dir() / "experiments" / "value-frame.pkl"
    old = pd.read_pickle(prerace._early_file())
    if path.exists():
        new = pd.read_pickle(path)
    else:
        table = prerace.load_table(make_engine(db_path()), UNTIL)
        now = prerace.load_paths(table, make_jravan_engine())
        new = prerace.walk(table, now, list(range(prerace.SPLIT_YEAR, 2026)), "2015-01-01", old.frame).frame
        new.to_pickle(path)
    return pd.concat([old.frame, new], ignore_index=True)


def interval(diff: pd.Series, n: int, rounds: int = 4000) -> tuple[float, float]:
    """開催日ごとの差の合計から、1 頭あたりの差の 95% 区間。"""
    rng, x = np.random.default_rng(0), diff.to_numpy()
    sums = x[rng.integers(0, len(x), (rounds, len(x)))].sum(axis=1)
    return tuple(np.quantile(sums, [0.025, 0.975]) / n)


def main() -> int:
    configure_logging()
    frame = frames()
    frame["year"] = frame["date"].str[:4].astype(int)
    columns = [c for c in frame if c not in prerace.NOT_PATH and c != "year"]
    inputs = {"馬連あり": columns, "馬連なし": [c for c in columns if not c.startswith("quinella_")]}
    log.info("入力 %s、馬連の推移があるレースの割合 %.3f", {k: len(v) for k, v in inputs.items()},
             frame["quinella_gap_5"].notna().mean())
    parts = []
    for year in range(prerace.FIRST_TEST_YEAR, 2026):
        t0, past = time.time(), frame[frame["year"] < year].reset_index(drop=True)
        test = frame[frame["year"] == year].reset_index(drop=True)
        payout = prerace._payout(past)
        base = _exposure(test, payout, "close_")
        out = test[["race_id", "no", "date", "year", "pay_win", "pay_place"]].copy()
        for name, features in inputs.items():
            stage = fit_second(past, features)
            score = stage.score(test[stage.features].to_numpy("float32"))
            pred = outputs(test, {b: test[f"d_{b}"] + score[b] for b in BETS}, payout)
            for b in BETS:
                s = np.log(pred[f"ev_{b}"])
                out[f"loss_{b}_{name}"] = base[b] * (np.exp(s) - test[f"pay_{b}"] * s)
                out[f"pick_{b}_{name}"] = picks(pred, b, RULES[b])
        parts.append(out)
        log.info("%d 年 (%.0f 秒)", year, time.time() - t0)
    df = pd.concat(parts, ignore_index=True)
    df.to_pickle(jravan_dir() / "experiments" / "quinella-choice.pkl")
    a, b_ = inputs
    for b in BETS:
        for label, (first, last) in _PERIODS.items():
            q = df[df["year"].between(first, last)]
            diff = q[f"loss_{b}_{a}"] - q[f"loss_{b}_{b_}"]
            low, high = interval(diff.groupby(q["date"]).sum(), len(q))
            print(f"{b} {label} 損失の差 (1e5 倍、負なら馬連ありが良い) {diff.mean() * 1e5:+.2f} [{low * 1e5:+.2f}, {high * 1e5:+.2f}]")
            for name in inputs:
                chosen = q[q[f"pick_{b}_{name}"]]
                daily = chosen.groupby("date")[f"pay_{b}"].agg(["sum", "size"]).to_numpy()
                at = np.random.default_rng(0).integers(0, len(daily), (4000, len(daily)))
                roi = daily[at].sum(axis=1)
                ci = np.quantile(roi[:, 0] / roi[:, 1], [0.025, 0.975])
                print(f"    {name} 回収率 {chosen[f'pay_{b}'].mean():.3f} [{ci[0]:.3f}, {ci[1]:.3f}] {len(chosen)} 点")
    return 0


if __name__ == "__main__":
    sys.exit(main())
