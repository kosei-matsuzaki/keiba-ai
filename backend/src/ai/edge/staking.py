"""購入額の配分と、購入額を反映した成績。

ケリー基準 ``(期待値 - 1) / (倍率 - 1)`` で、基準額に対する割合を決める。期待値が同じなら、的中しやすい馬や組ほど
高くなる。100 円単位に四捨五入するため、割合の小さい馬や組は購入しない。切り上げると、期待値が 1.0 をわずかに
超えるだけの馬や組が加わり、回収率が下がる (docs/archive/2026-edge-validation.md)。
"""

from __future__ import annotations

import numpy as np
import pandas as pd
from numpy.typing import ArrayLike

BANK = 10_000  # 基準額 (円)。収支によって増減させない
MAX_BANK = 30_000  # モデル画面のシミュレーションで選べる基準額の上限。過去の候補はこの額で購入する組まで残す
CAP = 0.05  # 1 点の上限。基準額に対する割合
UNIT = 100
# 全期間のほかに成績を分けて示す期間の、最初の年
LATER_FROM, RECENT_FROM = 2018, 2023


def shares(ev: ArrayLike, price: ArrayLike) -> np.ndarray:
    """1 点ごとの、基準額に対する割合。``price`` は的中した場合の倍率の見込み。"""
    ev, price = np.asarray(ev, "float64"), np.asarray(price, "float64")
    return np.minimum(np.clip(ev - 1, 0, None) / np.clip(price - 1, 0.1, None), CAP)


def stakes(ev: ArrayLike, price: ArrayLike, bank: int = BANK) -> np.ndarray:
    """1 点ごとの購入額 (円)。購入しなければ 0。"""
    return (np.floor(bank * shares(ev, price) / UNIT + 0.5) * UNIT).astype("int64")


def result(q: pd.DataFrame, pay: str = "pay", n: int = 2000) -> dict:
    """``stake`` 円ずつ購入した場合の成績。``pay`` は払戻の倍率の列。

    95% 区間は開催日ごとに取り直して求める。同じ日のレースは独立ではないためである。
    """
    if q.empty:
        return {"bets": 0, "stake": 0, "roi": None, "ci": None, "hit_rate": None}
    stake = q["stake"].to_numpy("float64")
    paid = stake * q[pay].to_numpy("float64")
    day = pd.factorize(q["date"])[0]
    a, b = np.bincount(day, stake), np.bincount(day, paid)
    m = np.random.default_rng(0).multinomial(len(a), np.full(len(a), 1 / len(a)), n)
    return {
        "bets": int(len(q)),
        "stake": int(stake.sum()),
        "roi": round(float(paid.sum() / stake.sum()), 4),
        "ci": [round(float(v), 4) for v in np.percentile((m @ b) / (m @ a), [2.5, 97.5])],
        "hit_rate": round(float((paid > 0).mean()), 4),
    }


def periods(q: pd.DataFrame, days: ArrayLike, pay: str = "pay") -> dict[str, dict]:
    """全期間 (``chosen``)、``LATER_FROM`` 年以降、``RECENT_FROM`` 年以降の成績。``days`` は検証した開催日。"""
    days = np.asarray(days, str)
    out = {}
    for name, year in (("chosen", 0), ("later", LATER_FROM), ("recent", RECENT_FROM)):
        first = f"{year:04d}"
        out[name] = result(q[q["date"].astype(str) >= first], pay) | {"days": int((days >= first).sum())}
    return out
