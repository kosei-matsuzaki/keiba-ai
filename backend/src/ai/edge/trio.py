"""三連複の候補。

1 頭ごとの予測 (``ai.edge.model``) を組の確率に広げる。各券種のオッズから求めた支持率と、
3 頭に対する AI の補正の合計を、条件付きロジットで重ねる。

連系 5 券種を同じ方法で検証し、後半の年でも回収率が 1.0 を上回ったのは 100 倍未満の三連複だけ
だった。その三連複も区間の下限は 1.0 に届かないため、画面では試験中として単勝・複勝と分ける。

Usage:
    python -m ai.edge.trio    # 運用中のモデルに、三連複の係数と検証結果を加える
"""

from __future__ import annotations

import json
import os
import pickle
import re
import sys
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from itertools import combinations
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.optimize import minimize
from scipy.special import logit
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from ai.edge.market import cache_dir
from ai.edge.model import softmax_by
from ai.edge.stats import interval
from core.logging import configure_logging, get_logger
from core.paths import db_path
from db.odds_db import RaceOdds, decompress_odds, make_odds_engine, odds_session_scope
from db.session import make_engine

log = get_logger(__name__)

# 検証の前半 (2019〜2022 年) で選び、後半で変えずに確かめた条件
RULE = 1.20
MAX_ODDS = 100.0
LATER_FROM = 2023
FILE = "trio.pkl"

_TYPES = ("単勝", "馬連", "ワイド", "三連複", "三連単")
_TRAIN_RACES = 5000  # 係数は 9 個なので、これより増やしても推定はほとんど変わらない
_DRIFTS = [0.0, 0.05, 0.10, 0.20]
_NUM = re.compile(r"\d+")
_NUMBERS = ["a", "b", "c"]
_SHARES = ["own", "trifecta", "wide", "quinella", "win"]


def load_odds(session: Session, race_id: str, *, confirmed: bool) -> dict[str, dict] | None:
    """計算に使う 5 券種のオッズ。1 つでも欠けていれば None。"""
    rows = session.execute(
        select(RaceOdds.bet_type, RaceOdds.data).where(
            RaceOdds.race_id == race_id, RaceOdds.is_confirmed == int(confirmed),
            RaceOdds.n_combos > 0, RaceOdds.bet_type.in_(_TYPES),
        )
    ).all()
    return {b: decompress_odds(blob) for b, blob in rows} if len(rows) == len(_TYPES) else None


def combo_table(odds: dict[str, dict], numbers: list[int]) -> pd.DataFrame:
    """出走馬 ``numbers`` の全組み合わせの、オッズと支持率の対数。"""
    no = np.sort(np.array(numbers))
    n = len(no)
    position = np.full(100, -1)
    position[no] = np.arange(n)

    def grid(bet_type: str, size: int) -> tuple[np.ndarray, np.ndarray]:
        """(組ごとの支持率, オッズ)。順序のある券種は、同じ組をまとめて足す。"""
        keys = np.array([[int(x) for x in _NUM.findall(k)] for k in odds[bet_type]])
        price = np.array([[float(v[0] or 0), float(v[1] or 0)] for v in odds[bet_type].values()])
        at = np.sort(position[keys], axis=1)
        ok = (at >= 0).all(axis=1) & (price[:, 0] > 0)
        at, price = tuple(at[ok].T), price[ok]
        high = np.where(price[:, 1] > 0, price[:, 1], price[:, 0])
        share, low = np.zeros((n,) * size), np.zeros((n,) * size)
        np.add.at(share, at, (1 / price[:, 0] + 1 / high) / 2)
        low[at] = price[:, 0]
        return share / share.sum(), low

    def log_of(x: np.ndarray) -> np.ndarray:
        return np.log(np.maximum(x, 1e-9))

    own, price = grid("三連複", 3)
    trifecta, _ = grid("三連単", 3)
    pairs = [log_of(grid(b, 2)[0]) for b in ("ワイド", "馬連")]
    win = np.full(n, 1e-4)
    for key, v in odds["単勝"].items():
        if position[int(key)] >= 0 and float(v[0] or 0) > 0:
            win[position[int(key)]] = 1 / float(v[0])
    win = log_of(win / win.sum())

    i, j, k = np.array(list(combinations(range(n), 3))).T
    table = pd.DataFrame(
        {
            "a": no[i], "b": no[j], "c": no[k], "odds": price[i, j, k],
            "own": log_of(own[i, j, k]), "trifecta": log_of(trifecta[i, j, k]),
            **{name: p[i, j] + p[i, k] + p[j, k] for name, p in zip(("wide", "quinella"), pairs, strict=True)},
            "win": win[i] + win[j] + win[k],
        }
    )
    return table[table["odds"] > 0].reset_index(drop=True)


