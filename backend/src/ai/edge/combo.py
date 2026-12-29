"""連系 (馬連・ワイド・馬単・三連複・三連単) の購入候補。

組の割安さを、発走の約 6 分前に分かる情報から直接学習する。

    払戻 × q ~ Poisson(exp(d(x)) × q)    期待値 = exp(d(x))

q は単勝 (ワイドは複勝) の支持率から求めた、組が的中する確率。d は、組に含まれる馬の単勝・複勝の期待値と支持率、頭数、馬連の
オッズを入力とする対数線形の式である。1 頭ごとの期待値には、その年より前だけで学習した予測を使う。

馬連以外の組のオッズは、発走前の過去の値が提供されていない。検証できない値に頼らないよう入力には使わず、
的中した場合の倍率は「控除後の割合 ÷ q」とみなす。

Usage:
    python -m ai.edge.combo    # 運用中のモデルに、連系の係数と過去の購入候補を加える
"""

from __future__ import annotations

import json
import sys
from collections.abc import Iterable
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime
from itertools import combinations, permutations
from math import perm
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.optimize import minimize
from sqlalchemy import Engine, select, text

from ai.edge.path import QUINELLA, at_decision
from ai.edge.staking import BANK, MAX_BANK, periods, result, stakes
from core.logging import configure_logging, get_logger
from core.paths import db_dir, db_path
from db.jravan_db import OddsSeries, make_jravan_engine
from db.jravan_records import parse_odds
from db.odds_db import odds_session_scope
from db.session import make_engine

log = get_logger(__name__)


@dataclass(frozen=True)
class Kind:
    name: str
    size: int
    ordered: bool
    take: float  # 控除後に払戻へ回る割合
    top3: bool = False  # 組の馬がすべて 3 着以内に入れば的中


KINDS = {
    "quinella": Kind("馬連", 2, False, 0.775),
    "wide": Kind("ワイド", 2, False, 0.775, top3=True),
    "exacta": Kind("馬単", 2, True, 0.75),
    "trio": Kind("三連複", 3, False, 0.75),
    "trifecta": Kind("三連単", 3, True, 0.725),
}
FILE = "combo.pkl"
FIRST_TEST_YEAR = 2012  # 方法は 2017 年までの当てはまりで決め、2018 年以降で 1 回だけ評価した

# 2 頭がそろって 3 着以内に入る確率の、別々に求めた確率の積に対する比。枠は 3 つで、互いに奪い合うため 1 より低い
_TOGETHER = 0.8
_PLACE_FIELD = 8  # これより少ない頭数では、複勝は 2 着まで
_FIRST_YEAR = 2009  # 1 頭ごとの前進検証の予測がある最初の年
_SAMPLE = 45  # 学習に使う、1 レースあたりの外れた組の数の目安
_BLOCKS = 5  # 1 年分を分けて計算する数
_RACE = 1_000_000  # 組の番号 (馬番を 2 桁ずつ並べた整数) に、レースの番号を足すための桁


# ── 馬連のオッズ ──────────────────────────────────────────────────────────────


@dataclass
class PairShares:
    """レースごとの、馬連のオッズが示す組の支持率 (対数)。"""

    races: pd.Index
    code: np.ndarray
    share: np.ndarray

    @classmethod
    def of(cls, table: pd.DataFrame) -> PairShares:
        """``table`` は ``race_id``・``key`` (小さい馬番 × 100 + 大きい馬番)・``odds`` の表。"""
        race, names = pd.factorize(table["race_id"])
        share = 1 / table["odds"].to_numpy("float64")
        share = np.log(share / np.bincount(race, share, len(names))[race]) if len(table) else share
        code = race.astype("int64") * 10_000 + table["key"].to_numpy("int64")
        order = np.argsort(code)
        return cls(pd.Index(names), code[order], share[order].astype("float32"))

    def gap(self, r: pd.DataFrame, at: np.ndarray) -> np.ndarray:
        """組に含まれる 2 頭ずつの、馬連の支持率と、単勝の支持率から求めた値の差。オッズが無ければ 0。"""
        race = self.races.get_indexer(r["race_id"]).astype("int64")
        no, q = r["no"].to_numpy("int64"), r["market_win"].to_numpy("float64")
        out = []
        for i, j in combinations(range(at.shape[1]), 2):
            a, b = at[:, i], at[:, j]
            if not len(self.code):
                out.append(np.zeros(len(at)))
                continue
            code = race[a] * 10_000 + np.minimum(no[a], no[b]) * 100 + np.maximum(no[a], no[b])
            pos = np.minimum(np.searchsorted(self.code, code), len(self.code) - 1)
            win = np.log(q[a] * q[b] * (1 / (1 - q[a]) + 1 / (1 - q[b])))
            out.append(np.where((self.code[pos] == code) & (race[a] >= 0), self.share[pos] - win, 0.0))
        return np.column_stack([*out, np.sum(out, axis=0)] if len(out) > 1 else out).astype("float32")


