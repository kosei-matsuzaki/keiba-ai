"""検証結果の統計。"""

from __future__ import annotations

import numpy as np
import pandas as pd


def interval(df: pd.DataFrame, pay: str, n: int = 2000) -> list[float] | None:
    """回収率の 95% 区間。同じ日のレースは独立ではないので、開催日ごとに取り直す。"""
    if df.empty:
        return None
    daily = df.groupby("date")[pay].agg(["sum", "count"]).to_numpy()
    idx = np.random.default_rng(0).integers(0, len(daily), (n, len(daily)))
    s = daily[idx].sum(axis=1)
    return [round(float(v), 4) for v in np.percentile(s[:, 0] / s[:, 1], [2.5, 97.5])]
