"""発走 6 分前までのオッズの推移から、確定オッズの予想と、市場とのズレの学習ができるかを検証する。

購入の判断に使えるのは発走の約 6 分前の値までだが、売上の多くはその後に入る。そこで 2 段階で補う。

1. **確定オッズの予想**: 6 分前までの推移を入力、1 分前と確定の支持率を正解として、6 分前からの動きを学習する
2. **補正**: Edge の予測を初期値に、推移から結果とのずれを学習する

確定オッズの予想を挟むほうが良いかは分からないため、次の 4 通りを同じレースで比べる。

- ``直接`` は 6 分前のオッズと推移だけを使う。``予想経由`` は、予想した確定オッズも使う
- ``確率`` は着順を正解にして確率を補正する。``払戻`` は確率を変えず、払戻を正解にして期待値を補正する

入力は、単勝・複勝・馬連の支持率の推移、票数の増え方、直近に売れた分の行き先、Edge と市場の見立ての差。

決まり (結果を見てから変えない):

- 評価する期間は 2025-12-27 以降。学習にはそれより前の時系列オッズだけを使う
- 学習に使う Edge の予測は、対象の年より前のデータだけで学習したモデルのもの (結果を学習した予測を使わない)
- どの方法を採るか、学習の設定 (``_TREES``) をどうするかは、``--dev`` (その前の 1 年で評価) の結果だけで決める。
  評価する期間では全部の方法を 1 回だけ計算し、``--dev`` で選んだ方法の値を結果とする
- 主な指標は、予想では確定との誤差、確率では 1 着と 3 着内の対数損失、期待値では払戻とのずれ (ポアソンの逸脱度)。
  回収率は、方法によって点数が変わらないよう、期待値の高い順に同じ点数を選んだ値も見る
- 購入条件 (``RULES``) は変えない
- 対数損失が下がっても、締切までに市場も織り込む情報なら回収率は上がらない。確定オッズに予測を足したときに
  さらに下がる分 (``beyond``) を、回収率につながる改善として並べる
- 今のモデル (確定オッズだけで学習) を同じレース・同じ時点で使った値も並べ、運用中のモデルからの改善を示す
- 古い年の時系列オッズがそろったら、方法は ``--years`` (評価する期間より前の全部の年) の合計で決める。
  選ぶのは、「今のモデル(単複)」より 1 着・3 着内の対数損失の 95% 区間がどちらも 0 を下回り、半分を超える年で
  改善した方法のうち、1 着の対数損失が最も小さいもの。``直接`` と ``予想経由`` の差の区間が 0 をまたぐなら、
  単純な ``直接`` を選ぶ。``払戻`` は、期待値のずれが ``確率`` より小さいときだけ使う
- 回収率が 1.0 を上回ると言うのは、全部の年の合計で 95% 区間の下限が 1.0 を上回ったときだけ

CLI (backend/ で実行。先に edge_jravan_features.py の table base と、jobs.fetch_jravan_odds の --all と --quinella が必要):
    python scripts/edge_odds_path.py paths     # 時系列オッズから推移の表を作る (増えたレースだけ)
    python scripts/edge_odds_path.py           # 検証
    python scripts/edge_odds_path.py --dev     # 動作確認と設定の調整。評価期間のデータは使わない
    python scripts/edge_odds_path.py --years 2009   # 2009 年から評価期間の前まで、年ごとに繰り返す (途中から再開できる)
"""

from __future__ import annotations

import argparse
import gzip
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timedelta
from functools import partial
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd
from edge_jravan_features import home, wait_for_memory
from edge_live_odds import _fit, _inputs, calibrate, moves, shake, show
from scipy.special import expit, logit
from sqlalchemy import select

from ai.edge.features import KEYS
from ai.edge.market import horse_signals
from ai.edge.model import EdgeModel, softmax_by
from ai.edge.stats import interval
from ai.edge.timing import at_snapshot
from ai.edge.train import MAX_WIN_ODDS, RULES
from core.logging import configure_logging, get_logger
from db.jravan_db import (
    OddsSeries,
    announced_at,
    jravan_db_path,
    make_jravan_engine,
    parse_win_place,
)
from db.jravan_records import parse_odds
from db.odds_db import odds_session_scope
from scraper.jvlink import QUINELLA

log = get_logger(__name__)

