"""ブリンカー、馬場状態別、回り別の実績が、割安さのモデル (ai/edge/value) を改善するかの比較。

1 段目の特徴量だけを変え、2009〜2025 年の各年を、それより前の年だけで学習して予測する。
馬連の推移は一部の年しか無い時点で比べるため、どの組でも入力に含めない。
直近 1 年 (2025-12-27 以降) は最後の評価に残し、ここでは使わない。

結果を見る前に決めた基準: 期待値の当てはまり (払戻のポアソン損失) の差で決める。単勝の差の 95% 区間が
すべて改善の側にあり、複勝の差も改善の側にあれば、その特徴量を採用する候補とする。ブリンカーはすでに
入力に含まれているため、除いた場合に悪くなるかを確認する。回収率は参考として表示する。

Usage (結果は data/jravan/experiments/ に保存する。途中で止めても続きから始める):
    python scripts/edge_jravan_features.py extra going turn   # 特徴量を作る
    python scripts/edge_value_features.py

2026-12-28 に表の持ち方と学習の開始年を変えたため、再現するにはコミット afc0ff9 のコードで実行する。
"""

from __future__ import annotations

import os
import sys

import numpy as np
import pandas as pd
from edge_quinella_choice import UNTIL, interval

from ai.edge import prerace
from ai.edge.features import KEYS
from ai.edge.train import picks
from ai.edge.value import BETS, RULES, _exposure
from core.logging import configure_logging, get_logger
from core.paths import db_path, jravan_dir
from db.jravan_db import make_jravan_engine
from db.session import make_engine

log = get_logger(__name__)
ARMS = {"base": "今の入力", "no_blinker": "ブリンカーを除く", "going": "馬場状態別の実績を追加", "turn": "回り別の実績を追加"}
_PERIODS = {"2009〜2017": (2009, 2017), "2018〜2025": (2018, 2025), "2009〜2025": (2009, 2025)}


def _with(table: pd.DataFrame, arm: str) -> pd.DataFrame:
    if arm == "base":
        return table
    if arm == "no_blinker":
        return table.drop(columns=["blinker", "blinker_changed"])
    extra = table[KEYS].merge(pd.read_pickle(jravan_dir() / "experiments" / f"extra-{arm}.pkl"), on=KEYS, how="left")
    log.info("%s: 値のある割合 %.2f", arm, extra[f"horse_{arm}_n"].gt(0).mean())
    return pd.concat([table, extra.drop(columns=KEYS).set_index(table.index)], axis=1)


def run(period: str) -> None:
    """片方の期間について、すべての組を順に計算する。"""
    early = period == "early"
    since, first, last = ("2004", prerace._FIRST_FOLD, prerace.SPLIT_YEAR) if early else ("2015", prerace.SPLIT_YEAR, 2026)
    os.environ["KEIBA_EDGE_SINCE"] = since
    home = jravan_dir() / "experiments"
    left = [a for a in ARMS if not (home / f"value-features-{a}-{period}.pkl").exists()]
    if not left:
        return
    table = prerace.load_table(make_engine(db_path()), f"{last}-01-01" if early else UNTIL)
    now = prerace.load_paths(table, make_jravan_engine())
    now = now.drop(columns=[c for c in now if c.startswith("quinella_")])
    now.attrs["features"] = [c for c in now if c not in prerace.NOT_PATH]
    for arm in left:
        before = None if early else pd.read_pickle(home / f"value-features-{arm}-early.pkl")[0]
        out = prerace.walk(_with(table, arm), now, list(range(first, last)), f"{since}-01-01", before)
        pd.to_pickle((out.frame, out.pred), home / f"value-features-{arm}-{period}.pkl")
        log.info("%s %s を保存しました", ARMS[arm], period)


def report() -> None:
    home = jravan_dir() / "experiments"
    preds = {
        a: pd.concat([pd.read_pickle(home / f"value-features-{a}-{p}.pkl")[1] for p in ("early", "late")], ignore_index=True)
        for a in ARMS
    }
    base = preds["base"]
    exposure = _exposure(base, prerace._payout(base), "close_")
    loss = {
        (a, b): exposure[b] * (p[f"ev_{b}"] - p[f"pay_{b}"] * np.log(p[f"ev_{b}"])) for a, p in preds.items() for b in BETS
    }
    for a, p in preds.items():
        assert p[KEYS].equals(base[KEYS])
        print(f"\n{ARMS[a]}")
        for b in BETS:
            for label, (first, last) in _PERIODS.items():
                m = base["year"].between(first, last)
                chosen = p[m & picks(p, b, RULES[b])]
                text = f"  {b} {label} 回収率 {chosen[f'pay_{b}'].mean():.3f} ({len(chosen)} 点)"
                if a != "base":
                    d = (loss[a, b] - loss["base", b])[m]
                    low, high = interval(d.groupby(base["date"][m]).sum(), int(m.sum()))
                    text += f"  損失の差 (1e5 倍、負なら改善) {d.mean() * 1e5:+.2f} [{low * 1e5:+.2f}, {high * 1e5:+.2f}]"
                print(text)


def main() -> int:
    configure_logging()
    for period in ("early", "late"):
        run(period)
    report()
    return 0


if __name__ == "__main__":
    sys.exit(main())
