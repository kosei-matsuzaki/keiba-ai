"""発走 N 分前のオッズで購入候補を選んだ場合の成績を、確定オッズで選んだ場合と比較する。

前進検証は確定オッズで購入候補を選んでいるが、実際に購入できるのは締切前である。
``jobs.fetch_jravan_odds`` が保存した時系列オッズを使い、同じレースを次の 2 通りで選び直す。
モデル・購入条件・払戻は共通で、変えるのは選ぶ時点のオッズだけである。

- ``win_place``: 単勝・複勝だけを使う型。発走前の実際の値だけで計算するので、そのまま比較できる
- ``full``: 全券種を使う型。JRA-VAN はワイド・馬単・三連複・三連単の過去の推移を提供しないため、
  馬ごとの支持率が単勝と同じ比率で動いたと仮定する。**結果は目安である**

購入条件 (``RULES``) は、この結果を見て調整しない。

Usage:
    python -m ai.edge.timing                    # 発走 10・5・3 分前
    python -m ai.edge.timing --offsets 5 --variants win_place
"""

from __future__ import annotations

import argparse
import json
import sys
from concurrent.futures import ProcessPoolExecutor
from datetime import timedelta
from pathlib import Path

import numpy as np
import pandas as pd
from sqlalchemy import Engine

from ai.edge.data import training_table
from ai.edge.features import KEYS
from ai.edge.market import cache_dir
from ai.edge.model import VARIANTS, EdgeModel
from ai.edge.stats import interval
from ai.edge.train import FIRST_TEST_YEAR, MAX_WIN_ODDS, RULES, picks
from core.logging import configure_logging, get_logger
from core.paths import data_dir, db_path
from db.jravan_db import (
    announced_at,
    iter_series,
    jravan_db_path,
    make_jravan_engine,
    parse_win_place,
)
from db.odds_db import odds_session_scope
from db.session import make_engine

log = get_logger(__name__)

OFFSETS = (10, 5, 3)
CONFIRMED = 0  # 確定オッズを表す offset
_WIN_PLACE = "0B41"
_MAX_STALE = 15  # 指定した時点より、これ以上前の値しか無いレースは比較に使わない (分)
_SNAP = ["snap_win", "snap_low", "snap_high"]


def snapshots(store: Engine, offsets: tuple[int, ...] = OFFSETS, since: str = "") -> pd.DataFrame:
    """発走 N 分前の時点で取得できた最新のオッズ。1 行が (レース, 馬番, offset)。"""
    rows = []
    with odds_session_scope(store) as s:
        for race_id, post, records in iter_series(s, _WIN_PLACE, since):
            timed = [(at, r) for r in records if (at := announced_at(r, post)) is not None]
            for offset in offsets:
                limit = post - timedelta(minutes=offset)
                usable = [x for x in timed if x[0] <= limit]
                if not usable:
                    continue
                at, record = max(usable, key=lambda x: x[0])
                if limit - at > timedelta(minutes=_MAX_STALE):
                    continue
                parsed = parse_win_place(record, post)
                minutes = (post - at).total_seconds() / 60
                rows += [
                    (race_id, no, offset, minutes, *values) for no, values in (parsed.odds if parsed else {}).items()
                ]
    return pd.DataFrame(rows, columns=[*KEYS, "offset", "minutes", *_SNAP])


def at_snapshot(df: pd.DataFrame, snap: pd.DataFrame) -> pd.DataFrame:
    """``df`` のオッズを発走前の値に差し替える。出走馬が 1 頭でも欠けるレースは除く。"""
    out = df.merge(snap[[*KEYS, *_SNAP]], on=KEYS, how="left")
    complete = out[_SNAP].notna().all(axis=1).groupby(out["race_id"]).transform("all")
    out = out[complete].reset_index(drop=True)
    race = out["race_id"]
    inv = 1 / out["snap_win"]
    share = inv / inv.groupby(race).transform("sum")
    ratio = share / out["win_share"]
    for c in VARIANTS["full"]:
        if c.startswith("place_") or c == "win_share":
            continue
        moved = out[c] * ratio
        out[c] = moved / moved.groupby(race).transform("sum") * out.groupby("race_id")[c].transform("sum")
    out["win_share"], out["win_odds"] = share, out["snap_win"]
    out["place_low"], out["place_high"] = out["snap_low"], out["snap_high"]
    return out.drop(columns=_SNAP)