WIN_PLACE = "0B41"
EVAL_START = "2025-12-27"
DEV_START = "2024-12-27"  # --dev の評価は、ここから EVAL_START の前日まで
NOW = 5  # 判断する時点。発走 5 分前までに発表された値で、実際は約 6 分前のもの
EVE = 0  # 前日の最後の発表
BEFORE = (NOW, 10, 15, 20, 30, 60, 120, 180, EVE)
_STALE = 15  # 判断する時点の値が、これより古いレースは使わない (分)
_CHUNK = 150
_TREES = {
    "learning_rate": 0.03, "num_leaves": 15, "min_data_in_leaf": 200, "feature_fraction": 0.5,
    "bagging_fraction": 0.7, "bagging_freq": 1, "lambda_l2": 20, "verbose": -1, "num_threads": 6,
}
_RACES_PER_BET = 10  # 同じ点数で比べるときは、10 レースに 1 点を選ぶ
_MOVE_ROUNDS, _GAP_ROUNDS, _SEEDS = 400, 100, 3
PREDICTED = ("market_win", "market_top3", "p_win", "p_top3", "win_odds", "place_payout", "ev_win", "ev_place")


# ── 推移の表 ──────────────────────────────────────────────────────────────────


def _votes(record: bytes, start: int) -> float:
    raw = record[start : start + 11]
    return float(raw) if raw.isdigit() and int(raw) else float("nan")


def _timed(row: tuple) -> tuple[datetime, dict[int, bytes]]:
    """発走 ``BEFORE`` 分前と 1 分前に、最新だったレコード。``EVE`` は前日の最後のもの。"""
    _, post_time, n, blob = row
    post, raw = datetime.fromisoformat(post_time), gzip.decompress(blob)
    size = len(raw) // n if n else 1
    timed = [(at, r) for i in range(n) if (at := announced_at(r := raw[i * size : (i + 1) * size], post)) is not None]
    out = {}
    for m in (1, *BEFORE):
        limit = post.replace(hour=0, minute=0) if m == EVE else post - timedelta(minutes=m)
        usable = [x for x in timed if x[0] <= limit]
        if usable:
            at, record = max(usable, key=lambda x: x[0])
            if m in (1, NOW) and post - timedelta(minutes=m) - at > timedelta(minutes=_STALE if m == NOW else 2):
                continue
            out[m] = record
    return post, out


def _win_place(rows: list[tuple]) -> pd.DataFrame:
    parts = []
    for row in rows:
        post, records = _timed(row)
        if NOW not in records:
            continue
        cols: dict[str, pd.Series] = {}
        for m, r in records.items():
            parsed = parse_win_place(r, post)
            if parsed is None or not parsed.odds:
                continue
            odds = pd.DataFrame.from_dict(parsed.odds, orient="index", columns=["win", "low", "high"])
            for c in odds:
                cols[f"{c}_{m}"] = odds[c]
            cols[f"votes_{m}"] = pd.Series(_votes(r, 927), index=odds.index)
            cols[f"place_votes_{m}"] = pd.Series(_votes(r, 938), index=odds.index)
        if f"win_{NOW}" in cols:
            t = pd.DataFrame(cols)
            t["hour"] = post.hour + post.minute / 60
            parts.append(t.rename_axis("no").reset_index().assign(race_id=row[0]))
    return pd.concat(parts, ignore_index=True) if parts else pd.DataFrame()


def _quinella(rows: list[tuple]) -> pd.DataFrame:
    parts = []
    for row in rows:
        cols = {}
        for m, r in _timed(row)[1].items():
            odds = parse_odds(r)
            if m == 1 or not odds:
                continue
            runners = {str(int(n)): [1.0, 0.0, 0] for combo in odds["馬連"] for n in combo.split("-")}
            cols[f"quinella_{m}"] = horse_signals({"単勝": runners, **odds}).set_index("no")["quinella_any"] / 2
        if cols:
            parts.append(pd.DataFrame(cols).rename_axis("no").reset_index().assign(race_id=row[0]))
    return pd.concat(parts, ignore_index=True) if parts else pd.DataFrame()


def build_paths(workers: int = 3) -> None:
    """増えたレースだけを変換して足す。取得中の書き込みを待たせないよう、少しずつ読んですぐ閉じる。"""
    store = make_jravan_engine(jravan_db_path())
    for spec, convert, name in ((WIN_PLACE, _win_place, "win"), (QUINELLA, _quinella, "quinella")):
        path = home() / f"path-{name}.pkl"
        old = pd.read_pickle(path) if path.exists() else pd.DataFrame({"race_id": []})
        with odds_session_scope(store) as s:
            ids = s.scalars(select(OddsSeries.race_id).where(OddsSeries.dataspec == spec)).all()
        todo = sorted(set(ids) - set(old["race_id"]))
        parts, jobs = [old], []

        def read(part: list[str], spec: str = spec) -> list[tuple]:
            o = OddsSeries
            with odds_session_scope(store) as s:
                stmt = select(o.race_id, o.post_time, o.n_records, o.data)
                return [tuple(r) for r in s.execute(stmt.where(o.dataspec == spec, o.race_id.in_(part)))]

        with ProcessPoolExecutor(workers) as ex:
            for i in range(0, len(todo), _CHUNK):
                jobs.append(ex.submit(convert, read(todo[i : i + _CHUNK])))
                if len(jobs) > 2 * workers:  # 読んだデータをためすぎない
                    parts.append(jobs.pop(0).result())
            parts += [j.result() for j in jobs]
        table = pd.concat([p for p in parts if len(p)], ignore_index=True)
        table.to_pickle(path)
        log.info("%s: %d レース (追加 %d)", name, table["race_id"].nunique(), len(todo))