def pair_rows(race_id: str, odds: dict[str, list]) -> list[tuple[str, int, float]]:
    """1 レースの馬連のオッズ ``{"1-2": [倍率, ...]}`` を、``PairShares.of`` の行に直す。"""
    rows = []
    for combo, v in odds.items():
        a, b = sorted(map(int, combo.split("-")))
        if v[0]:
            rows.append((race_id, a * 100 + b, float(v[0])))
    return rows


def pair_table(rows: Iterable[tuple[str, int, float]]) -> pd.DataFrame:
    return pd.DataFrame(rows, columns=["race_id", "key", "odds"]).astype({"key": "int16", "odds": "float32"})


def _read_pairs(ids: list[str]) -> pd.DataFrame:
    rows = []
    with odds_session_scope(make_jravan_engine()) as s:
        for i in range(0, len(ids), 50):
            stmt = select(OddsSeries).where(OddsSeries.dataspec == QUINELLA, OddsSeries.race_id.in_(ids[i : i + 50]))
            for series in s.scalars(stmt):
                record = at_decision(series)
                if record:
                    rows += pair_rows(series.race_id, parse_odds(record).get("馬連", {}))
            s.expunge_all()
    out = pair_table(rows)
    return out.assign(race_id=out["race_id"].astype("category"))


def past_pairs(store: Engine, workers: int = 4) -> pd.DataFrame:
    """過去の全レースの、発走の約 6 分前の馬連のオッズ。増えたレースだけを変換して足す。"""
    path = db_dir() / "cache" / "pairs.pkl"
    seen, table = pd.read_pickle(path) if path.exists() else (set(), None)
    stmt = select(OddsSeries.race_id).where(OddsSeries.dataspec == QUINELLA, OddsSeries.race_id >= str(_FIRST_YEAR))
    with odds_session_scope(store) as s:
        todo = sorted(set(s.scalars(stmt)) - seen)
    if not todo and table is not None:
        return table
    chunks = [todo[i : i + 500] for i in range(0, len(todo), 500)]
    if len(chunks) > 1:
        with ProcessPoolExecutor(workers) as ex:
            parts = list(ex.map(_read_pairs, chunks))
    else:
        parts = [_read_pairs(c) for c in chunks]
    parts = [p for p in (table, *parts) if p is not None and len(p)]
    if not parts:
        return pair_table([])
    race = pd.api.types.union_categoricals([p["race_id"] for p in parts])
    table = pd.concat([p.drop(columns="race_id") for p in parts], ignore_index=True).assign(race_id=race)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    pd.to_pickle((seen | set(todo), table), tmp)
    tmp.replace(path)
    log.info("馬連のオッズ: %d レースを追加", len(todo))
    return table


# ── 組の表 ────────────────────────────────────────────────────────────────────


def horses(pred: pd.DataFrame) -> pd.DataFrame:
    """1 頭ごとの予測を、レースごとに人気の高い順に並べる。``pred`` はレースの全出走馬を含む。"""
    race = pred.groupby("race_id")
    out = pred.assign(field=race["no"].transform("size"), fav=race["market_win"].transform("max"))
    keep = [c for c in ("date", "year") if c in out]
    out = out.sort_values(["race_id", "win_odds", "no"])
    return out[["race_id", "no", *keep, "field", "fav", "market_win", "market_top3", "ev_win", "ev_place"]].reset_index(drop=True)


def _win_probability(q: np.ndarray, at: np.ndarray, ordered: bool) -> np.ndarray:
    """単勝の支持率 ``q`` から求めた、組が的中する確率 (Harville の式)。"""
    size, out = at.shape[1], np.zeros(len(at))
    for order in [tuple(range(size))] if ordered else permutations(range(size)):
        left, one = np.ones(len(at)), np.ones(len(at))
        for h in order:
            one *= q[at[:, h]] / left
            left = np.maximum(left - q[at[:, h]], 0.02)
        out += one
    return out