_KEEP = ["date", "year", "pay_win", "pay_place", "win", "top3"]


def _fold(args: tuple[str, str, int, str, int | None]) -> pd.DataFrame:
    """``year`` を、それより前の年だけで学習したモデルで予測する。``explain`` の時点には理由も付ける。"""
    path, snap_path, year, variant, explain = args
    df, snap = pd.read_pickle(path), pd.read_pickle(snap_path)
    test = df[(df["year"] == year) & df["race_id"].isin(snap["race_id"])].reset_index(drop=True)
    df = df[df["year"] < year].reset_index(drop=True)
    model = EdgeModel.fit(df, variant, threads=6)
    del df
    inputs = {int(o): at_snapshot(test, g) for o, g in snap.groupby("offset")}
    # どの時点でも同じレースを比べる
    common = set.intersection(*(set(x["race_id"]) for x in inputs.values()))
    inputs[CONFIRMED] = test
    parts = []
    for offset, x in inputs.items():
        x = x[x["race_id"].isin(common)].reset_index(drop=True)
        pred = model.predict(x, explain=offset == explain)
        pred[_KEEP] = x[_KEEP]
        pred["offset"], pred["variant"] = offset, variant
        parts.append(pred)
    return pd.concat(parts, ignore_index=True)


def compare_years(
    table: Path, snap: Path, years: list[int], variants: tuple[str, ...], explain: int | None = None
) -> pd.DataFrame:
    """``years`` の各年を、保存した表 (``table``・``snap``) から時点ごとに予測する。"""
    jobs = [(str(table), str(snap), y, v, explain) for v in variants for y in years]
    parts = []
    # 1 年ごとにプロセスを作り直し、LightGBM が使ったメモリを確実に返す
    with ProcessPoolExecutor(1, max_tasks_per_child=1) as ex:
        for job, part in zip(jobs, ex.map(_fold, jobs), strict=True):
            log.info("Compared %s %d", job[3], job[2])
            parts.append(part)
    return pd.concat(parts, ignore_index=True) if parts else pd.DataFrame()


def _spread(final: pd.Series, before: pd.Series) -> dict:
    move = np.log(final / before)
    return {"std": round(float(move.std()), 4), "median_abs": round(float(move.abs().median()), 4)}


def compare(pred: pd.DataFrame) -> list[dict]:
    """型・時点・券種ごとの成績と、確定オッズで選んだ場合との一致。"""
    out = []
    for variant, v in pred.groupby("variant"):
        final = v[v["offset"] == CONFIRMED].set_index(KEYS)
        for offset, g in v.groupby("offset"):
            g = g.set_index(KEYS)
            final_odds = final.loc[g.index]
            usual = g["win_odds"] < MAX_WIN_ODDS
            for bet in RULES:
                chosen, base = picks(g, bet), picks(final_odds, bet)
                q, both, pay = g[chosen], (chosen & base).sum(), f"pay_{bet}"
                column = "win_odds" if bet == "win" else "place_payout"
                move = np.log(final_odds.loc[chosen, column] / g.loc[chosen, column])
                out.append(
                    {
                        "variant": variant, "offset": int(offset), "bet": bet,
                        "races": int(g.index.get_level_values(0).nunique()),
                        "bets": len(q),
                        "roi": round(float(q[pay].mean()), 4) if len(q) else None,
                        "ci": interval(q, pay),
                        # 発走前に選んだ馬のうち、確定オッズでも条件を満たした割合
                        "still_picked": round(float(both / chosen.sum()), 4) if chosen.any() else None,
                        # 選んだ馬のオッズが確定までに動いた比率。1 未満なら、選んだ後に下がっている
                        "picked_move": round(float(np.exp(move.mean())), 4) if len(q) else None,
                        "spread": _spread(final_odds.loc[usual, column], g.loc[usual, column]),
                    }
                )
    return out