def _inputs(table: pd.DataFrame, runners: pd.DataFrame) -> np.ndarray:
    """説明変数。``runners`` は馬番ごとの market_* と p_* (``EdgeModel.predict`` の結果)。"""
    position = np.full(100, -1)
    position[runners["no"].to_numpy()] = np.arange(len(runners))
    at = position[table[_NUMBERS].to_numpy()]
    market = logit(runners["market_top3"].to_numpy("float64"))
    top3 = logit(runners["p_top3"].to_numpy("float64")) - market
    win = np.log(runners["p_win"].to_numpy("float64") / runners["market_win"].to_numpy("float64"))
    return np.column_stack(
        [table[_SHARES], table["own"] ** 2 / 10, *(x[at].sum(axis=1) for x in (market, win, top3))]
    ).astype("float32")


@dataclass
class TrioModel:
    mean: np.ndarray
    std: np.ndarray
    coef: np.ndarray

    @classmethod
    def fit(cls, x: np.ndarray, hit: np.ndarray, race: np.ndarray) -> TrioModel:
        mean, std = x.mean(axis=0), x.std(axis=0)
        z, n = (x - mean) / std, int(race.max()) + 1
        target = hit / np.bincount(race, hit, n)[race]

        def loss(b: np.ndarray) -> tuple[float, np.ndarray]:
            p = softmax_by(z @ b, race)
            value = -(target * np.log(p + 1e-12)).sum() / n + 1e-4 * b @ b
            return value, z.T @ (p - target) / n + 2e-4 * b

        return cls(mean, std, minimize(loss, np.zeros(x.shape[1]), jac=True, method="L-BFGS-B").x)

    def probability(self, x: np.ndarray, race: np.ndarray) -> np.ndarray:
        return softmax_by((x - self.mean) / self.std @ self.coef, race)


def trio_picks(model: TrioModel, odds: dict[str, dict], runners: pd.DataFrame) -> list[dict]:
    """1 レースの購入候補。期待値の高い順。"""
    if len(runners) < 5:
        return []
    table = combo_table(odds, runners["no"].tolist())
    if table.empty:
        return []
    table["p"] = model.probability(_inputs(table, runners), np.zeros(len(table), int))
    return _as_dicts(_chosen(table.assign(ev=table["p"] * table["odds"])))


def _chosen(table: pd.DataFrame) -> pd.DataFrame:
    return table[(table["ev"] >= RULE) & (table["odds"] < MAX_ODDS)]


def _as_dicts(table: pd.DataFrame) -> list[dict]:
    return [
        {"numbers": [int(r[x]) for x in _NUMBERS], "odds": round(float(r["odds"]), 1),
         "p": round(float(r["p"]), 5), "ev": round(float(r["ev"]), 4)}
        for r in table.sort_values("ev", ascending=False).to_dict("records")
    ]


# ── 前進検証 ────────────────────────────────────────────────────────────────

_engine = None