def _top3_probability(r: pd.DataFrame, at: np.ndarray) -> np.ndarray:
    """2 頭がそろって 3 着以内に入る確率。

    複勝の支持率から求める。複勝が 2 着までのレースでは、単勝の支持率から求めた三連複の確率を、残りの 1 頭について合計する。
    """
    top3, q, field = (r[c].to_numpy("float64") for c in ("market_top3", "market_win", "field"))
    out = _TOGETHER * top3[at].prod(axis=1)
    small = np.flatnonzero(field[at[:, 0]] < _PLACE_FIELD)
    if len(small):
        race = pd.factorize(r["race_id"])[0]
        first = np.searchsorted(race, race[at[small, 0]])
        out[small] = 0
        for i in range(_PLACE_FIELD - 1):
            third = first + i
            ok = (i < field[at[small, 0]]) & (third[:, None] != at[small]).all(axis=1)
            out[small[ok]] += _win_probability(q, np.column_stack([at[small[ok]], third[ok]]), ordered=False)
    return out


def combos(r: pd.DataFrame, kind: Kind, pairs: PairShares) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """``horses`` の表から作る全部の組の (説明変数, 的中確率 q, 馬番, 組の先頭の馬の行番号)。"""
    size = kind.size
    start = np.flatnonzero(r["race_id"].ne(r["race_id"].shift()))
    count = np.diff([*start, len(r)])
    rows = [np.zeros((0, size), "int64")]
    for n in np.unique(count[count > size]):
        pick = np.array(list((permutations if kind.ordered else combinations)(range(n), size)), "int32")
        rows.append((start[count == n][:, None, None] + pick[None]).reshape(-1, size))
    at = np.concatenate(rows)
    q = _top3_probability(r, at) if kind.top3 else _win_probability(r["market_win"].to_numpy("float64"), at, kind.ordered)
    no = r["no"].to_numpy("int64")[at]
    if not kind.ordered:
        no = np.sort(no, axis=1)
    win, place, market = (np.log(r[c].to_numpy("float32"))[at] for c in ("ev_win", "ev_place", "market_win"))
    x = np.column_stack([
        win, place, market, market**2, r["field"].to_numpy("float32")[at[:, 0]], r["fav"].to_numpy("float32")[at[:, 0]],
        pairs.gap(r, at),
    ]).astype("float64")  # fmt: skip
    return x, q, no, at[:, 0]


def _key(no: np.ndarray) -> np.ndarray:
    return no.astype("int64") @ (100 ** np.arange(no.shape[1] - 1, -1, -1))


# ── 学習 ──────────────────────────────────────────────────────────────────────


@dataclass
class ComboModel:
    level: float
    coef: np.ndarray
    mean: np.ndarray
    std: np.ndarray

    @classmethod
    def fit(cls, x: np.ndarray, q: np.ndarray, y: np.ndarray, w: np.ndarray) -> ComboModel:
        """``y`` は払戻 × q。``w`` は、間引いた組の重み。"""
        mean, std = x.mean(axis=0), x.std(axis=0)
        std = np.where(std > 0, std, 1.0)
        z = np.column_stack([np.ones(len(x)), (x - mean) / std])
        total = (w * y).sum()

        def loss(b: np.ndarray) -> tuple[float, np.ndarray]:
            d = z @ b
            mu = np.exp(np.clip(d, -8, 8)) * q
            penalty = np.r_[0, b[1:]]
            return ((w * mu).sum() - (w * y * d).sum()) / total + 1e-4 * penalty @ penalty, \
                z.T @ (w * (mu - y)) / total + 2e-4 * penalty

        b = minimize(loss, np.zeros(z.shape[1]), jac=True, method="L-BFGS-B").x
        return cls(float(b[0]), b[1:], mean, std)

    def expected(self, x: np.ndarray) -> np.ndarray:
        return np.exp(self.level + (x - self.mean) / self.std @ self.coef)


def _chosen(kind: Kind, model: ComboModel, table: tuple, bank: int) -> tuple[np.ndarray, pd.DataFrame]:
    """基準額が ``bank`` 円のときに購入する組の (番号, 馬番・期待値・倍率の見込み・購入額)。

    購入額は、採用中の基準額での値。``bank`` がそれより高ければ、0 円の組も含む。
    """
    x, q, no, _ = table
    ev, price = model.expected(x), kind.take / q
    keep = np.flatnonzero(stakes(ev, price, bank))
    numbers = {f"n{i}": no[keep, i] if i < kind.size else 0 for i in range(3)}
    return keep, pd.DataFrame({**numbers, "ev": ev[keep], "price": price[keep], "stake": stakes(ev[keep], price[keep])})