def run(engine: Engine, store: Engine, offsets: tuple[int, ...], variants: tuple[str, ...]) -> dict | None:
    snap = snapshots(store, offsets)
    if snap.empty:
        return None
    df = training_table(engine)
    df = df.astype(dict.fromkeys(df.select_dtypes("float64").columns, "float32"))
    years = sorted(y for y in df.loc[df["race_id"].isin(snap["race_id"]), "year"].unique() if y >= FIRST_TEST_YEAR)
    table, snap_path = cache_dir() / "timing_table.pkl", cache_dir() / "timing_snapshots.pkl"
    df.to_pickle(table)
    snap.to_pickle(snap_path)
    minutes = snap.drop_duplicates(["race_id", "offset"]).groupby("offset")["minutes"].mean()
    del df, snap
    try:
        pred = compare_years(table, snap_path, [int(y) for y in years], variants)
    finally:
        table.unlink()
        snap_path.unlink()
    if pred.empty:
        return None
    return {
        "years": [int(y) for y in years],
        "minutes_before_post": {int(k): round(float(x), 1) for k, x in minutes.items()},
        "results": compare(pred),
    }


def _show(report: dict) -> None:
    print(f"対象: {report['years'][0]}〜{report['years'][-1]} 年")
    for offset, minutes in report["minutes_before_post"].items():
        print(f"  発走 {offset} 分前の判断に使ったオッズは、平均で発走 {minutes} 分前の値")
    names = {"win": "単勝", "place": "複勝", "win_place": "単勝・複勝だけを使う型", "full": "全券種を使う型 (目安)"}
    current = None
    for r in report["results"]:
        if r["variant"] != current:
            current = r["variant"]
            print(f"\n[{names[current]}] {r['races']} レース")
        when = "確定    " if r["offset"] == CONFIRMED else f"{r['offset']:>2} 分前 "
        if not r["bets"]:
            print(f"  {names[r['bet']]} {when} 購入なし")
            continue
        line = f"  {names[r['bet']]} {when} {r['bets']:>5} 点  回収率 {r['roi']:.3f} [{r['ci'][0]:.3f}, {r['ci'][1]:.3f}]"
        if r["offset"] != CONFIRMED:
            line += (
                f"  確定でも選ばれた {r['still_picked']:.0%}  選んだ馬のオッズ ×{r['picked_move']:.3f}"
                f"  変動の標準偏差 {r['spread']['std']:.1%}"
            )
        print(line)


def main() -> int:
    parser = argparse.ArgumentParser(description="Compare picks made on pre-race odds with confirmed odds")
    parser.add_argument("--offsets", default=",".join(map(str, OFFSETS)), help="発走の何分前か (カンマ区切り)")
    parser.add_argument("--variants", default="win_place,full")
    parser.add_argument("--db", type=Path, default=None, help="時系列オッズの保存先 (既定: data/jravan.db)")
    args = parser.parse_args()
    configure_logging()
    path = args.db or jravan_db_path()
    if not path.exists():
        print("時系列オッズがありません。先に python -m jobs.fetch_jravan_odds を実行してください", file=sys.stderr)
        return 1
    offsets = tuple(int(x) for x in args.offsets.split(","))
    report = run(make_engine(db_path()), make_jravan_engine(path), offsets, tuple(args.variants.split(",")))
    if report is None:
        print("比較できるレースがありません", file=sys.stderr)
        return 1
    _show(report)
    if args.db is None:
        out = data_dir() / "reports" / "edge_odds_timing.json"
        out.parent.mkdir(exist_ok=True)
        out.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
