"""連系の期待値を、発走の約 6 分前に分かる 1 頭ごとの割安さから直接学習し、実際の払戻で検証する。

組のオッズは過去の 6 分前の値が無いため、**入力にも選択にも使わない**。組の払戻を
払戻 × q ~ Poisson(exp(d) × q) とみなして d を学習する (q は単勝の支持率から求めた組の確率)。
単勝・複勝の期待値と支持率は、運用モデルの前進検証の予測 (それより前の年だけで学習) を使う。
決まりは結果を見る前に決めた: 2017 年までで方法を選び、2018 年以降は 1 回だけ評価する。

Usage:
    python scripts/edge_combo_value.py 馬連 [--final]
"""

from __future__ import annotations

import argparse
from itertools import combinations, permutations
from math import factorial

import lightgbm as lgb
import numpy as np
import pandas as pd
from scipy.optimize import minimize
from sqlalchemy import text

from ai.edge.prerace import PRED_FILE
from ai.edge.train import MAX_WIN_ODDS, current_dir
from core.paths import data_dir, db_path
from db.session import make_engine

# 券種: (頭数, 順序の有無)
TYPES = {"馬連": (2, False), "ワイド": (2, False), "馬単": (2, True), "三連複": (3, False), "三連単": (3, True)}
FIRST, SPLIT = 2012, 2018
TRAIN_ROWS = 2_500_000
OUT = data_dir() / "jravan" / "experiments" / "combos"


def runners(limit: float = MAX_WIN_ODDS) -> pd.DataFrame:
    p = pd.read_pickle(current_dir() / PRED_FILE)["pred"]
    p["field"] = p.groupby("race_id")["no"].transform("size")
    p["fav"] = p.groupby("race_id")["market_win"].transform("max")
    p = p[p["win_odds"] < limit].sort_values(["race_id", "win_odds", "no"])
    keep = ["race_id", "date", "year", "no", "field", "fav", "market_win", "market_top3", "ev_win", "ev_place"]
    return p[keep].reset_index(drop=True)


def pair_prices() -> pd.Series:
    """発走の約 6 分前の馬連のオッズ (edge_quinella_prices.py)。"""
    d = pd.read_pickle(OUT / "quinella-6min.pkl")
    code = d["race_id"].cat.codes.to_numpy("int64") * 10_000 + d["key"].to_numpy("int64")
    share = 1 / d["odds"].to_numpy("float64")
    total = np.bincount(d["race_id"].cat.codes, share)
    order = np.argsort(code)
    return d["race_id"].cat.categories, code[order], np.log(share / total[d["race_id"].cat.codes])[order].astype("float32")


def pair_gap(prices: tuple, r: pd.DataFrame, at: np.ndarray) -> np.ndarray:
    """組に含まれる 2 頭ずつの、馬連の支持率と、単勝から求めた支持率の差 (対数)。"""
    names, codes, values = prices
    race = names.get_indexer(r["race_id"]).astype("int64")
    no, q = r["no"].to_numpy("int64"), r["market_win"].to_numpy("float64")
    out = []
    for i, j in combinations(range(at.shape[1]), 2):
        a, b = at[:, i], at[:, j]
        code = race[a] * 10_000 + np.minimum(no[a], no[b]) * 100 + np.maximum(no[a], no[b])
        pos = np.minimum(np.searchsorted(codes, code), len(codes) - 1)
        pair = np.log(q[a] * q[b] * (1 / (1 - q[a]) + 1 / (1 - q[b])))
        out.append(np.where((codes[pos] == code) & (race[a] >= 0), values[pos] - pair, 0.0))
    return np.column_stack([*out, np.sum(out, axis=0)] if len(out) > 1 else out).astype("float32")


def payouts(bet: str) -> tuple[pd.Series, set[str]]:
    size, ordered = TYPES[bet]
    with make_engine(db_path()).connect() as con:
        df = pd.read_sql_query(
            text("SELECT p.race_id, p.combo, p.amount FROM payouts p WHERE p.bet_type = :b AND substr(p.race_id,1,4) >= '2009'"),
            con, params={"b": bet})
    no = df["combo"].str.findall(r"\d+").map(lambda x: [int(v) for v in x])
    ok = no.map(len) == size
    df, no = df[ok], np.array(no[ok].tolist())
    if not ordered:
        no = np.sort(no, axis=1)
    key = no @ (100 ** np.arange(size - 1, -1, -1))
    return pd.Series(df["amount"].to_numpy() / 100, index=pd.MultiIndex.from_arrays([df["race_id"], key])), set(df["race_id"])


