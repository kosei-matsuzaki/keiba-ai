"""購入条件を固定の 1.00 から変動させる方法と、賭け金の配分を比較する。

運用モデルの前進検証の予測 (発走の約 6 分前のオッズ) を使う。変動する条件は、それより前の年の
払戻だけから学習するので、期待値の下限を人が選ばない。結果は docs/archive/2026-edge-validation.md にある。

Usage:
    python scripts/edge_border_staking.py
"""

from __future__ import annotations

import lightgbm as lgb
import numpy as np
import pandas as pd

from ai.edge.prerace import PRED_FILE
from ai.edge.train import MAX_WIN_ODDS, current_dir

FIRST = 2012  # 学習に 3 年分を使う
SPLIT = 2018
RNG = np.random.default_rng(0)
INPUTS = ["log_ev", "log_other", "log_odds", "pop", "field", "ev_rank", "ev_top", "gap_top", "n_over", "fav"]


def boot(day: pd.Series, *columns: np.ndarray, n: int = 2000) -> np.ndarray:
    """開催日ごとに合計し、日を単位に再抽出した合計。(n, 列)"""
    code = pd.factorize(day)[0]
    total = np.column_stack([np.bincount(code, c, code.max() + 1) for c in columns])
    out = np.empty((n, len(columns)))
    for i in range(n):
        out[i] = RNG.multinomial(len(total), np.full(len(total), 1 / len(total))) @ total
    return out


def load(bet: str) -> pd.DataFrame:
    p = pd.read_pickle(current_dir() / PRED_FILE)["pred"]
    other = "place" if bet == "win" else "win"
    g = p.groupby("race_id")
    ev = p[f"ev_{bet}"].astype(float)
    p = p.assign(
        ev=ev, pay=p[f"pay_{bet}"].astype(float), p=p["p_win" if bet == "win" else "p_top3"].astype(float),
        log_ev=np.log(ev), log_other=np.log(p[f"ev_{other}"]), log_odds=np.log(p["win_odds"]),
        pop=g["win_odds"].rank(method="first"), field=g["no"].transform("size"),
        ev_rank=ev.groupby(p["race_id"]).rank(ascending=False, method="first"),
        ev_top=ev.groupby(p["race_id"]).transform("max"),
        n_over=(ev >= 1).groupby(p["race_id"]).transform("sum"), fav=g["market_win"].transform("max"),
    )
    p["gap_top"] = p["ev_top"] - p["ev"]
    return p[(p["win_odds"] < MAX_WIN_ODDS) & p["pay"].notna()].reset_index(drop=True)


def learned(p: pd.DataFrame) -> np.ndarray:
    """期待値・オッズ・人気・同じレースのほかの馬との差から、実際の払戻の平均を学習し直した期待値。"""
    out = np.full(len(p), np.nan)
    price = (p["ev"] / p["p"]).to_numpy()  # 的中したときの倍率の見込み
    for year in range(FIRST, p["year"].max() + 1):
        past, now = (p["year"] < year).to_numpy(), (p["year"] == year).to_numpy()
        raw = []
        for seed in (0, 1):
            data = lgb.Dataset(
                p.loc[past, INPUTS], p["pay"].to_numpy()[past] / price[past], init_score=np.log(p["p"].to_numpy()[past])
            )
            model = lgb.train(
                {"objective": "poisson", "learning_rate": 0.03, "num_leaves": 15, "min_data_in_leaf": 3000,
                 "lambda_l2": 50, "bagging_fraction": 0.7, "bagging_freq": 1, "seed": seed, "num_threads": 6,
                 "verbose": -1, "boost_from_average": False}, data, 120)
            raw.append(model.predict(p.loc[now, INPUTS], raw_score=True))
        out[now] = p["ev"].to_numpy()[now] * np.exp(np.mean(raw, axis=0))
    return out


def by_band(p: pd.DataFrame) -> np.ndarray:
    """単勝オッズの帯ごとに、それより前の年の「実際の回収率 ÷ 期待値」を掛けた期待値。"""
    band = np.digitize(p["win_odds"], [3, 5, 10, 20, 40])
    near = p["ev"].between(0.9, 1.2)
    out = np.full(len(p), np.nan)
    for year in range(FIRST, p["year"].max() + 1):
        past = near & (p["year"] < year)
        ratio = p[past].groupby(band[past])["pay"].sum() / p[past].groupby(band[past])["ev"].sum()
        now = (p["year"] == year).to_numpy()
        out[now] = p["ev"].to_numpy()[now] * ratio.reindex(range(6)).fillna(1).to_numpy()[band[now]]
    return out


