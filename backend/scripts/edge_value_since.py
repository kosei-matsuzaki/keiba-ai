"""割安さのモデル (ai/edge/value) の 2018 年以降の予測を、2004 年からのデータで学習するかを決める比較。

2018〜2026 年の各年を、それより前の年だけで学習して予測する。変えるのは 1 段目の期間だけで、2 段目の学習は
どれも 2005 年からの同じ表を使う。

- now:    特徴量の集計も学習も 2015 年から (今の方式)
- full:   特徴量の集計も学習も 2004 年から (採否の対象)
- recent: 特徴量の集計は 2004 年から、学習は 2015 年から (差の理由を調べるための参考)

結果を見る前に決めた基準: 期待値の当てはまり (払戻のポアソン損失) の差で決める。full と now を比べ、単勝の差の
95% 区間がすべて改善の側にあり、複勝の差も改善の側にあれば採用する。回収率は参考として表示する。

全期間の表をメモリに置かず、入力はファイルから少しずつ読む。``current.txt`` と運用モデルは変えない。

Usage (backend/ で、順に実行する):
    python scripts/edge_value_since.py table 2015 && python scripts/edge_value_since.py table 2004
    python scripts/edge_value_since.py check    # 今の方式の 2018 年を計算し直し、保存済みの値と一致するか確かめる
    python scripts/edge_value_since.py paths    # 2026 年の推移の表
    python scripts/edge_value_since.py first now|full|recent
    python scripts/edge_value_since.py second now|full|recent
    python scripts/edge_value_since.py report

2026-12-28 に表の持ち方と学習の開始年を変えたため、再現するにはコミット afc0ff9 のコードで実行する。
"""

from __future__ import annotations

import os
import sys
import time

import lightgbm as lgb
import numpy as np
import pandas as pd

from ai.edge import prerace
from ai.edge.data import results_table
from ai.edge.extra import mining_features
from ai.edge.features import KEYS
from ai.edge.market import cache_dir, market_table
from ai.edge.train import picks
from ai.edge.value import (
    _FIRST_ROUNDS,
    _PARAMS,
    _SEEDS,
    BETS,
    MARKET,
    RULES,
    Payout,
    _exposure,
    _pays,
    fit_second,
    moves,
    outputs,
    shake,
)  # fmt: skip
from core.paths import db_path, jravan_dir
from db.jravan_db import make_jravan_engine
from db.session import make_engine

HOME = jravan_dir() / "experiments" / "since"
VARIANTS = {"now": ("2015", "2015"), "full": ("2004", "2004"), "recent": ("2004", "2015")}  # (集計, 学習)
SHIFT = int(os.getenv("SEED_SHIFT", "0"))  # 1 段目の乱数を変えて、差が偶然でないか確かめるときに使う
if SHIFT:
    VARIANTS = {f"{k}-s{SHIFT}": v for k, v in VARIANTS.items() if k != "recent"}
BASE = next(iter(VARIANTS))
YEARS = range(prerace.SPLIT_YEAR, 2027)
_PERIODS = {"2018〜2020": (2018, 2020), "2021〜2023": (2021, 2023), "2024〜2026": (2024, 2026), "2018〜2026": (2018, 2026)}


def table(since: str) -> None:
    """1 段目の表を、結果とオッズ (meta) と、特徴量 (x) に分けて保存する。列の順は ``load_table`` と同じ。"""
    os.environ["KEIBA_EDGE_SINCE"] = since
    engine = make_engine(db_path())
    meta = prerace._small(results_table(engine, market_table()))
    parts = [lambda n=n: pd.read_pickle(cache_dir() / n)[1] for n in ("features.pkl", "extra.pkl")]
    parts.append(lambda: mining_features(meta[KEYS], everything=True))
    names, width = [], 144 - len(MARKET)
    x = np.lib.format.open_memmap(HOME / f"x-{since}.npy", "w+", "float32", (len(meta), width))
    for load in parts:
        part = load()
        columns = [c for c in part if c not in KEYS]
        at = pd.MultiIndex.from_frame(part[KEYS]).get_indexer(pd.MultiIndex.from_frame(meta[KEYS]))
        assert (at >= 0).all(), "特徴量の無い出走馬がある"
        for i in range(0, len(meta), 100_000):
            x[i : i + 100_000, len(names) : len(names) + len(columns)] = part[columns].take(at[i : i + 100_000]).to_numpy("float32")
        names += columns
        del part
    assert len(names) == width, len(names)
    x.flush()
    meta["starts"] = x[:, names.index("starts")]
    meta.attrs["names"] = names
    meta.to_pickle(HOME / f"meta-{since}.pkl")
    print(since, x.shape, meta["date"].min(), meta["date"].max(), flush=True)