def table(r: pd.DataFrame, bet: str, paid: pd.Series, known: set[str], prices: tuple | None = None) -> dict[str, np.ndarray]:
    """1 年分の全部の組。順序の無い券種は、人気の高い順に並べる。"""
    size, ordered = TYPES[bet]
    r = r[r["race_id"].isin(known)].reset_index(drop=True)
    start = np.flatnonzero(r["race_id"].ne(r["race_id"].shift()))
    count = np.diff([*start, len(r)])
    rows = []
    for n in np.unique(count[count >= size]):
        pick = np.array(list((permutations if ordered else combinations)(range(n), size)), "int32")
        rows.append((start[count == n][:, None, None] + pick[None]).reshape(-1, size))
    at = np.concatenate(rows)
    q = r["market_win"].to_numpy("float64")
    if bet == "ワイド":
        t = r["market_top3"].to_numpy("float64")
        prob = t[at[:, 0]] * t[at[:, 1]] * 0.8
    else:
        prob = np.zeros(len(at))
        for order in ([tuple(range(size))] if ordered else permutations(range(size))):
            left, one = np.ones(len(at)), np.ones(len(at))
            for h in order:
                one *= q[at[:, h]] / left
                left = np.maximum(left - q[at[:, h]], 0.02)
            prob += one
    no = r["no"].to_numpy()[at]
    if not ordered:
        no = np.sort(no, axis=1)
    race = r["race_id"].to_numpy()[at[:, 0]]
    lw, lp, lq = (np.log(r[c].to_numpy("float32")) for c in ("ev_win", "ev_place", "market_win"))
    x = np.column_stack([
        *(lw[at[:, h]] for h in range(size)), *(lp[at[:, h]] for h in range(size)), *(lq[at[:, h]] for h in range(size)),
        r["field"].to_numpy("float32")[at[:, 0]], r["fav"].to_numpy("float32")[at[:, 0]],
        lw[at].sum(axis=1), lp[at].sum(axis=1), lw[at].min(axis=1), lp[at].min(axis=1),
    ]).astype("float32")
    if prices is not None:
        x = np.column_stack([x, pair_gap(prices, r, at)])
    # 的中した組は 1 レースに 1〜数点なので、レースごとの番号と組の番号を合わせた整数で突き合わせる
    names = pd.Index(r["race_id"].unique())
    won = paid.groupby(level=[0, 1]).sum()
    at_race = names.get_indexer(won.index.get_level_values(0))
    code = at_race * 1_000_000 + won.index.get_level_values(1).to_numpy("int64")
    code, amount = code[at_race >= 0], won.to_numpy()[at_race >= 0]
    order = np.argsort(code)
    code, amount = code[order], amount[order]
    mine = names.get_indexer(r["race_id"])[at[:, 0]] * 1_000_000 + no.astype("int64") @ (100 ** np.arange(size - 1, -1, -1))
    pos = np.minimum(np.searchsorted(code, mine), len(code) - 1)
    pay = np.where(code[pos] == mine, amount[pos], 0.0)
    return {"x": x, "q": prob, "pay": pay, "race": race, "date": r["date"].to_numpy()[at[:, 0]], "no": no.astype("uint8")}


class Linear:
    """係数の少ない対数線形の式。"""

    def __init__(self, size: int) -> None:
        self.size = size

    def design(self, x: np.ndarray) -> np.ndarray:
        k, lq = self.size, x[:, 2 * self.size : 3 * self.size]
        return np.column_stack([np.ones(len(x)), x[:, :2 * k], lq, lq**2, x[:, 3 * k : 3 * k + 2], x[:, 3 * k + 6 :]]).astype("float64")

    def fit(self, x: np.ndarray, q: np.ndarray, y: np.ndarray, w: np.ndarray) -> Linear:
        z = self.design(x)
        self.mean, self.std = z.mean(axis=0), z.std(axis=0)
        self.mean[0], self.std[0] = 0, 1
        z = (z - self.mean) / self.std
        total = (w * y).sum()

        def loss(b: np.ndarray) -> tuple[float, np.ndarray]:
            mu = np.exp(np.clip(z @ b, -8, 8)) * q
            return ((w * mu).sum() - (w * y * (z @ b)).sum()) / total + 1e-4 * b[1:] @ b[1:], \
                z.T @ (w * (mu - y)) / total + 2e-4 * np.r_[0, b[1:]]

        self.b = minimize(loss, np.zeros(z.shape[1]), jac=True, method="L-BFGS-B").x
        return self

    def predict(self, x: np.ndarray) -> np.ndarray:
        return np.concatenate([(self.design(x[i : i + 500_000]) - self.mean) / self.std @ self.b for i in range(0, len(x), 500_000)])