def show(name: str, p: pd.DataFrame, stake: np.ndarray, base: np.ndarray) -> None:
    for label, mask in (("2012-17", p["year"] < SPLIT), ("2018-26", p["year"] >= SPLIT)):
        q, s, b = p[mask], stake[mask], base[mask]
        pay = q["pay"].to_numpy()
        t = boot(q["date"], s, s * pay, b, b * pay)
        roi, diff = t[:, 1] / t[:, 0], t[:, 1] / t[:, 0] - t[:, 3] / t[:, 2]
        # 同じ平均の賭け金 (1 点 100 円) にそろえた収支と、最大の下落
        unit = s / s[s > 0].mean() * 100
        curve = pd.Series(unit * (pay - 1)).groupby(q["date"].to_numpy()).sum().cumsum()
        down = (curve.cummax().clip(lower=0) - curve).max()
        print(f"{name:26s}{label} 点数{(s > 0).sum():6d} 的中{(pay[s > 0] > 0).mean():6.1%} "
              f"回収率{(s * pay).sum() / s.sum():.3f} [{np.quantile(roi, .025):.3f},{np.quantile(roi, .975):.3f}] "
              f"差{(s * pay).sum() / s.sum() - (b * pay).sum() / b.sum():+.3f} [{np.quantile(diff, .025):+.3f},{np.quantile(diff, .975):+.3f}] "
              f"収支{curve.iloc[-1] / 1e4:+7.1f}万 下落{down / 1e4:5.1f}万", flush=True)


def kelly(p: pd.DataFrame, reach: bool) -> np.ndarray:
    """1 着は 1 頭だけなので、期待値 1.0 以上の馬があるレースでは 1.0 未満の馬も資金の成長に役立つ場合がある。

    ``reach=False`` なら 1.0 以上の馬だけを対象にする。返すのは資金に対する割合。
    """
    prob, mult = p["p"].to_numpy(), (p["ev"] / p["p"]).to_numpy()
    out = np.zeros(len(p))
    for rows in p.groupby("race_id").indices.values():
        order = rows[np.argsort(-prob[rows] * mult[rows])]
        used_p = used_q = 0.0
        rate, chosen = 1.0, []
        for i in order:
            edge = prob[i] * mult[i]
            if edge <= (rate if reach else max(rate, 1.0)):
                break
            if used_q + 1 / mult[i] >= 1:
                break
            used_p, used_q = used_p + prob[i], used_q + 1 / mult[i]
            rate = (1 - used_p) / (1 - used_q)
            chosen.append(i)
        for i in chosen:
            out[i] = max(prob[i] - rate / mult[i], 0)
    return out


def main() -> None:
    for bet in ("win", "place"):
        p = load(bet)
        print(f"\n===== {bet}")
        now = p[p["year"] >= FIRST]
        print("期待値の帯 × 人気の回収率 (2012 年以降)")
        table = now.assign(
            band=pd.cut(now["ev"], [.85, .9, .94, .98, 1.0, 1.05, 1.1, 1.2, 9], right=False),
            人気=pd.cut(now["pop"], [0, 3, 6, 9, 18]),
        ).groupby(["band", "人気"], observed=True)["pay"].agg(["size", "mean"]).unstack()
        print(table.round(3).to_string())
        near = now[now["ev"].between(.94, 1.0, inclusive="left") & (now["ev_top"] < 1.0)]
        n = near.groupby("race_id")["no"].transform("size")
        for k in (1, 2, 3):
            q = near[(n == k) if k < 3 else (n >= 3)]
            hit = q.groupby("race_id")["pay"].max().gt(0).mean()
            t = boot(q["date"], np.ones(len(q)), q["pay"].to_numpy())
            print(f"1.0 以上がなく、0.94〜1.0 が {k} 頭{'以上' if k == 3 else ''}のレースで全部買う: {len(q)}点 レース的中{hit:.1%} 回収率{q['pay'].mean():.3f} "
                  f"[{np.quantile(t[:, 1] / t[:, 0], .025):.3f},{np.quantile(t[:, 1] / t[:, 0], .975):.3f}]")
        p["ev_band"], p["ev_learned"] = by_band(p), learned(p)
        p = p[p["year"] >= FIRST].reset_index(drop=True)
        base = (p["ev"] >= 1).to_numpy().astype(float)
        print("--- ボーダー (一律の賭け金)")
        show("固定 1.00 (今)", p, base, base)
        show("オッズ帯で変動", p, (p["ev_band"] >= 1).to_numpy().astype(float), base)
        show("レースの状況で変動 (学習)", p, (p["ev_learned"] >= 1).to_numpy().astype(float), base)
        print("--- 賭け金 (買う馬は固定 1.00)")
        for name, w in (("的中率に比例", p["p"]), ("払戻をそろえる", p["p"] / p["ev"]), ("期待値の超過分", p["ev"] - 1 + 1e-9),
                        ("ケリー (1 頭ずつ)", (p["ev"] - 1 + 1e-9) / (p["ev"] / p["p"] - 1).clip(lower=.05))):
            show(name, p, base * w.to_numpy(), base)
        if bet == "win":
            show("ケリー (1.0 以上のみ)", p, kelly(p, False), base)
            show("ケリー (1.0 未満も併せ買い)", p, kelly(p, True), base)
            both, only = kelly(p, True), base > 0
            added = (both > 0) & ~only
            print(f"併せ買いで加わった 1.0 未満: {added.sum()}点 期待値の平均{p['ev'][added].mean():.3f} 回収率{p['pay'][added].mean():.3f}")


if __name__ == "__main__":
    main()