def frame() -> pd.DataFrame:
    """2 段目に使う表。2017 年までは運用中のもの、2018 年以降は ``d_*`` が今の方式の 1 段目の値。"""
    parts = [pd.read_pickle(prerace._early_file()).frame, pd.read_pickle(HOME.parent / "value-frame.pkl")]
    if (HOME / "paths.pkl").exists():
        last = pd.read_pickle(HOME / "paths.pkl")
        parts.append(last[last["date"] > parts[1]["date"].max()])
    out = pd.concat(parts, ignore_index=True)
    return out.drop(columns=[c for c in out if c.startswith("quinella_")])


def paths() -> None:
    meta = pd.read_pickle(HOME / "meta-2015.pkl")
    now = prerace.load_paths(meta[meta["date"] >= "2025-12-01"].reset_index(drop=True), make_jravan_engine())
    now.to_pickle(HOME / "paths.pkl")
    print(now["race_id"].nunique(), now["date"].min(), now["date"].max())


class Rows(lgb.Sequence):
    """特徴量をファイルから、``MARKET`` をメモリから読み、つなげて渡す。"""

    batch_size = 50_000

    def __init__(self, x: np.ndarray, market: pd.DataFrame) -> None:
        self.x = x
        self.market = np.log(market[MARKET].clip(lower=1e-6).to_numpy()).astype("float32")

    def __getitem__(self, i):  # noqa: ANN001, ANN204
        return np.concatenate([self.x[i], self.market[i]], axis=-1).astype("float64")

    def __len__(self) -> int:
        return len(self.x)


def first(variant: str, years: range = YEARS) -> pd.DataFrame:
    """各年の 1 段目の予測。``value.fit_first`` と同じ手順。"""
    source, since = VARIANTS[variant]
    meta = pd.read_pickle(HOME / f"meta-{source}.pkl")
    x = np.load(HOME / f"x-{source}.npy", mmap_mode="r")
    now = frame()[[*KEYS, "date", *MARKET]]
    begin, out = int(np.searchsorted(meta["date"], f"{since}-01-01")), []
    for year in years:
        t0, start = time.time(), f"{year}-01-01"
        end = int(np.searchsorted(meta["date"], start))
        past = meta.iloc[begin:end].reset_index(drop=True)
        seen = now[(now["date"] < start) & (now["date"] >= f"{since}-01-01")]
        moved = moves(past[past["race_id"].isin(set(seen["race_id"]))], seen)
        payout = Payout.fit(past["place_low"], past["place_high"], past["pay_place"])
        base, pay = _exposure(past, payout), _pays(past)
        ds = lgb.Dataset(Rows(x[begin:end], shake(past[["race_id", *MARKET]], moved, SHIFT)), params=_PARAMS).construct()
        target = now[now["date"].str[:4] == str(year)].reset_index(drop=True)
        at = pd.MultiIndex.from_frame(meta[KEYS]).get_indexer(pd.MultiIndex.from_frame(target[KEYS]))
        z = Rows(x[np.sort(at)], target.iloc[np.argsort(at)])[:]
        d = target.iloc[np.argsort(at)][KEYS].copy()
        for bet in BETS:
            level = float(np.log((pay[bet] * base[bet]).sum() / base[bet].sum()))
            ds.set_label(pay[bet] * base[bet])
            ds.set_init_score(np.log(base[bet]) + level)
            trees = [lgb.train({**_PARAMS, "seed": s}, ds, _FIRST_ROUNDS) for s in range(SHIFT, SHIFT + _SEEDS)]
            d[f"d_{bet}"] = (level + np.mean([m.predict(z, raw_score=True) for m in trees], axis=0)).astype("float32")
        out.append(d)
        print(variant, year, f"学習 {len(past)} 頭 {time.time() - t0:.0f} 秒", flush=True)
    return pd.concat(out, ignore_index=True)


