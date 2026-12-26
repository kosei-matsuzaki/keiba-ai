"""締切前のオッズで買い、確定した払戻で勝つことを、最初から目的にして学習する検証。

今の Edge は「確率を当てる → オッズを掛ける」の順に計算する。この作りでは、締切までに市場も織り込む情報にも
学習の力を使う。ここでは、**確定オッズに対する割安さを、発走約 6 分前までの情報だけで直接学習する**。

    払戻 ~ Poisson(1 / 確定オッズ × exp(d(x)))    x: 6 分前までに分かる情報    期待値 = exp(d(x))

確定オッズは学習のときの重み (offset) にだけ使い、入力には入れない。買うときに確定オッズを予想する必要も無い。
2 段階で学習する。1 段目は確定オッズしか無い年も使えるので、学習できるレースが多い。

1. 馬の力や調教など。オッズの入力は、確定オッズを実際の動き方で 6 分前の値に戻したもの
2. 6 分前までのオッズの推移。1 段目の値から始める

決まりは edge_odds_path.py と同じで、評価する期間 (2025-12-27 以降) は使わない。
同じ点数 (期待値の高い順に馬の 0.5%・1%・2%・5%) で、今のモデルを 6 分前のオッズで使った場合と比べる。
主な指標は、**期待値の見込みが 1.0 以上で、6 分前の単勝オッズが 60 倍未満の馬を全部買った回収率** とする。
判断に使うのは「新2段」の単勝で、1 段目だけの値は参考にとどめる。入力は ``EXTRAS`` の 4 組に固定する。
同じ日の結果 (today) は、当てはまりの改善が誤差の範囲だったため入れない。
2018 年以降の結果は方法を作る間に見ているため、見ていない 2017 年までの合計も別に出す。
以上は 2026-12-26 に、古い年の記録と、評価する期間の結果を見る前に決めた。結果を見て調整しない。

JRA-VAN の予想 (mining) は成績確定後の版を保存しているが、発走前に使える値である。2001 年以降のほぼ全レースで
作成時刻が発走の約 40〜80 分前で、2026-12-19・20 の速報 (0B13・0B17 の直前の版) とも全頭で一致した。

CLI (backend/ で実行。先に edge_odds_path.py の paths と --years が必要):
    python scripts/edge_early_value.py 2009                  # この年から評価期間の前まで (記録がある年だけ)
    python scripts/edge_early_value.py simulate 2018 2025    # 記録が無い年も含めて 1 段目だけを試す
"""

from __future__ import annotations

import sys
from functools import partial

import numpy as np
import pandas as pd
from edge_jravan_features import home, wait_for_memory
from edge_live_odds import moves, shake
from edge_odds_path import EVAL_START, _cached, load

from ai.edge.features import KEYS
from ai.edge.model import _NOT_FEATURES
from ai.edge.stats import interval
from core.logging import configure_logging, get_logger

log = get_logger(__name__)

BETS = ("win", "place")
MARKET = ["win_share", "place_low", "place_high"]
EXTRAS = ("workout", "mining", "career", "bloodline")
TOPS = (0.005, 0.01, 0.02, 0.05)
_PARAMS = {
    "objective": "poisson", "learning_rate": 0.03, "num_leaves": 15, "min_data_in_leaf": 400, "min_sum_hessian_in_leaf": 50,
    "feature_fraction": 0.4, "bagging_fraction": 0.7, "bagging_freq": 1, "lambda_l2": 50, "verbose": -1, "num_threads": 6,
    "boost_from_average": False, "poisson_max_delta_step": 0.1,
}


def exposure(df: pd.DataFrame, fit_on: pd.DataFrame) -> dict[str, np.ndarray]:
    """確定した払戻の見込みの逆数。複勝は幅しか分からないので、的中したときの払戻から見積もる。"""
    paid = fit_on[fit_on["pay_place"] > 0]

    def design(x: pd.DataFrame) -> np.ndarray:
        return np.column_stack([np.ones(len(x)), np.log(x["place_low"]), np.log(x["place_high"])])

    k = np.linalg.lstsq(design(paid), np.log(paid["pay_place"]), rcond=None)[0]
    scale = (paid["pay_place"] / np.exp(design(paid) @ k)).mean()
    return {"win": 1 / df["win_odds"].to_numpy("float64"), "place": 1 / (scale * np.exp(design(df) @ k))}


_SMALL = [*KEYS, "date", "win_odds", *MARKET, "pay_win", "pay_place"]


def inputs(df: pd.DataFrame, features: list[str], market: pd.DataFrame | None = None) -> np.ndarray:
    """``market`` を渡すと、オッズの列だけそちらの値を使う。"""
    m = df if market is None else market
    x = np.empty((len(df), len(features) + len(MARKET)), dtype="float32")
    for i, c in enumerate(features):
        x[:, i] = df[c].to_numpy()
    for i, c in enumerate(MARKET):
        x[:, len(features) + i] = np.log(m[c].clip(lower=1e-6))
    return x


