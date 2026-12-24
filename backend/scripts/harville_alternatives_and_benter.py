"""勝率 → 着順確率の変換を Harville 以外にすると改善するか / Benter 型の合成は市場を上回るか。

2 つの問いを確率 (NLL) のみで評価する。回収率は B の参考値としてのみ出力する。

**A. 変換。** 連系の確率の精度が市場に劣る原因は、勝率ではなく PL (= Harville) 変換にある
(gbdt_exotic_check: 馬連 +0.023 → 三連単 +0.129)。Harville は「2 着は勝ち馬を除いた
再レース」と仮定し、人気薄の 2・3 着確率を過大評価する。そこで同じ勝率から:

  harville  現行。PL 解析
  discount  Lo–Bacon-Shone の割引 Harville。2 着は p^λ2、3 着は p^λ3 に比例。
            λ は valid の条件付き尤度で選ぶ
  henery    走破時間 = 正規分布 (位置のみ馬ごと)。勝率が一致するよう位置を求め、
            2・3 着も同じ分布から積分で求める (モンテカルロではなく格子上の数値積分)
  stern     走破時間 = ガンマ分布 (形状 r、尺度のみ馬ごと)。r=1 が Harville、r→∞ で
            Henery に近づく。r は valid で選ぶ

を算出し、3 着内率 (馬ごとの二値 log-loss) と的中組合せの NLL を比較する。入力の勝率は
GBDT (odds あり) と市場 (1/オッズ を正規化) の 2 種類。連系は市場の連系オッズ自体
(odds.db) とも比較し、変換の変更で市場との差がどれだけ縮まるかを評価する。

archive の「Harville 補正の冪 λ=0.85 で +0.012」とは別の検証。archive の値は、EV で複勝を
買うときの推定複勝オッズに冪を適用し、**回収率**で評価したもの。ここでは確率の精度を評価する。

**B. Benter の合成。** p ∝ exp(α·log p_fund + β·log q_market)。p_fund は odds を使用しない
GBDT、q は市場。α, β は valid のレースごとの softmax NLL で推定し、test で市場単体と比較する。
GBDT (odds あり) は odds を特徴量として取り込んだ柔軟な合成とみなせるため、これとも比較する。
回収率は**確定オッズ**で判断した値 (判断時点のオッズは保存していない) のため、参考値とする。

Usage:
    uv run --offline python -m scripts.harville_alternatives_and_benter
"""

from __future__ import annotations

import argparse
import itertools
import math

import numpy as np
import pandas as pd
from scipy import optimize, special, stats

from core.logging import configure_logging, get_logger
from core.paths import db_path
from db.session import make_engine, session_scope
from features.builder import FEATURE_COLUMNS, ODDS_FEATURE_COLUMNS, build_training_frame
from scripts.gbdt_exotic_check import _combo_key, _load_odds
from scripts.gbdt_probability_check import _market_probs, _prepare, _race_normalised, _split

log = get_logger(__name__)

_EPS = 1e-12
_GRID = 500
_LGB_PARAMS = {
    "objective": "binary", "metric": "binary_logloss", "learning_rate": 0.03,
    "num_leaves": 63, "min_data_in_leaf": 200, "feature_fraction": 0.8,
    "bagging_fraction": 0.8, "bagging_freq": 1, "verbosity": -1, "seed": 42,
}
# 券種 -> (頭数, 順序を区別するか)。ワイドは的中が 3 組あるため別に扱う
_COMBOS = {"馬連": (2, False), "馬単": (2, True), "三連複": (3, False), "三連単": (3, True)}
_ODDS_TYPES = (*_COMBOS, "ワイド")


# ── 三連単テンソル P[i,j,k] = i→j→k の確率。他の量はすべてここから算出する ────────

def _tensor_discount(p: np.ndarray, l2: float, l3: float) -> np.ndarray:
    """割引 Harville。l2 = l3 = 1 で Harville (PL) と一致する。"""
    n = len(p)
    a2, a3 = p**l2, p**l3
    s2, s3 = a2.sum(), a3.sum()
    t = np.zeros((n, n, n))
    for i in range(n):
        den2 = s2 - a2[i]
        for j in range(n):
            if j == i:
                continue
            den3 = s3 - a3[i] - a3[j]
            if den2 <= 0 or den3 <= 0:
                continue
            t[i, j, :] = p[i] * a2[j] / den2 * a3 / den3
            t[i, j, [i, j]] = 0.0
    return t