class Trees:
    def fit(self, x: np.ndarray, q: np.ndarray, y: np.ndarray, w: np.ndarray) -> Trees:
        level = np.log((w * y).sum() / (w * q).sum())
        params = {"objective": "poisson", "learning_rate": 0.05, "num_leaves": 15, "min_data_in_leaf": 2000,
                  "min_sum_hessian_in_leaf": 100, "lambda_l2": 20, "feature_fraction": 0.7, "bagging_fraction": 0.7,
                  "bagging_freq": 1, "num_threads": 6, "verbose": -1, "boost_from_average": False}
        data = lgb.Dataset(x, y, weight=w, init_score=np.log(q) + level, free_raw_data=True)
        self.models = [lgb.train(params | {"seed": s}, data, 120) for s in (0, 1)]
        self.level = level
        return self

    def predict(self, x: np.ndarray) -> np.ndarray:
        return self.level + np.mean([m.predict(x, raw_score=True) for m in self.models], axis=0)


def walk(bet: str, years: range, prices: tuple | None = None, linear: bool = False, limit: float = MAX_WIN_ODDS) -> pd.DataFrame:
    """各年を、それより前の年だけで学習して予測する。期待値が 0.9 以上の組と、当てはまりの集計を返す。"""
    r, (paid, known) = runners(limit), payouts(bet)
    rng = np.random.default_rng(0)
    share = min(1.0, TRAIN_ROWS / 8 / 3400 / (factorial(9) / factorial(9 - TYPES[bet][0])))
    wide = limit > MAX_WIN_ODDS  # 組の数が数倍になるため、学習に使う割合を下げ、1 年を分けて計算する
    share *= 0.35 if wide else 1.0
    past, out, losses = [], [], []
    for year in range(2009, years.stop):
        now = r[r["year"] == year]
        ids = now["race_id"].unique()
        blocks = [now[now["race_id"].isin(b)] for b in np.array_split(ids, 5)] if wide else [now]
        models = []
        if year in years:
            x, q, y = (np.concatenate([p[k] for p in past]) for k in ("x", "q", "y"))
            w = np.concatenate([p["w"] for p in past])
            models = [(name, model.fit(x, q, y, w))
                      for name, model in [("式", Linear(TYPES[bet][0])), ("木", Trees())][: 1 if linear else 2]]
            del x, q, y, w
        for block in blocks:
            t = table(block, bet, paid, known, prices)
            for name, model in models:
                d = model.predict(t["x"])
                target = t["pay"] * t["q"]
                losses.append({"year": year, "model": name, "loss": (np.exp(d) * t["q"] - target * d).sum(),
                               "level": (np.exp(d) * t["q"]).sum(), "n": target.sum()})
                keep = np.exp(d) >= 0.9
                out.append(pd.DataFrame({
                    "model": name, "year": year, "date": t["date"][keep], "race_id": t["race"][keep], "ev": np.exp(d[keep]),
                    "q": t["q"][keep], "pay": t["pay"][keep], **{f"n{i}": t["no"][keep, i] for i in range(TYPES[bet][0])}}))
            hit = t["pay"] > 0
            use = hit | (rng.random(len(hit)) < share)
            past.append({"x": t["x"][use], "q": t["q"][use], "y": (t["pay"] * t["q"])[use],
                         "w": np.where(hit, 1.0, 1 / share)[use]})
    total = pd.DataFrame(losses).groupby(["year", "model"]).sum()
    print(bet, total[["loss", "level"]].div(total["n"], axis=0).unstack().round(4).T.to_string())
    return pd.concat(out, ignore_index=True)