def _share(odds: pd.Series, race: pd.Series) -> pd.Series:
    return (1 / odds) / (1 / odds).groupby(race).transform("sum")


def path_features(t: pd.DataFrame) -> pd.DataFrame:
    """判断する時点までの推移。``t`` は全出走馬を持つ。1 分前の値は使わない。"""
    race = t["race_id"]
    t = t.reindex(columns=[*t.columns, *(c for m in BEFORE for c in (f"win_{m}", f"quinella_{m}", f"votes_{m}") if c not in t)])
    win = {m: np.log(_share(t[f"win_{m}"], race)) for m in BEFORE}
    votes = {m: t[f"votes_{m}"] for m in BEFORE}
    now = win[NOW]
    x = {"share": now, "odds": np.log(t[f"win_{NOW}"]), "hour": t["hour"]}
    x["runners"] = race.map(race.value_counts())
    x["rank"] = now.groupby(race).rank(ascending=False)
    x["top_share"] = now.groupby(race).transform("max")
    x["votes"], x["place_votes"] = np.log(votes[NOW]), np.log(t[f"place_votes_{NOW}"])
    for m in BEFORE[1:]:
        x[f"move_{m}"] = now - win[m]
        x[f"sold_{m}"] = np.log(votes[NOW] / votes[m])
        # この間に売れた分の行き先。もとの支持率より高ければ、直近の買いが集まっている
        inflow = np.exp(now) * votes[NOW] - np.exp(win[m]) * votes[m]
        total = (votes[NOW] - votes[m]).where(lambda v: v > 0)
        x[f"inflow_{m}"] = ((inflow / total).clip(lower=0) - np.exp(now)) / np.exp(now)
    for m in (NOW, 10, 30, 60):
        gap = np.log(t[f"quinella_{m}"].clip(lower=1e-5)) - win[m]
        x[f"quinella_gap_{m}"] = gap - gap.groupby(race).transform("mean")
    x["quinella_move"] = x[f"quinella_gap_{NOW}"] - x["quinella_gap_30"]
    for c in ("low", "high"):
        at = {m: np.log(t[f"{c}_{m}"]) for m in (NOW, 10, 30, 60) if f"{c}_{m}" in t}
        x[f"place_{c}"] = at[NOW]
        gap = -at[NOW] - now
        x[f"place_{c}_gap"] = gap - gap.groupby(race).transform("mean")
        for m in (10, 30, 60):
            if m in at:
                x[f"place_{c}_move_{m}"] = at[NOW] - at[m]
    return pd.DataFrame(x).replace([np.inf, -np.inf], np.nan).astype("float32")


# ── 学習 ──────────────────────────────────────────────────────────────────────


def _train(x: pd.DataFrame, y: np.ndarray, rounds: int, objective: object, init: np.ndarray | None = None) -> list:
    import lightgbm as lgb

    models = []
    for seed in range(_SEEDS):
        params = {**_TREES, "seed": seed, "objective": objective}
        if init is not None:
            params["boost_from_average"] = False
        models.append(lgb.train(params, lgb.Dataset(x, y, init_score=init), rounds))
    return models


def _raw(models: list, x: pd.DataFrame) -> np.ndarray:
    return np.mean([m.predict(x, raw_score=True) for m in models], axis=0)


def forecast(train: pd.DataFrame, test: pd.DataFrame, features: list[str], goal: str) -> pd.DataFrame:
    """``goal`` (``last``: 1 分前、``final``: 確定) までの、支持率と複勝オッズの動きを予想する。"""
    out = {}
    for c in ("share", "low", "high"):
        known = train[train[f"{goal}_{c}"].notna()]
        y = (known[f"{goal}_{c}"] - known[f"now_{c}"]).to_numpy()
        out[c] = test[f"now_{c}"] + _raw(_train(known[features], y, _MOVE_ROUNDS, "regression"), test[features])
    out["share"] = np.log(softmax_by(out["share"].to_numpy(), pd.factorize(test["race_id"])[0]))
    return pd.DataFrame(out, index=test.index)