def candidates(models: dict[str, ComboModel], pred: pd.DataFrame, pairs: pd.DataFrame) -> dict[str, list[dict]]:
    """``{race_id: 購入候補}``。``pairs`` は判断する時点の馬連のオッズ (``pair_table``)。"""
    r, shares, parts = horses(pred), PairShares.of(pairs), []
    if r.empty:
        return {}
    for bet, kind in KINDS.items():
        table = combos(r, kind, shares)
        keep, out = _chosen(kind, models[bet], table, BANK)
        parts.append(out.assign(bet=bet, race_id=r["race_id"].to_numpy()[table[3][keep]]))
    found = pd.concat(parts, ignore_index=True)
    return {str(race): as_dicts(g) for race, g in found.groupby("race_id")}


def as_dicts(rows: pd.DataFrame) -> list[dict]:
    """画面に返す形。購入額が 0 円の組を除き、券種の順、期待値の高い順に並べる。"""
    order = {bet: i for i, bet in enumerate(KINDS)}
    rows = rows[rows["stake"] > 0]
    rows = rows.assign(order=rows["bet"].map(order)).sort_values(["order", "ev"], ascending=[True, False])
    return [
        {
            "bet": r["bet"], "numbers": [int(r[f"n{i}"]) for i in range(KINDS[r["bet"]].size)],
            "ev": round(float(r["ev"]), 4), "price": round(float(r["price"]), 1), "stake": int(r["stake"]),
        }
        for r in rows.to_dict("records")
    ]


# ── 前進検証 ──────────────────────────────────────────────────────────────────


def payouts(engine: Engine, kind: Kind) -> pd.Series:
    """払戻の倍率。索引は (race_id, 組の番号)。"""
    sql = "SELECT race_id, combo, amount FROM payouts WHERE bet_type = :b AND substr(race_id, 1, 4) >= :y"
    with engine.connect() as con:
        df = pd.read_sql_query(text(sql), con, params={"b": kind.name, "y": str(_FIRST_YEAR)})
    no = df["combo"].str.findall(r"\d+").map(lambda x: [int(v) for v in x])
    ok = no.map(len) == kind.size
    no = np.array(no[ok].tolist(), "int64").reshape(-1, kind.size)
    index = pd.MultiIndex.from_arrays([df.loc[ok, "race_id"], _key(no if kind.ordered else np.sort(no, axis=1))])
    return (pd.Series(df.loc[ok, "amount"].to_numpy() / 100, index=index)).groupby(level=[0, 1]).sum()


def _paid(paid: pd.Series, race: np.ndarray, no: np.ndarray) -> np.ndarray:
    """組ごとの払戻の倍率。外れは 0。1 レースの当たりは 1〜数点なので、整数の番号で突き合わせる。"""
    names = pd.Index(pd.unique(race))
    at = names.get_indexer(paid.index.get_level_values(0))
    code = (at * _RACE + paid.index.get_level_values(1).to_numpy("int64"))[at >= 0]
    order = np.argsort(code)
    code, amount = code[order], paid.to_numpy("float64")[at >= 0][order]
    mine = names.get_indexer(race) * _RACE + _key(no)
    pos = np.minimum(np.searchsorted(code, mine), len(code) - 1)
    return np.where(code[pos] == mine, amount[pos], 0.0)