def fit(x: pd.DataFrame | np.ndarray, pay: dict, base: dict, start: dict, rounds: int, seeds: int = 2) -> dict[str, list]:
    """``base`` は払戻の見込みの逆数、``start`` は期待値の対数の初期値。入力の前処理は券種とシードで使い回す。"""
    import lightgbm as lgb

    params = {**_PARAMS, "max_bin": 63}
    ds = lgb.Dataset(x, params=params).construct()
    del x
    out = {}
    for bet in BETS:
        ds.set_label(pay[bet] * base[bet])
        ds.set_init_score(np.log(base[bet]) + start[bet])
        out[bet] = [lgb.train({**params, "seed": s}, ds, rounds) for s in range(seeds)]
    return out


def raw(models: list, x: pd.DataFrame | np.ndarray) -> np.ndarray:
    return np.mean([m.predict(x, raw_score=True) for m in models], axis=0)


def first_fit(table: pd.DataFrame, moved: tuple, features: list[str], start: str, rounds: int) -> dict[str, tuple]:
    """``start`` より前の全部のレースで 1 段目を学習する。オッズの入力は 6 分前の値に戻す。"""
    past = table[table["date"] < start]
    small = past[_SMALL].reset_index(drop=True)
    base = exposure(small, small)
    pay = {b: small[f"pay_{b}"].to_numpy("float64") for b in BETS}
    level = {b: np.log((pay[b] * base[b]).sum() / base[b].sum()) for b in BETS}
    x = inputs(past, features, shake(small, moved, 0))
    del past
    log.info("1 段目: %s より前 (学習 %d 頭)", start, len(small))
    trees = fit(x, pay, base, {b: np.full(len(small), level[b]) for b in BETS}, rounds)
    return {b: (level[b], trees[b]) for b in BETS}


def first_stage(table: pd.DataFrame, now: pd.DataFrame, features: list[str], year: int) -> pd.DataFrame:
    """``year`` の出走馬の期待値 (対数) を、それより前の年だけで学習して求める。"""
    start = f"{year}-01-01"
    table = table[table["date"] >= first_day(year)]
    seen = now[(now["date"] < start) & (now["date"] >= first_day(year))]
    moved = moves(table.loc[table["race_id"].isin(set(seen["race_id"])), _SMALL], seen)
    wait_for_memory(1.5)
    models = first_fit(table, moved, features, start, 200)
    market = now[now["date"].str[:4] == str(year)].reset_index(drop=True)
    x = inputs(market[KEYS].merge(table, on=KEYS, how="left", validate="1:1"), features, market)
    return market[KEYS].assign(**{f"d_{b}": level + raw(trees, x) for b, (level, trees) in models.items()})


def first_day(year: int) -> str:
    """学習に使う最も古い日。edge_odds_path.py の ``edge_year`` と同じ。"""
    return "2015-01-01" if year >= 2018 else "2004-01-01"


def report(name: str, p: pd.DataFrame, bet: str) -> None:
    q = p[p["win_odds_now"] < 60]
    t = q[q[f"ev_{bet}"] >= 1.0]
    line = f"{name:16s} {bet:5s} | 期待値1以上 {len(t)}点 {t[f'pay_{bet}'].mean():.3f} {interval(t, f'pay_{bet}')}"
    for top in TOPS:
        t = q.nlargest(int(len(p) * top), f"ev_{bet}")
        line += f" | {top:.1%} {len(t)}点 見込み{t[f'ev_{bet}'].mean():.2f} 実績{t[f'pay_{bet}'].mean():.3f} {interval(t, f'pay_{bet}')}"
    print(line, flush=True)


def with_extras(table: pd.DataFrame, groups: tuple[str, ...] = EXTRAS) -> tuple[list[str], pd.DataFrame]:
    """``groups`` の特徴量を足す。表が大きいので、結合は最後に 1 回だけにする。"""
    parts = [table]
    for g in groups:
        e = table[KEYS].merge(pd.read_pickle(home() / f"extra-{g}.pkl"), on=KEYS, how="left", validate="1:1")
        parts.append(e.drop(columns=KEYS).astype("float32").set_index(table.index))
    return [c for p in parts[1:] for c in p], pd.concat(parts, axis=1)