def _tables_of(races: list[tuple[str, list[int]]]) -> pd.DataFrame:
    global _engine
    if _engine is None:
        _engine = make_odds_engine()
    parts = []
    with odds_session_scope(_engine) as s:
        for race_id, numbers in races:
            odds = load_odds(s, race_id, confirmed=True)
            if odds is not None:
                table = combo_table(odds, numbers)
                floats = dict.fromkeys(["odds", *_SHARES], "float32") | dict.fromkeys(_NUMBERS, "uint8")
                parts.append(table.astype(floats).assign(race_id=race_id))
    out = pd.concat(parts, ignore_index=True)
    return out.assign(race_id=out["race_id"].astype("category"))


def _year_table(year: int, runners: pd.DataFrame, workers: int) -> pd.DataFrame:
    """1 年分の全組み合わせ。オッズの展開に時間がかかるため、レースの顔ぶれが同じなら使い回す。"""
    path = cache_dir() / f"trio_{year}.pkl"
    races = [(str(r), g.tolist()) for r, g in runners.groupby("race_id")["no"] if len(g) >= 5]
    if path.exists():
        saved = pd.read_pickle(path)
        if saved["races"] == races:
            return saved["table"]
    chunks = [races[i : i + 200] for i in range(0, len(races), 200)]
    with ProcessPoolExecutor(workers) as ex:
        parts = list(ex.map(_tables_of, chunks))
    ids = np.concatenate([p["race_id"].astype(str).to_numpy(object) for p in parts])
    table = pd.concat([p.drop(columns="race_id") for p in parts], ignore_index=True)
    table["race_id"] = pd.Categorical(ids)
    pd.to_pickle({"races": races, "table": table}, path)
    return table


def payouts(engine: Engine, year: int) -> dict[tuple[str, int, int, int], float]:
    """``{(race_id, 馬番 3 つ): 払戻倍率}``。"""
    sql = "SELECT race_id, combo, amount FROM payouts WHERE bet_type = '三連複' AND race_id LIKE :y"
    with engine.connect() as con:
        rows = con.execute(text(sql), {"y": f"{year}%"}).all()
    return {(r, *sorted(int(x) for x in _NUM.findall(c))): amount / 100 for r, c, amount in rows}


def _dataset(
    year: int, runners: pd.DataFrame, workers: int, sample: int | None = None
) -> tuple[pd.DataFrame, np.ndarray]:
    """(組ごとの表, 説明変数)。払戻の分からないレースは除く。"""
    table = _year_table(year, runners, workers)
    paid = payouts(make_engine(db_path()), year)
    ids = sorted({key[0] for key in paid} & set(table["race_id"].cat.categories))
    if sample is not None and sample < len(ids):
        ids = sorted(np.random.default_rng(year).choice(ids, sample, replace=False).tolist())
    table = table[table["race_id"].isin(ids)].reset_index(drop=True)
    groups = dict(iter(runners[runners["race_id"].isin(ids)].groupby("race_id")))
    parts = [
        _inputs(table.iloc[rows], groups[r])
        for r, rows in sorted(table.groupby("race_id", observed=True).indices.items(), key=lambda x: x[1][0])
    ]
    keys = zip(table["race_id"].astype(str), *(table[x].tolist() for x in _NUMBERS), strict=True)
    table["pay_trio"] = np.array([paid.get(k, 0.0) for k in keys], "float32")
    return table, np.concatenate(parts)