def check() -> None:
    d = first("now", range(2018, 2019))
    m = d.merge(frame()[[*KEYS, "d_win", "d_place"]], on=KEYS, suffixes=("", "_saved"), validate="1:1")
    for b in BETS:
        diff = m[f"d_{b}"] - m[f"d_{b}_saved"]
        print(b, len(m), "差の最大", float(diff.abs().max()), "相関", float(m[f"d_{b}"].corr(m[f"d_{b}_saved"])))


def interval(daily: np.ndarray, value, rounds: int = 4000) -> tuple[float, float]:  # noqa: ANN001
    """開催日を単位にした 95% 区間。"""
    rng = np.random.default_rng(0)
    return tuple(np.quantile([value(daily[rng.integers(0, len(daily), len(daily))].sum(0)) for _ in range(rounds)], [0.025, 0.975]))


def second(name: str) -> None:
    """2 段目まで計算した各年の予測と、当てはまりの損失。"""
    base = frame()
    features = [c for c in base if c not in prerace.NOT_PATH]
    base["year"] = base["date"].str[:4].astype(int)
    new = base[KEYS].merge(pd.read_pickle(HOME / f"first-{name}.pkl"), on=KEYS, how="left")
    for b in BETS:
        base[f"d_{b}"] = new[f"d_{b}"].fillna(base[f"d_{b}"]).to_numpy()
    parts = []
    for year in YEARS:
        past, test = base[base["year"] < year], base[base["year"] == year].reset_index(drop=True)
        payout, stage = prerace._payout(past), fit_second(past, features)
        score = stage.score(test[stage.features].to_numpy("float32"))
        pred = outputs(test, {b: test[f"d_{b}"] + score[b] for b in BETS}, payout)
        close, out = _exposure(test, payout, "close_"), test[[*KEYS, "date", "year", "win_odds", "pay_win", "pay_place"]].copy()
        for b in BETS:
            s = np.log(pred[f"ev_{b}"])
            out[f"loss_{b}"], out[f"ev_{b}"] = close[b] * (np.exp(s) - test[f"pay_{b}"] * s), pred[f"ev_{b}"]
            out[f"pick_{b}"] = picks(pred, b, RULES[b])
        parts.append(out)
    pd.concat(parts, ignore_index=True).to_pickle(HOME / f"second-{name}.pkl")
    print(name, "2 段目まで終了", flush=True)


def report() -> None:
    by = {n: pd.read_pickle(HOME / f"second-{n}.pkl") for n in VARIANTS}
    now = by[BASE]
    for b in BETS:
        for label, (lo, hi) in _PERIODS.items():
            keep = now["year"].between(lo, hi)
            print(f"{b} {label}")
            for name, g in by.items():
                assert (g["race_id"] == now["race_id"]).all()
                q = g[keep]
                pay = q[f"pay_{b}"].where(q[f"pick_{b}"], 0)
                one = pd.DataFrame({
                    "loss": q[f"loss_{b}"] - now.loc[keep, f"loss_{b}"], "n": 1, "pay": pay, "bets": q[f"pick_{b}"].astype(int),
                    "pay0": now.loc[keep, f"pay_{b}"].where(now.loc[keep, f"pick_{b}"], 0), "bets0": now.loc[keep, f"pick_{b}"].astype(int),
                })  # fmt: skip
                daily = one.groupby(q["date"]).sum().to_numpy("float64")
                total, loss, roi = daily.sum(0), lambda s: s[0] / s[1] * 1e5, lambda s: s[2] / s[3]
                gap = lambda s: s[2] / s[3] - s[4] / s[5]  # noqa: E731
                m, r, g_ = interval(daily, loss), interval(daily, roi), interval(daily, gap)
                print(f"    {name:6} 損失の差 {loss(total):+.2f} [{m[0]:+.2f}, {m[1]:+.2f}]  回収率 {roi(total):.3f} [{r[0]:.3f}, {r[1]:.3f}]"
                      f" {int(total[3])} 点  差 {gap(total):+.3f} [{g_[0]:+.3f}, {g_[1]:+.3f}]")


def main() -> int:
    HOME.mkdir(parents=True, exist_ok=True)
    command, *rest = sys.argv[1:]
    if command == "first":
        first(rest[0]).to_pickle(HOME / f"first-{rest[0]}.pkl")
    else:
        {"table": table, "paths": paths, "check": check, "second": second, "report": report}[command](*rest)
    return 0


if __name__ == "__main__":
    sys.exit(main())