class _LocationFamily:
    """走破時間 Y_i = Z + m_i (小さいほど先着) の Z の分布。"""

    def __init__(self, kind: str, r: float = 1.0):
        self.kind, self.r = kind, r

    def span(self) -> tuple[float, float]:
        if self.kind == "normal":
            return -7.0, 7.0
        # log Gamma(r): 左裾は指数 (率 r)、右裾は二重指数
        return math.log(stats.gamma.ppf(1e-9, self.r)), math.log(stats.gamma.ppf(1 - 1e-12, self.r))

    def logpdf(self, z: np.ndarray) -> np.ndarray:
        if self.kind == "normal":
            return stats.norm.logpdf(z)
        return self.r * z - np.exp(z) - special.gammaln(self.r)

    def cdf_logsf(self, z: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        if self.kind == "normal":
            return stats.norm.cdf(z), stats.norm.logsf(z)
        x = np.exp(z)
        return special.gammainc(self.r, x), np.log(np.clip(special.gammaincc(self.r, x), 1e-300, None))


def _fit_locations(p: np.ndarray, fam: _LocationFamily) -> tuple[np.ndarray, np.ndarray]:
    """勝率が p に一致する位置 m を求め、(m, 格子 t) を返す。"""
    lo, hi = fam.span()
    m = -np.log(p)
    m = m - m.mean()
    for _ in range(60):
        t = np.linspace(m.min() + lo, m.max() + hi, _GRID)
        z = t[None, :] - m[:, None]
        logf = fam.logpdf(z)
        _, logs = fam.cdf_logsf(z)
        total = logs.sum(0)
        q = np.trapezoid(np.exp(logf - logs + total), t, axis=1)
        q = np.clip(q / q.sum(), 1e-300, None)
        step = np.log(q) - np.log(p)  # 勝率が高すぎる馬は時間を遅らせる
        m = m + 0.9 * step * (1.0 if fam.kind != "normal" else 0.6)
        if np.abs(step).max() < 1e-4:
            break
    return m, np.linspace(m.min() + lo, m.max() + hi, _GRID)


def _tensor_location(p: np.ndarray, fam: _LocationFamily) -> np.ndarray:
    m, t = _fit_locations(p, fam)
    z = t[None, :] - m[:, None]
    f = np.exp(fam.logpdf(z))
    cdf, logs = fam.cdf_logsf(z)
    total = logs.sum(0)
    dt = t[1] - t[0]
    n = len(p)
    out = np.zeros((n, n, n))
    for i in range(n):
        for j in range(n):
            if i == j:
                continue
            # C(t3) = ∫_{t2<t3} f_j(t2) CDF_i(t2) dt2 (i が先、j が次)
            c = np.concatenate([[0.0], np.cumsum(0.5 * (f[j, 1:] * cdf[i, 1:] + f[j, :-1] * cdf[i, :-1]) * dt)])
            rest = total - logs[i] - logs[j]  # i, j 以外が t3 より後
            # k を 3 着、残りは t3 より後: f_k * Π_{m∉{i,j,k}} S_m * C
            integ = f * np.exp(rest[None, :] - logs) * c[None, :]
            out[i, j, :] = np.trapezoid(integ, t, axis=1)
            out[i, j, [i, j]] = 0.0
    s = out.sum()
    return out / s if s > 0 else out


def _tensor(p: np.ndarray, method: str, params: dict) -> np.ndarray:
    if method == "harville":
        return _tensor_discount(p, 1.0, 1.0)
    if method == "discount":
        return _tensor_discount(p, *params["discount"])
    if method == "henery":
        return _tensor_location(p, _LocationFamily("normal"))
    if method == "stern":
        return _tensor_location(p, _LocationFamily("gamma", params["stern_r"]))
    raise ValueError(method)


# ── テンソルから各量を算出 ────────────────────────────────────────────────────

def _top3_marginal(t: np.ndarray) -> np.ndarray:
    return t.sum((1, 2)) + t.sum((0, 2)) + t.sum((0, 1))


def _pair_in_top3(t: np.ndarray, a: int, b: int) -> float:
    s = 0.0
    for x, y in ((a, b), (b, a)):
        s += t[x, y, :].sum() + t[x, :, y].sum() + t[:, x, y].sum()
    return s


def _combo_prob(t: np.ndarray, idx: tuple[int, ...], ordered: bool) -> float:
    perms = [idx] if ordered else list(itertools.permutations(idx))
    if len(idx) == 3:
        return float(sum(t[a, b, c] for a, b, c in perms))
    return float(sum(t[a, b, :].sum() for a, b in perms))


# ── データ ────────────────────────────────────────────────────────────────────

def _fit_gbdt(lgb, train, valid, cols, rounds):
    booster = lgb.train(
        _LGB_PARAMS,
        lgb.Dataset(_prepare(train, cols), label=(train["finish_position"] == 1).astype(int)),
        num_boost_round=rounds,
        valid_sets=[lgb.Dataset(_prepare(valid, cols), label=(valid["finish_position"] == 1).astype(int))],
        callbacks=[lgb.early_stopping(100, verbose=False)],
    )
    log.info("best_iteration=%d (%d cols)", booster.best_iteration, len(cols))
    return booster


def _predict(booster, frame, cols) -> np.ndarray:
    raw = booster.predict(_prepare(frame, cols), num_iteration=booster.best_iteration)
    return _race_normalised(frame, np.asarray(raw)).to_numpy()


def _races(frame: pd.DataFrame, cols: dict[str, np.ndarray]) -> list[dict]:
    """1〜3 着が 1 頭ずつ揃ったレースのみを返す。馬は馬番順ではなく frame 内の順で並べる。"""
    out = []
    fin = frame["finish_position"].to_numpy()
    post = frame["post_position"].to_numpy()
    for race_id, idx in frame.groupby("race_id", sort=False).indices.items():
        f = fin[idx]
        if len(idx) < 4 or sorted(f[f <= 3].tolist()) != [1.0, 2.0, 3.0]:
            continue
        order = tuple(int(np.where(f == k)[0][0]) for k in (1.0, 2.0, 3.0))
        out.append({
            "race_id": race_id, "order": order, "post": post[idx].astype(int),
            "y3": (f <= 3).astype(float), **{k: v[idx] for k, v in cols.items()},
        })
    return out


# ── A: パラメータを valid で推定 ──────────────────────────────────────────────

def _fit_discount(races: list[dict], src: str) -> tuple[float, float]:
    """2 着 | 1 着、3 着 | 1,2 着 の条件付き尤度を、λ2 と λ3 で個別に最大化する。"""
    grid = np.round(np.arange(0.40, 1.21, 0.02), 2)

    def nll(lam: float, pos: int) -> float:
        tot = 0.0
        for r in races:
            p = r[src] ** lam
            o = r["order"]
            den = p.sum() - sum(p[o[k]] for k in range(pos))
            tot -= math.log(max(p[o[pos]] / den, _EPS))
        return tot

    l2 = float(min(grid, key=lambda lam: nll(lam, 1)))
    l3 = float(min(grid, key=lambda lam: nll(lam, 2)))
    return l2, l3


def _fit_stern(races: list[dict], src: str) -> float:
    def nll(r_shape: float) -> float:
        fam = _LocationFamily("gamma", r_shape)
        return -sum(math.log(max(_tensor_location(r[src], fam)[r["order"]], _EPS)) for r in races)

    scores = {r: nll(r) for r in (2.0, 4.0, 8.0)}
    log.info("stern r の valid 三連単 NLL 合計: %s", {k: round(v, 1) for k, v in scores.items()})
    return min(scores, key=scores.get)


# ── A: 評価 ──────────────────────────────────────────────────────────────────

def _evaluate_conversion(races, books, src, method, params) -> dict[str, list[float]]:
    res: dict[str, list[float]] = {k: [] for k in ("top3", "ワイド", *_COMBOS)}
    for r in races:
        t = _tensor(r[src], method, params)
        q = np.clip(_top3_marginal(t), 1e-9, 1 - 1e-9)
        y = r["y3"]
        res["top3"].append(float(-(y * np.log(q) + (1 - y) * np.log(1 - q)).mean()))
        o = r["order"]
        for bt, (k, ordered) in _COMBOS.items():
            res[bt].append(-math.log(max(_combo_prob(t, o[:k], ordered), _EPS)))
        res["ワイド"].append(float(np.mean([
            -math.log(max(_pair_in_top3(t, a, b), _EPS))
            for a, b in itertools.combinations(o, 2)
        ])))
    return res


def _market_direct(races, books) -> dict[str, list[float]]:
    """市場の連系オッズから直接求めた NLL。ワイドは 1/オッズ を合計 3 に正規化 (的中が 3 組)。"""
    res: dict[str, list[float]] = {k: [] for k in ("ワイド", *_COMBOS)}
    for r in races:
        book = books[r["race_id"]]
        num = [int(r["post"][i]) for i in r["order"]]
        for bt, (k, ordered) in _COMBOS.items():
            c = book[bt]
            p = (1.0 / c[_combo_key(tuple(num[:k]), ordered)]) / sum(1.0 / v for v in c.values())
            res[bt].append(-math.log(max(p, _EPS)))
        w = book["ワイド"]
        tot = sum(1.0 / v for v in w.values())
        res["ワイド"].append(float(np.mean([
            -math.log(max(3.0 * (1.0 / w[_combo_key(pair, False)]) / tot, _EPS))
            for pair in itertools.combinations(num, 2)
        ])))
    return res


def _boot_ci(diff: np.ndarray, iters: int, rng) -> tuple[float, float]:
    n = len(diff)
    means = np.array([diff[rng.integers(0, n, n)].mean() for _ in range(iters)])
    return float(np.percentile(means, 2.5)), float(np.percentile(means, 97.5))


# ── B: Benter ─────────────────────────────────────────────────────────────────

def _race_arrays(frame: pd.DataFrame):
    """レースごとの softmax を reduceat で計算するため、各レースの開始位置を返す。"""
    rid = frame["race_id"].to_numpy()
    starts = np.flatnonzero(np.r_[True, rid[1:] != rid[:-1]])
    return starts


def _combined_logits(lp, lq, a, b):
    return a * lp + b * lq


def _race_softmax(z: np.ndarray, starts: np.ndarray) -> np.ndarray:
    mx = np.maximum.reduceat(z, starts)
    sizes = np.diff(np.r_[starts, len(z)])
    e = np.exp(z - np.repeat(mx, sizes))
    return e / np.repeat(np.add.reduceat(e, starts), sizes)


def _fit_benter(lp, lq, won, starts) -> tuple[float, float]:
    def nll(w):
        p = _race_softmax(_combined_logits(lp, lq, w[0], w[1]), starts)
        return -np.log(np.clip(p[won], _EPS, None)).sum()

    res = optimize.minimize(nll, x0=[0.3, 1.0], method="Nelder-Mead", options={"xatol": 1e-4, "fatol": 1e-3})
    return float(res.x[0]), float(res.x[1])


def _benter(test, p_fund_va, q_va, won_va, starts_va, p_fund_te, p_odds_te, iters, rng) -> None:
    a, b = _fit_benter(np.log(p_fund_va), np.log(q_va), won_va, starts_va)
    q_te = _market_probs(test).to_numpy()
    starts = _race_arrays(test)
    p_comb = _race_softmax(_combined_logits(np.log(p_fund_te), np.log(q_te), a, b), starts)
    won = (test["finish_position"] == 1).to_numpy()

    sizes = np.diff(np.r_[starts, len(test)])
    race_of = np.repeat(np.arange(len(starts)), sizes)
    ok = np.bincount(race_of, weights=won.astype(float)) == 1  # 同着・欠損を除外する
    keep = ok[race_of]

    def per_race_nll(p):
        v = np.zeros(len(starts))
        np.add.at(v, race_of[won], -np.log(np.clip(p[won], _EPS, None)))
        return v[ok]

    nll = {
        "市場 (1/オッズ)": per_race_nll(q_te),
        "GBDT (odds なし) = p_fund": per_race_nll(p_fund_te),
        "GBDT (odds あり)": per_race_nll(p_odds_te),
        "Benter 合成": per_race_nll(p_comb),
    }
    base = nll["市場 (1/オッズ)"]
    print(f"\n── B. Benter 合成  α={a:.3f} (p_fund) / β={b:.3f} (市場)  — valid で推定")
    print(f"test {ok.sum():,} レース ({test['date'].min()}..{test['date'].max()})\n")
    print(f"{'':28s} {'field NLL':>10} {'対市場':>9} {'95% CI':>20}")
    for label, v in nll.items():
        d = v - base
        lo, hi = _boot_ci(d, iters, rng) if label != "市場 (1/オッズ)" else (0.0, 0.0)
        ci = f"[{lo:+.4f}, {hi:+.4f}]" if label != "市場 (1/オッズ)" else ""
        print(f"{label:28s} {v.mean():>10.4f} {d.mean():>+9.4f} {ci:>20}")

    # 回収率 (参考): 確定オッズで判断している
    odds = test["odds_win"].to_numpy()
    df = pd.DataFrame({"race": race_of, "p": p_comb, "q": q_te, "odds": odds, "won": won})[keep]

    def roi_rows(stake: np.ndarray, ret: np.ndarray, label: str) -> None:
        races_st = np.bincount(df["race"], weights=stake, minlength=len(starts))
        races_rt = np.bincount(df["race"], weights=ret, minlength=len(starts))
        idx = np.flatnonzero(races_st > 0)
        st, rt = races_st[idx], races_rt[idx]
        roi = rt.sum() / st.sum()
        boots = []
        for _ in range(iters):
            s = rng.integers(0, len(idx), len(idx))
            boots.append(rt[s].sum() / st[s].sum())
        lo, hi = np.percentile(boots, [2.5, 97.5])
        print(f"  {label:34s} 点数 {int(st.sum()):>6,}  回収率 {roi:.3f}  [{lo:.3f}, {hi:.3f}]")

    top_c = df.groupby("race")["p"].transform("max") == df["p"]
    top_m = df.groupby("race")["q"].transform("max") == df["q"]
    print("\n単勝回収率 (参考。**確定オッズで判断した値**。判断時点のオッズは保存していない)")
    for label, sel in (
        ("合成の 1 位", top_c.to_numpy()),
        ("合成で p×オッズ > 1", (df["p"] * df["odds"] > 1).to_numpy()),
        ("合成で p×オッズ > 1.2", (df["p"] * df["odds"] > 1.2).to_numpy()),
        ("1 番人気 (基準)", top_m.to_numpy()),
    ):
        stake = sel.astype(float)
        roi_rows(stake, stake * df["won"].to_numpy() * df["odds"].to_numpy(), label)


# ── main ─────────────────────────────────────────────────────────────────────

def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--train-end", default="2024-04-30")
    ap.add_argument("--valid-end", default="2024-10-31")
    ap.add_argument("--frame-start", default="2015-01-01")
    ap.add_argument("--rounds", type=int, default=2000)
    ap.add_argument("--fit-races", type=int, default=800, help="λ / r の推定に使用する valid のレース数")
    ap.add_argument("--bootstrap-iters", type=int, default=2000)
    ap.add_argument("--skip-a", action="store_true")
    ap.add_argument("--skip-b", action="store_true")
    args = ap.parse_args()

    configure_logging()
    import lightgbm as lgb

    rng = np.random.default_rng(0)
    engine = make_engine(db_path())
    with session_scope(engine) as session:
        frame = build_training_frame(session)
    engine.dispose()

    frame = frame[frame["date"] >= args.frame_start]
    frame = frame[frame["finish_position"].notna() & frame["odds_win"].notna()]
    frame = frame.sort_values(["date", "race_id"], kind="stable").reset_index(drop=True)
    train, valid, test = _split(frame, args.train_end, args.valid_end)
    valid, test = valid.reset_index(drop=True), test.reset_index(drop=True)

    odds_set = set(ODDS_FEATURE_COLUMNS)
    cols_with = [c for c in FEATURE_COLUMNS if c in frame.columns]
    cols_without = [c for c in cols_with if c not in odds_set]
    b_with = _fit_gbdt(lgb, train, valid, cols_with, args.rounds)
    p_with_te = _predict(b_with, test, cols_with)

    if not args.skip_b:
        b_wo = _fit_gbdt(lgb, train, valid, cols_without, args.rounds)
        won_va = (valid["finish_position"] == 1).to_numpy()
        _benter(
            test,
            _predict(b_wo, valid, cols_without), _market_probs(valid).to_numpy(), won_va,
            _race_arrays(valid),
            _predict(b_wo, test, cols_without), p_with_te, args.bootstrap_iters, rng,
        )

    if args.skip_a:
        return 0

    p_with_va = _predict(b_with, valid, cols_with)
    va = valid[valid["post_position"].notna()]
    te = test[test["post_position"].notna()]
    races_va = _races(va, {"gbdt": p_with_va[va.index], "market": _market_probs(va).to_numpy()})
    races_te = _races(te, {"gbdt": p_with_te[te.index], "market": _market_probs(te).to_numpy()})

    books = _load_odds([r["race_id"] for r in races_te])
    for race_id, wide in _load_wide([r["race_id"] for r in races_te]).items():
        if race_id in books:
            books[race_id]["ワイド"] = wide

    def complete(r) -> bool:
        book = books.get(r["race_id"])
        if not book or any(bt not in book for bt in _ODDS_TYPES):
            return False
        num = [int(r["post"][i]) for i in r["order"]]
        keys = [(bt, _combo_key(tuple(num[:k]), o)) for bt, (k, o) in _COMBOS.items()]
        keys += [("ワイド", _combo_key(pair, False)) for pair in itertools.combinations(num, 2)]
        return all(key in book[bt] for bt, key in keys)

    races_te = [r for r in races_te if complete(r)]
    fit_set = races_va[: args.fit_races]
    print(f"\n── A. 変換  test {len(races_te):,} レース (全 5 券種の実オッズが揃うもの)  "
          f"/ パラメータは valid {len(fit_set)} レースで推定")

    market_direct = _market_direct(races_te, books)
    for src in ("gbdt", "market"):
        params = {"discount": _fit_discount(races_va, src), "stern_r": _fit_stern(fit_set, src)}
        print(f"\n入力 = {'GBDT (odds あり)' if src == 'gbdt' else '市場 (1/オッズ)'} の勝率   "
              f"discount λ2={params['discount'][0]:.2f} λ3={params['discount'][1]:.2f} / "
              f"stern r={params['stern_r']:.0f}")
        results = {m: _evaluate_conversion(races_te, books, src, m, params)
                   for m in ("harville", "discount", "henery", "stern")}
        keys = ("top3", "ワイド", *_COMBOS)
        print(f"{'':10s}" + "".join(f"{k:>11s}" for k in keys))
        for m, res in results.items():
            print(f"{m:10s}" + "".join(f"{np.mean(res[k]):>11.4f}" for k in keys))
        print(f"{'市場の連系':8s}{'':>11s}" + "".join(f"{np.mean(market_direct[k]):>11.4f}" for k in keys[1:]))
        base = results["harville"]
        print("対 harville の差 [95% CI] (負 = 改善):")
        for m in ("discount", "henery", "stern"):
            cells = []
            for k in keys:
                d = np.array(results[m][k]) - np.array(base[k])
                lo, hi = _boot_ci(d, args.bootstrap_iters, rng)
                cells.append(f"{k} {d.mean():+.4f} [{lo:+.4f},{hi:+.4f}]")
            print(f"  {m:9s} " + " / ".join(cells))
        print("harville と市場の連系との差 (正 = 市場が上):  " + " / ".join(
            f"{k} {np.mean(base[k]) - np.mean(market_direct[k]):+.4f}" for k in keys[1:]))
    print(
        "\ntop3 = 馬ごとの 3 着内二値 log-loss。連系 = 的中組合せの -log p。"
        "\nワイド = 的中 3 組の -log P(2 頭とも 3 着内) の平均 (確率分布ではないため、市場は 1/オッズ を合計 3 に正規化)。"
    )
    return 0


def _load_wide(race_ids: list[str]) -> dict[str, dict[str, float]]:
    """ワイドのみ別に読み込む (_load_odds の対象は 4 券種に限定しているため)。"""
    import gzip
    import json
    import sqlite3

    from core.paths import odds_db_path

    con = sqlite3.connect(f"file:{odds_db_path()}?mode=ro", uri=True)
    out: dict[str, dict[str, float]] = {}
    for i in range(0, len(race_ids), 500):
        chunk = race_ids[i : i + 500]
        q = ",".join("?" * len(chunk))
        for race_id, blob in con.execute(
            f"SELECT race_id, data FROM race_odds WHERE bet_type='ワイド' AND race_id IN ({q})", chunk
        ):
            d = json.loads(gzip.decompress(blob))
            # ワイドのオッズは [下限, 上限] の幅を持つため、幾何平均を代表値とする
            out[race_id] = {
                k: math.sqrt(float(v[0]) * float(v[1])) if float(v[1]) > 0 else float(v[0])
                for k, v in d.items() if v and float(v[0]) > 0
            }
    con.close()
    return out


if __name__ == "__main__":
    raise SystemExit(main())