def _train(years: list[int], runners: dict[int, pd.DataFrame], workers: int) -> TrioModel:
    xs, hits, races, offset = [], [], [], 0
    for year in years:
        table, x = _dataset(year, runners[year], workers, max(1, _TRAIN_RACES // len(years)))
        code = pd.factorize(table["race_id"])[0]
        won = np.bincount(code, table["pay_trio"] > 0) > 0  # 的中が無いレースは学習できない
        keep = won[code]
        code = pd.factorize(code[keep])[0]
        xs.append(x[keep])
        hits.append((table["pay_trio"].to_numpy()[keep] > 0).astype(float))
        races.append(code + offset)
        offset += int(code.max()) + 1
    return TrioModel.fit(np.concatenate(xs), np.concatenate(hits), np.concatenate(races))


def _drifted_ev(model: TrioModel, table: pd.DataFrame, x: np.ndarray, race: np.ndarray, sigma: float) -> np.ndarray:
    """購入時点のオッズが、組ごとに確定値から ``sigma`` ずれていた場合の期待値。"""
    shift = np.random.default_rng(len(table)).normal(0, sigma, len(table))
    x = x.copy()
    x[:, 0] -= shift
    x[:, 5] = x[:, 0] ** 2 / 10
    return model.probability(x, race) * table["odds"].to_numpy() * np.exp(shift)


def _stats(q: pd.DataFrame) -> dict:
    return {
        "bets": int(len(q)),
        "roi": round(float(q["pay_trio"].mean()), 4) if len(q) else None,
        "ci": interval(q, "pay_trio"),
        "hit_rate": round(float((q["pay_trio"] > 0).mean()), 4) if len(q) else None,
    }


def build(folder: Path, *, workers: int = 2) -> None:
    """``folder`` の前進検証の予測から、係数・過去の購入候補・検証結果を作って保存する。"""
    wf = pd.read_pickle(folder / "walkforward.pkl")
    wf = wf[wf["variant"] == "full"]
    dates = wf.drop_duplicates("race_id").set_index("race_id")["date"]
    columns = ["race_id", "no", "market_win", "market_top3", "p_win", "p_top3"]
    runners = {int(y): g[columns].reset_index(drop=True) for y, g in wf.groupby("year")}
    del wf
    years = sorted(runners)
    picks, drifts = [], {s: [] for s in _DRIFTS}
    for year in years[1:]:
        model = _train([y for y in years if y < year], runners, workers)
        table, x = _dataset(year, runners[year], workers)
        race = pd.factorize(table["race_id"])[0]
        table["p"] = model.probability(x, race)
        for sigma in _DRIFTS:
            ev = _drifted_ev(model, table, x, race, sigma) if sigma else table["p"] * table["odds"]
            q = _chosen(table.assign(ev=ev))
            q = q.assign(race_id=q["race_id"].astype(str), year=year)
            q["date"] = q["race_id"].map(dates)
            drifts[sigma].append(q)
        picks.append(drifts[0.0][-1])
        log.info("Validated trio %d: %d picks", year, len(picks[-1]))
        del table, x
    chosen = pd.concat(picks, ignore_index=True)
    report = {
        "rule": RULE, "max_odds": MAX_ODDS, "first_year": years[1], "later_from": LATER_FROM,
        "chosen": _stats(chosen), "later": _stats(chosen[chosen["year"] >= LATER_FROM]),
        "days": int(chosen["date"].nunique()),
        "years": [{"year": int(y), **_stats(g)} for y, g in chosen.groupby("year")],
        "drift": [{"sigma": s, **_stats(pd.concat(v, ignore_index=True))} for s, v in drifts.items()],
    }
    past = {str(r): _as_dicts(g) for r, g in chosen.groupby("race_id")}
    saved = {"model": _train(years, runners, workers), "past": past}
    (folder / FILE).write_bytes(pickle.dumps(saved))
    path = folder / "report.json"
    merged = json.loads(path.read_text(encoding="utf-8")) | {"trio": report}
    path.write_text(json.dumps(merged, ensure_ascii=False), encoding="utf-8")


def main() -> int:
    # ``python -m`` で動かすとこのモジュールは __main__ になり、そのまま保存した TrioModel は
    # API から読めない。読み込み直したほうの build を使う。
    from ai.edge import trio
    from ai.edge.train import current_dir

    configure_logging()
    folder = current_dir()
    if folder is None:
        log.error("Edge がまだ学習されていません。先に python -m ai.edge.train を実行してください")
        return 1
    trio.build(folder, workers=min(3, os.cpu_count() or 1))
    log.info("Saved trio model to %s", folder)
    return 0


if __name__ == "__main__":
    sys.exit(main())
