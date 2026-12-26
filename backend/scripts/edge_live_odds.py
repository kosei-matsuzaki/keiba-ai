"""発走前のオッズで判断することを前提に、Edge を学習・調整した場合の成績を検証する。

確定オッズだけで学習したモデルは、発走前の一時的なオッズのずれを「市場の見落とし」と取り違える。
実際の時系列オッズ (``data/jravan.db``) から動き方を測り、次の 2 つで補う。

- ``noise``: 過去の確定オッズを、実際と同じ動き方で発走前の値に戻してから学習する
- ``cal``: 発走前のオッズで予測した値と実際の結果のずれを、少数の係数で補正する。
  払戻は、選んだ馬のオッズが確定までにどう動くかを見込んだ値にする

決まり (結果を見てから変えない):

- 使うのは、発走前の実際の値がある単勝・複勝のオッズだけ (型は ``win_place``)
- 評価するのは時系列オッズのある期間の全レース。モデルは、その期間より前のデータだけで学習する
- 動き方と補正の係数は、開催月の偶数・奇数で分けた片方で求め、もう片方で評価する (互いに入れ替える)
- 主な指標は 1 着と 3 着内の対数損失。回収率は点数が少なく誤差が大きいため、区間とともに参考にする
- 購入条件 (``RULES``) は変えない

CLI (backend/ で実行。先に edge_jravan_features.py の table base が必要):
    python scripts/edge_live_odds.py
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.optimize import minimize
from scipy.special import expit, logit

sys.path.insert(0, str(Path(__file__).parent))
from edge_jravan_features import home, wait_for_memory

from ai.edge.features import KEYS
from ai.edge.model import VARIANTS, EdgeModel, softmax_by
from ai.edge.stats import interval
from ai.edge.timing import at_snapshot, snapshots
from ai.edge.train import MAX_WIN_ODDS, RULES
from core.logging import configure_logging, get_logger
from db.jravan_db import jravan_db_path, make_jravan_engine

log = get_logger(__name__)

OFFSETS = (5, 10)  # 使える値は、平均で発走の約 6 分前と約 11 分前
_BINS = 20
_WIN_PLACE = VARIANTS["win_place"]


def moves(final: pd.DataFrame, snap: pd.DataFrame, columns: list[str] = _WIN_PLACE) -> tuple[np.ndarray, list[np.ndarray]]:
    """確定時の単勝の支持率で分けた帯ごとの、発走前との対数比。1 頭分の ``columns`` は組のまま持つ。"""
    m = final[[*KEYS, *columns]].merge(snap[[*KEYS, *columns]], on=KEYS, suffixes=("", "_s"))
    d = np.column_stack([np.log(m[f"{c}_s"] / m[c]) for c in columns])
    edges = np.quantile(m["win_share"], np.linspace(0, 1, _BINS + 1)[1:-1])
    band = np.searchsorted(edges, m["win_share"])
    return edges, [d[band == b] for b in range(_BINS)]


def shake(
    df: pd.DataFrame, moved: tuple[np.ndarray, list[np.ndarray]], seed: int, columns: list[str] = _WIN_PLACE
) -> pd.DataFrame:
    """確定オッズの表を、実際の動き方で発走前の値に戻す。"""
    edges, pool = moved
    rng = np.random.default_rng(seed)
    band = np.searchsorted(edges, df["win_share"])
    d = np.empty((len(df), len(columns)))
    for b in range(_BINS):
        at = np.flatnonzero(band == b)
        d[at] = pool[b][rng.integers(0, len(pool[b]), len(at))]
    out = df.copy()
    move = {c: np.exp(d[:, i]) for i, c in enumerate(columns)}
    race = out["race_id"]
    for c in columns:
        if c.startswith("place_"):
            continue
        share = out[c] * move[c]  # 支持率の合計は変えない (馬連は 1 レースで 2)
        total = out.groupby("race_id")[c].transform("sum")
        out[c] = (share / share.groupby(race).transform("sum") * total).astype("float32")
    out["win_odds"] = df["win_odds"] * df["win_share"] / out["win_share"]
    out["place_low"] = (out["place_low"] * move["place_low"]).clip(lower=1.0).astype("float32")
    out["place_high"] = np.maximum(out["place_high"] * move["place_high"], out["place_low"]).astype("float32")
    return out


def _inputs(p: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
    win = np.column_stack([np.log(p["market_win"]), np.log(p["p_win"] / p["market_win"])])
    top3 = np.column_stack([np.ones(len(p)), logit(p["market_top3"]), logit(p["p_top3"]) - logit(p["market_top3"])])
    return win, top3


def _fit(loss, start: list[float]) -> np.ndarray:
    return minimize(loss, start, method="L-BFGS-B").x


def calibrate(train: pd.DataFrame, test: pd.DataFrame) -> pd.DataFrame:
    """``train`` で求めた係数で、``test`` の確率と払戻の見込みを補正する。"""
    out = test.copy()
    x, z = _inputs(train)
    group = pd.factorize(train["race_id"])[0]
    target = (train["win"] / train.groupby("race_id")["win"].transform("sum")).to_numpy()
    y = train["top3"].to_numpy("float64")
    b = _fit(lambda c: -(target * np.log(softmax_by(x @ c, group) + 1e-12)).sum() / (group.max() + 1), [1.0, 1.0])
    c = _fit(lambda c: (np.logaddexp(0, z @ c) - y * (z @ c)).mean(), [0.0, 1.0, 1.0])
    x, z = _inputs(test)
    out["p_win"] = softmax_by(x @ b, pd.factorize(test["race_id"])[0])
    out["p_top3"] = expit(z @ c)
    for bet, p, odds in (("win", "win", "win_odds"), ("place", "top3", "place_payout")):
        # 的中したときの払戻。発走前のオッズと、市場との見立ての差から見込む
        gap, market = f"p_{p}", f"market_{p}"

        def design(q: pd.DataFrame, gap: str = gap, market: str = market, odds: str = odds) -> np.ndarray:
            return np.column_stack([np.ones(len(q)), np.log(q[odds]), np.log(q[gap] / q[market])])

        paid = train[train[f"pay_{bet}"] > 0]
        a, v = design(paid), np.log(paid[f"pay_{bet}"].to_numpy("float64"))
        k = np.linalg.lstsq(a, v, rcond=None)[0]
        scale = float((np.exp(v) / np.exp(a @ k)).mean())
        out[f"ev_{bet}"] = out[f"p_{p}"] * scale * np.exp(design(test) @ k)
    log.info("係数: 1 着 %s、3 着内 %s", b.round(3), c.round(3))
    return out


def _loss(p: pd.DataFrame) -> tuple[pd.Series, pd.Series]:
    won = p["win"] > 0
    win = -np.log(p.loc[won, "p_win"]).groupby(p.loc[won, "date"]).sum()
    y = p["top3"]
    return win, (-(y * np.log(p["p_top3"]) + (1 - y) * np.log(1 - p["p_top3"]))).groupby(p["date"]).sum()


def show(name: str, p: pd.DataFrame, base: pd.DataFrame) -> None:
    line = f"{name:10s}"
    for mine, ref, n in zip(_loss(p), _loss(base), (int((p["win"] > 0).sum()), len(p)), strict=True):
        d = (mine - ref).to_numpy()
        idx = np.random.default_rng(0).integers(0, len(d), (4000, len(d)))
        low, high = np.percentile(d[idx].sum(1) / n * 1e5, [2.5, 97.5])
        line += f" | 損失 {mine.sum() / n:.5f} 差 {d.sum() / n * 1e5:+.0f}e-5 [{low:+.0f}, {high:+.0f}]"
    for bet, level in RULES.items():
        q = p[(p[f"ev_{bet}"] >= level) & (p["win_odds"] < MAX_WIN_ODDS)]
        if q.empty:
            line += f" | {bet} 0 点"
            continue
        line += f" | {bet} {len(q)} 点 見込み {q[f'ev_{bet}'].mean():.2f} 実績 {q[f'pay_{bet}'].mean():.3f} {interval(q, f'pay_{bet}')}"
    print(line, flush=True)


def _predict(model: EdgeModel, x: pd.DataFrame) -> pd.DataFrame:
    return model.predict(x).assign(**{c: x[c] for c in ("date", "win", "top3", "pay_win", "pay_place", "half")})


def main() -> None:
    configure_logging()
    snap = snapshots(make_jravan_engine(jravan_db_path()), OFFSETS)
    wait_for_memory(2.5)
    df = pd.read_pickle(home() / "table-base.pkl")
    final = df[df["race_id"].isin(snap["race_id"])].reset_index(drop=True)
    df = df[df["date"] < final["date"].min()].reset_index(drop=True)
    final["half"] = final["date"].str[5:7].astype(int) % 2
    log.info("学習 %d レース、評価 %d レース (%s から)", df["race_id"].nunique(), final["race_id"].nunique(), final["date"].min())
    before = {o: at_snapshot(final, snap[snap["offset"] == o]) for o in OFFSETS}
    plain = EdgeModel.fit(df, "win_place", threads=6)
    confirmed = _predict(plain, final)
    for offset in OFFSETS:
        x = before[offset]
        base = _predict(plain, x)
        parts = []
        for half in (0, 1):
            moved = moves(final[final["half"] != half], x[x["half"] != half])
            parts.append(_predict(EdgeModel.fit(shake(df, moved, half), "win_place", threads=6), x))
            log.info("発走 %d 分前: %d/2", offset, half + 1)
        noise = pd.concat([p[p["half"] == h] for h, p in enumerate(parts)]).sort_index()
        arms = {
            "今のまま": base,
            "cal": pd.concat([calibrate(base[base["half"] != h], base[base["half"] == h]) for h in (0, 1)]).sort_index(),
            "noise": noise,
            # 補正の係数を求める側の予測にも、同じ動き方で学習したモデルを使う
            "noise+cal": pd.concat(
                [calibrate(p[p["half"] != h], p[p["half"] == h]) for h, p in enumerate(parts)]
            ).sort_index(),
        }
        market = base.assign(p_win=base["market_win"], p_top3=base["market_top3"])
        print(f"\n発走 {offset} 分前まで ({x['race_id'].nunique()} レース)。差は「今のまま」との比較")
        show("確定オッズ", confirmed[confirmed["race_id"].isin(x["race_id"])], base)
        show("市場のみ", market.assign(ev_win=0.0, ev_place=0.0), base)
        for name, p in arms.items():
            show(name, p, base)


if __name__ == "__main__":
    main()