def walk(bet: str, runners: pd.DataFrame, paid: pd.Series, pairs: PairShares) -> tuple[ComboModel, pd.DataFrame]:
    """各年を、それより前の年だけで学習して予測する。返すのは、全部の年で学習した式と、過去の購入候補。

    候補は、シミュレーションで基準額を上げられるよう、``MAX_BANK`` 円で購入する組まで含む。
    """
    kind = KINDS[bet]
    runners = runners[runners["race_id"].isin(set(paid.index.get_level_values(0)))]
    rng = np.random.default_rng(0)
    past: list[tuple[np.ndarray, ...]] = []
    out = []

    def fit() -> ComboModel:
        x, *rest = (np.concatenate([p[i] for p in past]) for i in range(4))
        return ComboModel.fit(x.astype("float64"), *rest)

    for year in range(_FIRST_YEAR, int(runners["year"].max()) + 1):
        now = runners[runners["year"] == year]
        if now.empty:
            continue
        model = fit() if year >= FIRST_TEST_YEAR and past else None
        for ids in np.array_split(now["race_id"].unique(), _BLOCKS):
            r = now[now["race_id"].isin(ids)].reset_index(drop=True)
            if r.empty:
                continue
            table = combos(r, kind, pairs)
            x, q, no, at = table
            race = r["race_id"].to_numpy()[at]
            pay = _paid(paid, race, no)
            if model is not None:
                keep, rows = _chosen(kind, model, table, MAX_BANK)
                dates = r["date"].to_numpy()[at[keep]]
                out.append(rows.assign(bet=bet, race_id=race[keep], date=dates, year=year, pay=pay[keep]))
            # 学習には、的中した組のすべてと、外れた組の一部を使う
            share = min(1.0, _SAMPLE * len(ids) / len(pay))
            use = (pay > 0) | (rng.random(len(pay)) < share)
            past.append((x[use].astype("float32"), q[use], (pay * q)[use], np.where(pay > 0, 1.0, 1 / share)[use]))
        log.info("%s %d 年を検証しました", kind.name, year)
    return fit(), pd.concat(out, ignore_index=True)


def build_report(past: pd.DataFrame, days: pd.Series) -> dict:
    """券種ごとの成績。``days`` は検証した開催日。"""
    past, days, out = past[past["stake"] > 0], days[days >= str(FIRST_TEST_YEAR)], {}
    for bet in KINDS:
        q = past[past["bet"] == bet]
        out[bet] = {**periods(q, days), "years": [{"year": int(y), **result(g)} for y, g in q.groupby("year")]}
    return {"first_year": FIRST_TEST_YEAR, "bets": out}


def _walk_one(args: tuple[str, str]) -> tuple[ComboModel, pd.DataFrame]:
    bet, inputs = args
    runners, pairs = pd.read_pickle(inputs)
    return walk(bet, runners, payouts(make_engine(db_path()), KINDS[bet]), pairs)


def build(folder: Path, pred: pd.DataFrame, store: Engine, workers: int = 2) -> None:
    """``pred`` は 1 頭ごとの前進検証の予測。係数、過去の購入候補、検証結果を ``folder`` に保存する。"""
    from ai.edge.prerace import REPORT_FILE  # prerace がこのモジュールを使うため、ここで読み込む

    inputs = folder / "combo-inputs.tmp"
    pd.to_pickle((horses(pred), PairShares.of(past_pairs(store))), inputs)
    try:
        with ProcessPoolExecutor(workers, max_tasks_per_child=1) as ex:
            # 組の多い三連単から始める
            order = sorted(KINDS, key=lambda b: -perm(9, KINDS[b].size) / (1 if KINDS[b].ordered else 6))
            found = dict(zip(order, ex.map(_walk_one, [(b, str(inputs)) for b in order]), strict=True))
    finally:
        inputs.unlink()
    past = pd.concat([found[b][1] for b in KINDS], ignore_index=True)
    past["bet"] = pd.Categorical(past["bet"], list(KINDS))
    pd.to_pickle({"models": {b: found[b][0] for b in KINDS}, "past": past}, folder / FILE)
    path = folder / REPORT_FILE
    report = json.loads(path.read_text(encoding="utf-8")) | {
        "combos": build_report(past, pd.Series(pred["date"].unique())),
        "built_at": datetime.now(UTC).strftime("%Y%m%dT%H%M%S"),
    }
    path.write_text(json.dumps(report, ensure_ascii=False), encoding="utf-8")


def main() -> int:
    # ``python -m`` で動かすとこのモジュールは __main__ になり、そのまま保存した式は API から読めない。
    # 読み込み直したほうの build を使う。
    from ai.edge import combo
    from ai.edge.prerace import PRED_FILE
    from ai.edge.train import current_dir

    configure_logging()
    folder = current_dir()
    if folder is None:
        log.error("Edge がまだ学習されていません。先に python -m ai.edge.prerace を実行してください")
        return 1
    combo.build(folder, pd.read_pickle(folder / PRED_FILE)["pred"], make_jravan_engine())
    log.info("連系の係数と検証結果を %s に保存しました", folder)
    return 0


if __name__ == "__main__":
    sys.exit(main())