def interval(q: pd.DataFrame, stake: np.ndarray) -> str:
    code = pd.factorize(q["date"])[0]
    a, b = (np.bincount(code, v) for v in (stake, stake * q["pay"].to_numpy()))
    m = np.random.default_rng(0).multinomial(len(a), np.full(len(a), 1 / len(a)), 2000)
    low, high = np.quantile((m @ b) / (m @ a), [.025, .975])
    return f"{b.sum() / a.sum():.3f} [{low:.3f},{high:.3f}]"


BANK, CAP = 100_000, 0.05
TAKE = {"馬連": 0.775, "ワイド": 0.775, "馬単": 0.75, "三連複": 0.75, "三連単": 0.725}


def stakes(ev: pd.Series, q: pd.Series, bet: str) -> np.ndarray:
    """基準額 10 万円に対するケリー基準の賭け金。100 円単位に丸め、1 点は 5% まで。50 円未満の点は買わない。"""
    f = (ev - 1).clip(lower=0) / (TAKE[bet] / q - 1).clip(lower=0.1)
    return np.floor(BANK * np.minimum(f, CAP) / 100 + 0.5).to_numpy() * 100


def practical(bet: str, g: pd.DataFrame) -> str:
    s = stakes(g["ev"], g["q"], bet)
    g, s = g[s > 0], s[s > 0]
    gain = s * g["pay"].to_numpy()
    curve = pd.Series(gain - s).groupby(g["date"].to_numpy()).sum().cumsum()
    rest = (gain.sum() - np.sort(gain)[::-1][:10].sum()) / s.sum()
    return (f"点数{len(g)} 1日{len(g) / g['date'].nunique():.0f}点 平均{s.mean():.0f}円 1日{s.sum() / g['date'].nunique():.0f}円 的中{(gain > 0).mean():.2%} "
            f"回収率 {interval(g, s)} 上位10本なし{rest:.3f} 収支{curve.iloc[-1] / 1e4:+.0f}万 下落{(curve.cummax().clip(lower=0) - curve).max() / 1e4:.0f}万 "
            f"| 同じ組を一律 {interval(g, np.ones(len(g)))}")


def report(bet: str, out: pd.DataFrame) -> None:
    for name, g in out.groupby("model"):
        print(f"{bet} {name} ★10万円 {practical(bet, g)}")
        print("   年ごと", "  ".join(f"{y}:{(w := stakes(h['ev'], h['q'], bet)) @ h['pay'] / w.sum():.2f}" for y, h in g.groupby("year")))
        for low, high in ((0.9, 1.0), (1.0, 1.1), (1.1, 1.3), (1.3, 99), (1.0, 99)):
            q = g[(g["ev"] >= low) & (g["ev"] < high)]
            if len(q) < 30:
                continue
            kelly = ((q["ev"] - 1).clip(lower=0) * q["q"] + 1e-12).to_numpy()
            top = np.sort(q["pay"])[::-1][:10].sum()
            print(f"{bet} {name} 期待値{low}〜{high if high < 99 else ''} 点数{len(q):7d} 的中{(q['pay'] > 0).mean():.2%} 見込み{q['ev'].mean():.3f} "
                  f"一律 {interval(q, np.ones(len(q)))} 上位10本なし{(q['pay'].sum() - top) / len(q):.3f} ケリー {interval(q, kelly)}", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("bet", choices=TYPES)
    ap.add_argument("--final", action="store_true", help="2018 年以降を評価する")
    ap.add_argument("--prices", action="store_true", help="発走 6 分前の馬連のオッズを入力に加える")
    ap.add_argument("--linear", action="store_true", help="係数の少ない式だけを計算する")
    ap.add_argument("--no-limit", action="store_true", help="単勝 60 倍以上の馬を含む組も対象にする")
    args = ap.parse_args()
    prices = pair_prices() if args.prices else None
    out = walk(args.bet, range(SPLIT, 2027) if args.final else range(FIRST, SPLIT), prices, args.linear, np.inf if args.no_limit else MAX_WIN_ODDS)
    OUT.mkdir(parents=True, exist_ok=True)
    out.to_pickle(OUT / f"{args.bet}-{'final' if args.final else 'dev'}{'-prices' if args.prices else ''}{'-nolimit' if args.no_limit else ''}.pkl")
    report(args.bet, out)


if __name__ == "__main__":
    main()
