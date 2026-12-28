"""割安さのモデル (ai/edge/value) の、直近 1 年での評価。構成を決めた後に 1 回だけ実行する。

構成 (入力、段数、購入条件) は 2025-12-26 以前の結果だけで決めた。この結果を見て構成を変えると、
ここでの成績も見かけだけ高くなる。
以前のモデルは、同じレースを同じ 6 分前のオッズで、そのモデルの購入条件 (ai/edge/train.RULES) で選んだ値を示す。

Usage:
    python scripts/edge_final_year.py <以前のモデルのフォルダ>
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

from ai.edge import prerace, train
from ai.edge.value import BETS, RULES

SINCE = "2025-12-27"


def line(q: pd.DataFrame, bet: str) -> str:
    pay = f"pay_{bet}"
    if q.empty:
        return "購入なし"
    daily = q.groupby("date")[pay].agg(["sum", "size"]).to_numpy()
    at = np.random.default_rng(0).integers(0, len(daily), (4000, len(daily)))
    roi = daily[at].sum(axis=1)
    low, high = np.quantile(roi[:, 0] / roi[:, 1], [0.025, 0.975])
    return f"回収率 {q[pay].mean():.3f} [{low:.3f}, {high:.3f}] {len(q)} 点、的中率 {(q[pay] > 0).mean():.3f}"


def main() -> int:
    models = {"新": train.current_dir(), "以前": train.edge_dir() / sys.argv[1]}
    preds = {k: pd.read_pickle(Path(v) / prerace.PRED_FILE)["pred"] for k, v in models.items()}
    preds = {k: p[p["date"] >= SINCE] for k, p in preds.items()}
    common = set(preds["新"]["race_id"]) & set(preds["以前"]["race_id"])
    for k, p in preds.items():
        print(k, models[k].name, p["date"].min(), p["date"].max(), p["race_id"].nunique(), "レース、共通", len(common))
    for bet in BETS:
        new, old = preds["新"], preds["以前"]
        print(bet, "新 (全レース)", line(new[train.picks(new, bet, RULES[bet])], bet))
        new, old = (p[p["race_id"].isin(common)] for p in (new, old))
        print(bet, "新 (共通のレース)", line(new[train.picks(new, bet, RULES[bet])], bet))
        print(bet, "以前 (共通のレース)", line(old[train.picks(old, bet, train.RULES[bet])], bet))
        print(bet, "全頭を購入 (共通のレース)", line(new, bet))
    return 0


if __name__ == "__main__":
    sys.exit(main())