def crossed(train: pd.DataFrame, features: list[str], goal: str, folds: int = 5) -> pd.DataFrame:
    """学習側の行への予想。同じ開催日の値を学習に使わないよう、日付で分けて作る。"""
    fold = pd.factorize(train["date"], sort=True)[0] % folds
    return pd.concat([forecast(train[fold != k], train[fold == k], features, goal) for k in range(folds)]).loc[train.index]


def with_forecast(p: pd.DataFrame, f: pd.DataFrame, model: EdgeModel) -> pd.DataFrame:
    """予測 ``p`` のオッズを、予想した確定オッズに替える。"""
    out = p.copy()
    out["win_odds"] = p["win_odds"] * np.exp(p["now_share"] - f["share"])
    c = model.payout_coef
    out["place_payout"] = model.payout_scale * np.exp(c[0] + c[1] * f["low"] + c[2] * f["high"])
    return out


def correct(
    train: pd.DataFrame, test: pd.DataFrame, features: list[str], rounds: int
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """市場・Edge の見立て・予想した動きを初期値に、推移から結果とのずれを学習する。

    ``rounds`` が 0 なら初期値だけを使う。学習側の値も日付で分けて返す。
    """

    def linear(p: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
        win, top3 = _inputs(p)
        return np.column_stack([win, p["expected_move"]]), np.column_stack([top3, p["expected_place"]])

    def fit(a: pd.DataFrame, b: pd.DataFrame) -> pd.DataFrame:
        (x, z), (u, w) = linear(a), linear(b)
        group, y = pd.factorize(a["race_id"])[0], a["top3"].to_numpy("float64")
        target = (a["win"] / a.groupby("race_id")["win"].transform("sum")).to_numpy()
        k = _fit(lambda c: -(target * np.log(softmax_by(x @ c, group) + 1e-12)).sum() / (group.max() + 1), [1.0, 1.0, 0.0])
        q = _fit(lambda c: (np.logaddexp(0, z @ c) - y * (z @ c)).mean(), [0.0, 1.0, 1.0, 0.0])
        win, top3 = u @ k, w @ q

        def objective(pred: np.ndarray, _ds: object) -> tuple[np.ndarray, np.ndarray]:
            p = softmax_by(pred, group)
            return p - target, np.maximum(p * (1 - p), 1e-5)

        if rounds:
            win = win + _raw(_train(a[features], target, rounds, objective, x @ k), b[features])
            top3 = top3 + _raw(_train(a[features], y, rounds, "binary", z @ q), b[features])
        out = b.copy()
        out["p_win"] = softmax_by(win, pd.factorize(b["race_id"])[0])
        out["p_top3"] = expit(top3)
        return out

    fold = pd.factorize(train["date"], sort=True)[0] % 5
    held = pd.concat([fit(train[fold != k], train[fold == k]) for k in range(5)]).loc[train.index]
    return held, fit(train, test)


def reprice(train: pd.DataFrame, test: pd.DataFrame, features: list[str]) -> pd.DataFrame:
    """確率は変えず、期待値だけを払戻を正解にして補正する。購入の対象になるオッズの馬だけで学習する。"""
    out = test.copy()
    known = train[train["win_odds"] < MAX_WIN_ODDS]
    for bet in RULES:
        init = np.log(known[f"ev_{bet}"].clip(lower=1e-3)).to_numpy()
        trees = _train(known[features], known[f"pay_{bet}"].to_numpy("float64"), _GAP_ROUNDS, "poisson", init)
        out[f"ev_{bet}"] = test[f"ev_{bet}"] * np.exp(_raw(trees, test[features]))
    return out


def value(name: str, p: pd.DataFrame, base: pd.DataFrame) -> None:
    """期待値の当てはまりと、同じ点数を選んだ場合の回収率。"""
    line = f"{name:10s}"
    n = p["race_id"].nunique() // _RACES_PER_BET
    for bet in RULES:
        q, ref = (x[x["win_odds_now"] < MAX_WIN_ODDS] for x in (p, base))
        pay = q[f"pay_{bet}"]
        ev, ev0 = (x[f"ev_{bet}"].clip(lower=1e-3) for x in (q, ref))
        d = (2 * ((ev - pay * np.log(ev)) - (ev0 - pay * np.log(ev0)))).groupby(q["date"]).sum().to_numpy()
        idx = np.random.default_rng(0).integers(0, len(d), (4000, len(d)))
        low, high = np.percentile(d[idx].sum(1) / len(q) * 1e5, [2.5, 97.5])
        top = q.nlargest(n, f"ev_{bet}")
        line += (
            f" | {bet} 期待値のずれの差 {d.sum() / len(q) * 1e5:+.0f}e-5 [{low:+.0f}, {high:+.0f}]"
            f"、上位 {n} 点 {top[f'pay_{bet}'].mean():.3f} {interval(top, f'pay_{bet}')}"
        )
    print(line, flush=True)


def edge_predictions(final: pd.DataFrame, table: pd.DataFrame, start: str) -> tuple[pd.DataFrame, EdgeModel]:
    """判断する時点のオッズでの Edge の予測。年ごとに、それより前のデータだけで学習する。

    確定オッズは、``start`` より前の実際の動き方で発走前の値に戻して学習する。
    """
    known = final["date"] < start
    before = table[table["race_id"].isin(final.loc[known, "race_id"])]
    moved = moves(before, final[known])
    parts = []
    last = pd.Timestamp(start) - pd.Timedelta(days=1)
    cuts = sorted({f"{y}-01-01" for y in final["date"].str[:4].unique()} | {start})
    cuts = [c for c in cuts if c <= str(last)[:10] or c == start]
    for i, cut in enumerate(cuts):
        end = cuts[i + 1] if i + 1 < len(cuts) else "9999"
        target = final[(final["date"] >= cut) & (final["date"] < end)]
        if target.empty:
            continue
        target = at_now(table, target)
        wait_for_memory(2.0)
        model = EdgeModel.fit(shake(table[table["date"] < cut].reset_index(drop=True), moved, 0), "win_place", threads=6)
        parts.append(model.predict(target))
        log.info("Edge: %s より前で学習し、%d レースを予測", cut, target["race_id"].nunique())
    return pd.concat(parts, ignore_index=True), model


def as_is(table: pd.DataFrame, confirmed: pd.DataFrame, test: pd.DataFrame, start: str, variant: str) -> pd.DataFrame:
    """確定オッズだけで学習する今のモデルを、判断する時点のオッズで使った場合の予測。

    ``full`` が使う連系のオッズは過去の推移が無いため、単勝と同じ比率で動いたとみなす (``ai.edge.timing`` と同じ)。
    """
    snap = test[KEYS].assign(**{f"snap_{c}": np.exp(test[k]) for c, k in (("win", "odds"), ("low", "now_low"), ("high", "now_high"))})
    wait_for_memory(2.0)
    model = EdgeModel.fit(table[table["date"] < start].reset_index(drop=True), variant, threads=6)
    pred = model.predict(at_snapshot(confirmed, snap))
    cols = [c for c in PREDICTED if c in pred]
    out = test.drop(columns=cols, errors="ignore").merge(pred[[*KEYS, *cols]], on=KEYS, how="left", validate="1:1").set_index(test.index)
    if out["p_win"].isna().any():
        raise ValueError("予測の無い馬がいます")
    return out


_AT_NOW = ["win_odds", "win_share", "place_low", "place_high"]


def at_now(table: pd.DataFrame, now: pd.DataFrame) -> pd.DataFrame:
    """``now`` の馬の特徴量を ``table`` から取り、オッズだけを判断する時点の値にする。"""
    out = now[KEYS].merge(table, on=KEYS, how="left", validate="1:1")
    for c in _AT_NOW:
        out[c] = now[c].to_numpy()
    return out


def load(end: str, since: str, name: str = "table-base.pkl") -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """推移の表 (特徴量と正解つき)、判断する時点のオッズ、確定オッズの表。

    特徴量はオッズの時点で変わらない。メモリを使わないよう、判断する時点の表には入れず ``at_now`` で足す。
    """
    paths = pd.read_pickle(home() / "path-win.pkl")
    quinella = pd.read_pickle(home() / "path-quinella.pkl")
    paths = paths.merge(quinella, on=KEYS, how="left")
    table = pd.read_pickle(home() / name)
    table = table[(table["date"] >= since) & (table["date"] < end)].reset_index(drop=True)
    small = [*KEYS, "date", "win", "top3", "pay_win", "pay_place", *_AT_NOW]
    final = table.loc[table["race_id"].isin(set(paths["race_id"])), small]
    cols = [f"win_{NOW}", f"low_{NOW}", f"high_{NOW}"]
    m = final.merge(paths, on=KEYS, how="left")
    whole = m[cols].notna().all(axis=1).groupby(m["race_id"]).transform("all")
    m = m[whole].sort_values(["date", *KEYS]).reset_index(drop=True)
    race = m["race_id"]
    x = path_features(m[paths.columns])
    features = list(x.columns)
    goals = {
        "now_share": np.log(_share(m[cols[0]], race)), "now_low": np.log(m[cols[1]]), "now_high": np.log(m[cols[2]]),
        "final_share": np.log(m["win_share"]), "final_low": np.log(m["place_low"]), "final_high": np.log(m["place_high"]),
    }
    if "win_1" in m:
        goals |= {"last_share": np.log(_share(m["win_1"], race)), "last_low": np.log(m["low_1"]), "last_high": np.log(m["high_1"])}
    path = pd.concat([m[[*KEYS, "date", "win", "top3", "pay_win", "pay_place"]], x, pd.DataFrame(goals)], axis=1)
    path.attrs["features"] = features
    now = m[final.columns].copy()
    now["win_odds"], now["win_share"] = m[cols[0]], np.exp(path["now_share"]).astype("float32")
    now["place_low"], now["place_high"] = m[cols[1]].astype("float32"), m[cols[2]].astype("float32")
    return path, now, table


def error(name: str, test: pd.DataFrame, f: pd.DataFrame, goal: str) -> None:
    line = f"{name:14s}"
    for c, label in (("share", "単勝"), ("low", "複勝の下限")):
        d = (f[c] - test[f"{goal}_{c}"]).abs()
        big = test["odds"] < np.log(20)
        line += f" | {label} 誤差の中央値 {np.expm1(d.median()):.1%} (20倍未満 {np.expm1(d[big].median()):.1%})、標準偏差 {np.sqrt((d**2).mean()):.3f}"
    print(line, flush=True)


def compare(
    train: pd.DataFrame, test: pd.DataFrame, features: list[str], model: EdgeModel | SimpleNamespace,
    today: dict[str, pd.DataFrame], labels: dict[str, str],
) -> dict[str, pd.DataFrame]:  # fmt: skip
    """``train`` で学習し、``test`` での予測を方法ごとに返す。"""
    print(f"\n確定オッズの予想 (学習 {train['race_id'].nunique()} レース、評価 {test['race_id'].nunique()} レース)")
    current = test[["now_share", "now_low", "now_high"]].set_axis(["share", "low", "high"], axis=1)
    goals = {}
    for goal, label in labels.items():
        if f"{goal}_share" not in train or train[f"{goal}_share"].notna().sum() < 1000:
            continue
        print(f"正解: {label}")
        goals[goal] = forecast(train, test, features, goal)
        error("6分前のまま", test, current, goal)
        # 6 分前の人気だけから見込んだ、平均の動き。これとの差が推移を使った効果
        error("平均の動き", test, forecast(train, test, ["share", "odds", "runners", "rank", "top_share"], goal), goal)
        error("推移から予想", test, goals[goal], goal)
    held = crossed(train, features, "final")

    base = calibrate(train, test)
    ahead_train, ahead = with_forecast(train, held, model), with_forecast(test, goals["final"], model)
    extra = [*features, "expected_move", "expected_place"]
    for part, f in ((ahead_train, held), (ahead, goals["final"])):
        part["expected_move"] = (f["share"] - part["now_share"]).astype("float32")
        part["expected_place"] = (part["now_low"] - f["low"]).astype("float32")

    def without(p: pd.DataFrame) -> pd.DataFrame:
        return p.assign(expected_move=0.0, expected_place=0.0)

    base_train, plain_train = calibrate(train, train), calibrate(ahead_train, ahead_train)
    plain = calibrate(ahead_train, ahead)
    arms = {
        "予想の反映のみ": calibrate(*correct(ahead_train, ahead, extra, 0)),
        "直接・確率": calibrate(*correct(without(train), without(test), features, _GAP_ROUNDS)),
        "直接・払戻": reprice(base_train, base, features),
        "予想経由・確率": calibrate(*correct(ahead_train, ahead, extra, _GAP_ROUNDS)),
        "予想経由・払戻": reprice(plain_train, plain, extra),
    }
    return {**today, "補正なし": test, "補正のみ": base, **arms}


def report(arms: dict[str, pd.DataFrame], sure: pd.DataFrame, against: str = "補正のみ") -> None:
    print(f"\n購入候補の成績。差は「{against}」との比較 (マイナスが改善)")
    for name, p in arms.items():
        show(name, p, arms[against])
    show("(参考)確定オッズ", sure, arms[against])
    print("\n期待値の比較 (マイナスが改善)")
    for name, p in arms.items():
        value(name, p, arms[against])


def beyond(arms: dict[str, pd.DataFrame], path: pd.DataFrame) -> None:
    """1 着の予測に、確定オッズにも含まれない情報がどれだけあるか。

    「確定の単勝だけ」の予測に、6 分前の単勝と AI の予測の差を足す。係数はほかの年で求める。
    """
    race = path["race_id"].to_numpy()
    y = (path["win"] / path.groupby("race_id")["win"].transform("sum")).to_numpy("float64")
    final, now = (path[c].to_numpy("float64") for c in ("final_share", "now_share"))
    odd = path["date"].str[:4].astype(int).to_numpy() % 2 == 1

    def losses(x: np.ndarray) -> np.ndarray:
        out = []
        for part in (odd, ~odd):
            g, h = pd.factorize(race[~part])[0], pd.factorize(race[part])[0]
            start = [1.0] + [0.0] * (x.shape[1] - 1)
            k = _fit(lambda c, g=g, part=part: -(y[~part] * np.log(softmax_by(x[~part] @ c, g) + 1e-12)).sum() / (g.max() + 1), start)
            out.append(np.bincount(h, -y[part] * np.log(softmax_by(x[part] @ k, h) + 1e-12)))
        return np.concatenate(out)

    ref = losses(final[:, None])
    print(f"\n確定オッズにも含まれない情報 (マイナスが大きいほど多い)。確定の単勝だけ: {ref.mean():.5f}")
    for name, p in arms.items():
        gap = np.log(p.loc[path.index, "p_win"].to_numpy("float64") + 1e-12) - now
        d = losses(np.column_stack([final, gap])) - ref
        low, high = np.percentile(d[np.random.default_rng(0).integers(0, len(d), (1000, len(d)))].mean(1) * 1e5, [2.5, 97.5])
        print(f"{name:10s} | {d.mean() * 1e5:+.0f}e-5 [{low:+.0f}, {high:+.0f}]", flush=True)


def with_edge(path: pd.DataFrame, pred: pd.DataFrame) -> tuple[pd.DataFrame, list[str]]:
    """推移の表に Edge の予測を付ける。"""
    features = path.attrs["features"]
    path = path.merge(pred[[*KEYS, *PREDICTED]], on=KEYS)
    # Edge と市場の見立ての差。確定に向けて市場が Edge の見立てへ近づくなら、動きの予想に使える
    path["edge_gap"] = np.log(path["p_win"] / path["market_win"]).astype("float32")
    path["edge_gap_top3"] = (logit(path["p_top3"]) - logit(path["market_top3"])).astype("float32")
    path["win_odds_now"] = path["win_odds"]  # 購入対象のオッズは、どの方法でも判断する時点の値で決める
    return path, [*features, "edge_gap", "edge_gap_top3"]


def at_close(model: EdgeModel, confirmed: pd.DataFrame) -> pd.DataFrame:
    return model.predict(confirmed).assign(**{c: confirmed[c] for c in ("date", "win", "top3", "pay_win", "pay_place")})


_SAVED = [*KEYS, "date", "p_win", "p_top3", "ev_win", "ev_place", "win", "top3", "pay_win", "pay_place", "win_odds", "win_odds_now"]


def _cached(file: Path, path: pd.DataFrame, year: int, make: Callable[[], dict]) -> dict:
    """``make`` の結果を保存する。``year`` 年までの推移のデータが増えていれば、作り直す。"""
    used = path[path["date"].str[:4].astype(int) <= year]
    size = (used["race_id"].nunique(), int(used[f"quinella_gap_{NOW}"].notna().sum()))
    if file.exists() and (old := pd.read_pickle(file))["size"] == size:
        return old["data"]
    data = make()
    pd.to_pickle({"size": size, "data": data}, file)
    return data


def edge_year(path: pd.DataFrame, now: pd.DataFrame, table: pd.DataFrame, year: int) -> dict:
    """``year`` を、それより前のデータだけで学習したモデルで予測する。"""
    start = f"{year}-01-01"
    # 学習に使う年代は、比較で良かったほうに合わせる。2018 年以降は 2015 年から、それより前は 2004 年から
    table = table[table["date"] >= ("2015-01-01" if year >= 2018 else "2004-01-01")]
    ids = set(now["race_id"])
    known = now[(now["date"] < start) & (now["date"] >= table["date"].min())]
    moved = moves(table[table["race_id"].isin(set(known["race_id"]))], known)
    wait_for_memory(2.0)
    model = EdgeModel.fit(shake(table[table["date"] < start].reset_index(drop=True), moved, 0), "win_place", threads=6)
    target = at_now(table, now[now["date"].str[:4] == str(year)])
    confirmed = table[(table["date"].str[:4] == str(year)) & table["race_id"].isin(ids)].reset_index(drop=True)
    test = path[path["date"].str[:4] == str(year)]
    out = {
        "pred": model.predict(target)[[*KEYS, *PREDICTED]],
        "payout": (model.payout_coef, model.payout_scale),
        "sure": at_close(model, confirmed)[[c for c in _SAVED if c != "win_odds_now"]],
        **{v: as_is(table, confirmed, test, start, v)[[*KEYS, *PREDICTED]] for v in ("full", "win_place")},
    }
    log.info("Edge: %d 年の %d レースを予測", year, target["race_id"].nunique())
    return out


def run_years(first: int, window: int | None) -> None:
    """``first`` 年から評価期間の前まで、毎年それより前のデータだけで学習して比べる。"""
    wait_for_memory(2.5)
    path, now, table = load(EVAL_START, "2004-01-01", "table-old.pkl")
    years = sorted(int(y) for y in path["date"].str[:4].unique())
    years = [y for y in years if y > years[0]]  # 最初の年は、オッズの動き方を測るためだけに使う
    edge = {}
    for y in years:
        edge[y] = _cached(home() / f"path-edge-{y}.pkl", path, y, partial(edge_year, path, now, table, y))
    del now, table
    attrs = path.attrs["features"]
    path, features = with_edge(path, pd.concat([e["pred"] for e in edge.values()], ignore_index=True))
    log.info("学習・評価に使う特徴量 %d (うち推移 %d)", len(features), len(attrs))
    done, sure = {}, []
    for y in [y for y in years if y >= first]:

        def evaluate(y: int = y) -> dict:
            train = path[path["date"] < f"{y}-01-01"]
            if window:
                train = train[train["date"] >= f"{y - window}-01-01"]
            test = path[path["date"].str[:4] == str(y)]
            today = {
                name: test.drop(columns=list(PREDICTED)).merge(edge[y][v], on=KEYS, validate="1:1").set_index(test.index)
                for name, v in (("今のモデル(全券種)", "full"), ("今のモデル(単複)", "win_place"))
            }
            coef, scale = edge[y]["payout"]
            arms = compare(train, test, features, SimpleNamespace(payout_coef=coef, payout_scale=scale), today, {"final": "確定"})
            return {name: p[_SAVED] for name, p in arms.items()}

        for name, p in _cached(home() / f"path-year-{y}-{window or 'all'}.pkl", path, y, evaluate).items():
            done.setdefault(name, []).append(p)
        sure.append(edge[y]["sure"])
        print(f"\n== {y} 年", flush=True)
        for name, parts in done.items():
            show(name, parts[-1], done["今のモデル(単複)"][-1])
    print(f"\n==== {first} 年からの合計 (学習: {f'直近 {window} 年' if window else '過去の全部の年'})")
    arms = {name: pd.concat(parts) for name, parts in done.items()}
    report(arms, pd.concat(sure, ignore_index=True), "今のモデル(単複)")
    if len(done["補正のみ"]) > 1:
        beyond(arms, path.loc[arms["補正のみ"].index])
    print("\n「直接・確率」との比較")
    show("予想経由・確率", arms["予想経由・確率"], arms["直接・確率"])


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("step", nargs="?", choices=("paths", "run"), default="run")
    parser.add_argument("--dev", action="store_true")
    parser.add_argument("--dev-start", default=DEV_START)
    parser.add_argument("--since", default="2015-01-01", help="Edge の学習に使う最も古い日 (動作確認用)")
    parser.add_argument("--years", type=int, help="この年から評価期間の前まで、年ごとに繰り返す")
    parser.add_argument("--window", type=int, help="--years で、推移の学習に使う年数。省略すると過去の全部の年")
    args = parser.parse_args()
    configure_logging()
    if args.step == "paths":
        build_paths()
        return
    if args.years:
        run_years(args.years, args.window)
        return
    start, end = (args.dev_start, EVAL_START) if args.dev else (EVAL_START, "9999")
    wait_for_memory(2.5)
    path, now, table = load(end, args.since)
    log.info("推移のあるレース %d (うち評価 %d)、馬連あり %.0f%%", path["race_id"].nunique(),
             path.loc[path["date"] >= start, "race_id"].nunique(), 100 * path[f"quinella_gap_{NOW}"].notna().mean())
    pred, model = edge_predictions(now, table, start)
    confirmed = table[table["race_id"].isin(path["race_id"]) & (table["date"] >= start)].reset_index(drop=True)
    del now
    path, features = with_edge(path, pred)
    train, test = path[path["date"] < start], path[path["date"] >= start]
    today = {
        "今のモデル(全券種)": as_is(table, confirmed, test, start, "full"),
        "今のモデル(単複)": as_is(table, confirmed, test, start, "win_place"),
    }
    del table

    arms = compare(train, test, features, model, today, {"last": "1 分前", "final": "確定"})
    report(arms, at_close(model, confirmed))
    pd.concat([p[_SAVED].assign(arm=name) for name, p in arms.items()]).to_pickle(
        home() / ("path-dev.pkl" if args.dev else "path-result.pkl")
    )


if __name__ == "__main__":
    main()
