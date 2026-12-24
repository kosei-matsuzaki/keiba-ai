"""年ごとの前進検証と、運用モデルの保存。

Usage:
    python -m ai.edge.train                  # 前進検証 + 運用モデルの学習 (約 15 分)
    python -m ai.edge.train --skip-validation

前進検証は、ある年を「その年より前のデータだけ」で学習したモデルで予測する。買い方の基準
(``RULES``) は全期間で固定し、年ごとに選び直さない。結果は ``report.json`` に、馬ごとの
予測は ``walkforward.pkl`` に保存する (過去のレースを画面で見るときも、この予測を使う)。
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from concurrent.futures import ProcessPoolExecutor
from datetime import UTC, datetime
from itertools import pairwise
from pathlib import Path

import numpy as np
import pandas as pd

from ai.edge.data import training_table
from ai.edge.market import cache_dir
from ai.edge.model import VARIANTS, EdgeModel
from core.logging import configure_logging, get_logger
from core.paths import data_dir, db_path
from db.session import make_engine

log = get_logger(__name__)

FIRST_TEST_YEAR = 2018
# 単勝 60 倍以上は的中が少なく、期待値の誤差が大きいので買わない
MAX_WIN_ODDS = 60.0
# 券種ごとの、買う期待値の下限。検証の全期間で共通
RULES = {"win": 1.10, "place": 1.05}
_LEVELS = [0.90, 0.95, 1.00, 1.05, 1.10, 1.15]
_DRIFTS = [0.0, 0.05, 0.10, 0.20]
_BANDS = [0, 5, 10, 20, 40, int(MAX_WIN_ODDS)]


def edge_dir() -> Path:
    d = data_dir() / "models" / "edge"
    d.mkdir(parents=True, exist_ok=True)
    return d


def picks(df: pd.DataFrame, bet: str, level: float | None = None) -> pd.Series:
    """買い目の判定。"""
    level = RULES[bet] if level is None else level
    return (df[f"ev_{bet}"] >= level) & (df["win_odds"] < MAX_WIN_ODDS)


def _drifted(df: pd.DataFrame, sigma: float, rng: np.random.Generator) -> pd.DataFrame:
    """買う時点のオッズが確定値から ``sigma`` ずれていた場合の入力を作る。

    馬ごと・券種ごとに独立な対数正規のずれを仮定する。実際の締切直前の動きは特定の馬に偏るので、
    あくまで「どのくらい弱いか」を見るための目安である。
    """
    out = df.copy()
    shares = [c for c in VARIANTS["full"] if not c.startswith("place_")]
    for c in shares:
        noisy = out[c] * np.exp(rng.normal(0, sigma, len(out)))
        total = out.groupby("race_id")[c].transform("sum")
        out[c] = noisy / noisy.groupby(out["race_id"]).transform("sum") * total
    shift = np.exp(rng.normal(0, sigma, len(out)))
    out["place_low"] *= shift
    out["place_high"] *= shift
    out["win_odds"] = df["win_odds"] * df["win_share"] / out["win_share"]
    return out


def _fold(args: tuple[str, int, str]) -> pd.DataFrame:
    path, year, variant = args
    df = pd.read_pickle(path)
    test = df[df["year"] == year].reset_index(drop=True)
    df = df[df["year"] < year].reset_index(drop=True)
    model = EdgeModel.fit(df, variant, threads=6)
    del df
    rng = np.random.default_rng(year)
    parts = []
    for sigma in _DRIFTS:
        pred = model.predict(_drifted(test, sigma, rng)) if sigma else model.predict(test, explain=True)
        pred[["date", "year", "pay_win", "pay_place", "win", "top3"]] = test[
            ["date", "year", "pay_win", "pay_place", "win", "top3"]
        ]
        pred["drift"], pred["variant"] = sigma, variant
        parts.append(pred)
    return pd.concat(parts, ignore_index=True)


def interval(df: pd.DataFrame, pay: str, n: int = 2000) -> list[float] | None:
    """回収率の 95% 区間。同じ日のレースは独立ではないので、開催日ごとに取り直す。"""
    if df.empty:
        return None
    daily = df.groupby("date")[pay].agg(["sum", "count"]).to_numpy()
    idx = np.random.default_rng(0).integers(0, len(daily), (n, len(daily)))
    s = daily[idx].sum(axis=1)
    return [round(float(v), 4) for v in np.percentile(s[:, 0] / s[:, 1], [2.5, 97.5])]


def _summary(df: pd.DataFrame, bet: str, level: float) -> dict:
    return {"level": level, **_result(df[picks(df, bet, level)], bet)}


def _result(q: pd.DataFrame, bet: str) -> dict:
    pay = f"pay_{bet}"
    return {
        "bets": int(len(q)),
        "roi": round(float(q[pay].mean()), 4) if len(q) else None,
        "ci": interval(q, pay),
        "hit_rate": round(float((q[pay] > 0).mean()), 4) if len(q) else None,
    }


def _methods(full: pd.DataFrame, win_place: pd.DataFrame, bet: str) -> list[dict]:
    """買い方と材料を 1 つずつ変えた成績。画面の解説で、何が効いたかを示すために使う。"""
    p, market = ("p_win", "market_win") if bet == "win" else ("p_top3", "market_top3")
    price = full["win_odds" if bet == "win" else "place_payout"]
    by_market = full[picks(full.assign(**{f"ev_{bet}": full[market] * price}), bet)]
    race = full.groupby("race_id")
    chosen = {
        "favorite": full.loc[race["win_odds"].idxmin()],  # 1 番人気を毎レース買う
        "top_pick": full.loc[race[p].idxmax()],  # AI の本命を毎レース買う
        "market_only": by_market,  # 市場の見立てだけで期待値を計算して選ぶ
        "win_place": win_place[picks(win_place, bet)],  # 単勝・複勝のオッズだけを使う型
        "full": full[picks(full, bet)],  # 採用している方法
    }
    return [{"method": name, **_result(q, bet)} for name, q in chosen.items() if len(q)]


def _bands(df: pd.DataFrame, bet: str) -> list[dict]:
    """単勝オッズの帯ごとの、出走馬の数と買った馬の成績。"""
    chosen = df[picks(df, bet)]
    out = []
    for low, high in pairwise(_BANDS):
        inside = [x["win_odds"].ge(low) & x["win_odds"].lt(high) for x in (df, chosen)]
        out.append({"low": low, "high": high, "runners": int(inside[0].sum()), **_result(chosen[inside[1]], bet)})
    return out


def build_report(wf: pd.DataFrame) -> dict:
    """画面に出す検証結果。数値はすべて前進検証 (学習に使っていない年) のもの。"""
    report: dict = {"first_year": int(wf["year"].min()), "last_date": wf["date"].max(), "variants": {}}
    for variant, v in wf.groupby("variant"):
        base = v[v["drift"] == 0]
        entry: dict = {"races": int(base["race_id"].nunique()), "bets": {}}
        won, top3 = base["win"] > 0, base["top3"]
        entry["log_loss"] = {
            "win_market": round(float(-np.log(base.loc[won, "market_win"]).mean()), 5),
            "win_model": round(float(-np.log(base.loc[won, "p_win"]).mean()), 5),
            **{
                f"top3_{k}": round(
                    float(-(top3 * np.log(base[c]) + (1 - top3) * np.log(1 - base[c])).mean()), 5
                )
                for k, c in (("market", "market_top3"), ("model", "p_top3"))
            },
        }
        for bet, rule in RULES.items():
            q = base[picks(base, bet)]
            pay = f"pay_{bet}"
            daily = (q.groupby("date")[pay].sum() - q.groupby("date")[pay].count()).cumsum()
            monthly = daily.groupby(daily.index.str[:7]).last()
            entry["bets"][bet] = {
                "rule": rule,
                "chosen": _summary(base, bet, rule),
                "levels": [_summary(base, bet, x) for x in _LEVELS],
                "years": [
                    {"year": int(y), "bets": int(len(g)), "roi": round(float(g[pay].mean()), 4)}
                    for y, g in q.groupby("year")
                ],
                "drift": [
                    {"sigma": float(s), **_summary(g, bet, rule)} for s, g in v.groupby("drift")
                ],
                "profit": [{"month": m, "units": round(float(x), 1)} for m, x in monthly.items()],
            }
        report["variants"][variant] = entry
    base = {k: g.reset_index(drop=True) for k, g in wf[wf["drift"] == 0].groupby("variant")}
    if "full" in base:
        full = base["full"]
        report["methods"] = {b: _methods(full, base.get("win_place", full.iloc[:0]), b) for b in RULES}
        report["bands"] = {b: _bands(full, b) for b in RULES}
    return report


def validate(path: Path, years: range, out: Path, workers: int) -> pd.DataFrame:
    """年ごとの結果を ``out`` に保存しながら検証する。同じ ``out`` で呼び直すと、残りの年だけを計算する。"""
    jobs = [(str(path), y, v) for v in VARIANTS for y in reversed(years)]
    todo = [j for j in jobs if not _part(out, j).exists()]
    # 1 年ごとにプロセスを作り直し、LightGBM が使ったメモリを確実に返す
    with ProcessPoolExecutor(workers, max_tasks_per_child=1) as ex:
        for job, part in zip(todo, ex.map(_fold, todo), strict=True):
            part.to_pickle(_part(out, job))
            log.info("Validated %s %d", job[2], job[1])
    return pd.concat([pd.read_pickle(_part(out, j)) for j in jobs], ignore_index=True)


def _part(out: Path, job: tuple[str, int, str]) -> Path:
    return out / f"fold_{job[2]}_{job[1]}.pkl"


def main() -> int:
    parser = argparse.ArgumentParser(description="Train the edge model with walk-forward validation")
    parser.add_argument("--skip-validation", action="store_true", help="前進検証を省き、前回の結果を引き継ぐ")
    parser.add_argument("--workers", type=int, default=1, help="同時に学習する年の数 (1 つにつき約 2GB)")
    args = parser.parse_args()
    configure_logging()

    engine = make_engine(db_path())
    df = training_table(engine)
    df = df.astype(dict.fromkeys(df.select_dtypes("float64").columns, "float32"))
    races, years = int(df["race_id"].nunique()), range(FIRST_TEST_YEAR, int(df["year"].max()) + 1)
    log.info("Training table: %d races, %d runners", races, len(df))
    table = cache_dir() / "training.pkl"
    df.to_pickle(table)
    out = edge_dir() / datetime.now(UTC).strftime("%Y%m%dT%H%M%S")
    out.mkdir()
    current = current_dir()
    if args.skip_validation:
        if current is None:
            parser.error("--skip-validation には、前回の検証結果が必要です")
        for name in ("report.json", "walkforward.pkl"):
            shutil.copy2(current / name, out / name)
    else:
        del df  # 検証の間は子プロセスだけが表を持つ
        wf = validate(table, years, out, args.workers)
        kept = wf[wf["drift"] == 0].drop(columns="drift")
        floats = kept.select_dtypes("float64").columns
        kept.astype(dict.fromkeys(floats, "float32")).to_pickle(out / "walkforward.pkl")
        report = build_report(wf) | {"trained_races": races}
        (out / "report.json").write_text(json.dumps(report, ensure_ascii=False), encoding="utf-8")
        del wf
        for part in out.glob("fold_*.pkl"):
            part.unlink()
        df = pd.read_pickle(table)
    for variant in VARIANTS:
        EdgeModel.fit(df, variant).save(out / f"{variant}.pkl")
    table.unlink()
    # 全部保存できてから切り替える。途中で止まっても、前のモデルがそのまま使われる
    (edge_dir() / "current.txt").write_text(out.name, encoding="utf-8")
    log.info("Saved edge model to %s", out)
    return 0


def current_dir() -> Path | None:
    """運用中のモデルの場所。まだ学習していなければ None。"""
    pointer = data_dir() / "models" / "edge" / "current.txt"
    if not pointer.exists():
        return None
    path = pointer.parent / pointer.read_text(encoding="utf-8").strip()
    return path if path.is_dir() else None


if __name__ == "__main__":
    sys.exit(main())