def simulate(first: int, last: int, groups: tuple[str, ...] = EXTRAS) -> None:
    """推移の記録が無い年の 1 段目を、確定オッズを実際の動き方で 6 分前の値に戻して試す。

    記録のある年でも同じ方法で計算し、実際の 6 分前のオッズでの値と合うかを確かめる。
    """
    _, now, table = load(EVAL_START, "2004-01-01" if first < 2018 else "2015-01-01", "table-old.pkl" if first < 2018 else "table-base.pkl")
    now = now[_SMALL]
    moved = moves(table.loc[table["race_id"].isin(set(now["race_id"])), _SMALL], now)
    del now
    plain = [c for c in table.columns if c not in _NOT_FEATURES]
    extra, table = with_extras(table, groups)
    features = plain + extra
    parts = []
    for year in range(first, last + 1):
        wait_for_memory(1.0)
        models = first_fit(table, moved, features, f"{year}-01-01", 200)
        target = table[table["date"].str[:4] == str(year)].reset_index(drop=True)
        market = shake(target[_SMALL], moved, 1)
        x = inputs(target, features, market)
        out = target[[*KEYS, "date", "pay_win", "pay_place"]].assign(win_odds_now=market["win_odds"])
        for b, (level, trees) in models.items():
            out[f"ev_{b}"] = np.exp(level + raw(trees, x))
            report(f"{year} (模擬)", out, b)
        parts.append(out)
    p = pd.concat(parts, ignore_index=True)
    for b in BETS:
        report(f"{first}-{last} 合計", p, b)
    p.to_pickle(home() / f"early-value-sim-{first}-{last}-{'_'.join(groups)}.pkl")


def second_stage(train: pd.DataFrame, test: pd.DataFrame, features: list[str]) -> dict[str, np.ndarray]:
    """1 段目の値から始めて、オッズの推移から期待値を学習する。"""
    close = train[["pay_place"]].assign(**{c: train[f"close_{c}"] for c in ("win_odds", "place_low", "place_high")})
    base = exposure(close, close)
    pay = {b: train[f"pay_{b}"].to_numpy("float64") for b in BETS}
    d = {b: train[f"d_{b}"].to_numpy("float64") for b in BETS}
    level = {b: np.log((pay[b] * base[b]).sum() / (base[b] * np.exp(d[b])).sum()) for b in BETS}
    trees = fit(train[features], pay, base, {b: d[b] + level[b] for b in BETS}, 100)
    return {f"ev_{b}": np.exp(test[f"d_{b}"].to_numpy("float64") + level[b] + raw(trees[b], test[features])) for b in BETS}


def main() -> None:
    configure_logging()
    if sys.argv[1:2] == ["simulate"]:
        simulate(int(sys.argv[2]), int(sys.argv[3]), tuple(sys.argv[4].split(",")) if len(sys.argv) > 4 else EXTRAS)
        return
    first = int(sys.argv[1]) if len(sys.argv) > 1 else 2024
    wait_for_memory(2.5)
    path, now, table = load(EVAL_START, "2004-01-01", "table-old.pkl")
    plain = [c for c in table.columns if c not in _NOT_FEATURES]
    extra, table = with_extras(table)
    years = sorted({int(d[:4]) for d in now["date"]})[1:]  # 最初の年は、オッズの動き方を測るためだけに使う
    cols = plain + extra
    d = pd.concat([
        _cached(home() / f"value1-{y}.pkl", path, y, partial(first_stage, table, now, cols, y)) for y in years
    ], ignore_index=True)  # fmt: skip
    close = table[[*KEYS, "win_odds", "place_low", "place_high"]].rename(columns=lambda c: c if c in KEYS else f"close_{c}")
    del table, now
    features = [*path.attrs["features"], "d_win", "d_place"]
    path = path.merge(close, on=KEYS, validate="1:1").merge(d, on=KEYS, validate="1:1")
    years = [y for y in years if y >= first]
    results: dict[str, list] = {}
    for y in years:
        old = pd.read_pickle(home() / f"path-year-{y}-all.pkl")["data"]
        for name in ("今のモデル(全券種)", "今のモデル(単複)", "直接・確率"):
            results.setdefault(name, []).append(old[name])
        train, test = path[path["date"] < f"{y}-01-01"], path[path["date"].str[:4] == str(y)]
        keep = test[[*KEYS, "date", "pay_win", "pay_place"]].assign(win_odds_now=np.exp(test["odds"]))
        results.setdefault("新1段", []).append(keep.assign(**{f"ev_{b}": np.exp(test[f"d_{b}"]) for b in BETS}))
        if not train.empty:
            results.setdefault("新2段", []).append(keep.assign(**second_stage(train, test, features)))
    for y in years:
        print(f"\n== {y}")
        for name, parts in results.items():
            year = [p for p in parts if p["date"].iloc[0][:4] == str(y)]
            for b in BETS if year else ():
                report(name, year[0], b)
    for title, end in (("2017 年まで (方法を作る間に見ていない年)", "2018"), ("合計", "9999")):
        print(f"\n== {title}")
        for b in BETS:
            for name, parts in results.items():
                p = pd.concat(parts, ignore_index=True)
                if len(p := p[p["date"] < end]):
                    report(name, p, b)
    pd.to_pickle({n: pd.concat(p, ignore_index=True) for n, p in results.items()}, home() / "early-value.pkl")


if __name__ == "__main__":
    main()
