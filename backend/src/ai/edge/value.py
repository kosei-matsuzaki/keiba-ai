"""確定オッズに対する割安さを、発走の約 6 分前までの情報だけで直接学習するモデル。

    払戻 ~ Poisson(1 / 確定オッズ × exp(d(x)))    期待値 = exp(d(x))

確定オッズは学習のときの重みにだけ使い、入力には入れない。購入の判断に使える情報だけで、確定オッズでの
払戻を見込むため、締切までのオッズの動きも学習の対象に含まれる。2 段階で学習する。

1. 馬の力、調教、血統など。オッズの推移の記録が無い年も使える。オッズの入力は、確定オッズを実際の
   動き方で 6 分前の値に戻したもの (``shake``)
2. 6 分前までのオッズの推移 (``ai/edge/path.py``)。1 段目の値から始める

2 段目の学習には、1 段目がまだ見ていない年への予測を使う (``ai/edge/prerace.py``)。
"""

from __future__ import annotations

import pickle
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import pandas as pd

from ai.edge.features import KEYS
from ai.edge.model import _FROM_PAST_RUNS, _NO_PAST_RUNS, OTHER_REASON, REASONS
from ai.edge.staking import shares, stakes

BETS = ("win", "place")
# 特徴量の集計と 1 段目の学習に使う最も古い年。2015 年からの場合との比較で決めた (docs/ai-model.md)
SINCE = "2004"
# 購入する期待値の下限。1.0 は収支が均衡する水準。購入額は ai/edge/staking.py で決め、0 円の馬は候補にしない
RULES = {"win": 1.0, "place": 1.0}
MARKET = ["win_share", "place_low", "place_high"]
FILE = "value.pkl"

_FIRST_ROUNDS, _SECOND_ROUNDS, _SEEDS = 200, 100, 2
_PARAMS = {
    "objective": "poisson", "learning_rate": 0.03, "num_leaves": 15, "min_data_in_leaf": 400, "min_sum_hessian_in_leaf": 50,
    "feature_fraction": 0.4, "bagging_fraction": 0.7, "bagging_freq": 1, "lambda_l2": 50, "verbose": -1, "num_threads": 6,
    "boost_from_average": False, "poisson_max_delta_step": 0.1, "max_bin": 63,
}  # fmt: skip
_BINS = 20
_SMALL = 100_000  # これより少なければ、学習の入力をすべてメモリに置く

# 画面に出す要因のまとまり。先に一致したものを使い、無ければ ai/edge/model.py の REASONS で探す
_EXTRA_REASONS: list[tuple[str, tuple[str, ...]]] = [
    ("調教", ("work_",)),
    ("JRA-VAN の予想", ("mining_",)),
    ("獲得賞金", ("career_prize", "rel_career_prize", "race_prize")),
    ("着差", ("career_last_diff", "career_avg_diff", "rel_career_avg_diff")),
    ("脚質・展開", ("career_style",)),
    ("ブリンカー", ("blinker",)),
    ("枠順", ("bracket",)),
    ("遠征", ("away",)),
    ("母父の産駒", ("damsire",)),
    ("父系", ("sire_line",)),
    ("馬主", ("owner",)),
    ("生産者", ("breeder",)),
]
_PATH_REASONS: list[tuple[str, tuple[str, ...]]] = [
    ("馬連のオッズ", ("quinella_",)),
    ("オッズの推移", ("move_", "inflow_", "place_low_move", "place_high_move")),
    ("売れ行き", ("votes", "place_votes", "sold_")),
    ("発走時刻", ("hour",)),
    ("頭数", ("runners",)),
    ("単勝・複勝のオッズ", ("share", "odds", "rank", "top_share", "path_low", "path_high", "place_low", "place_high")),
]
MARKET_REASON = "単勝・複勝のオッズ"
_ORDER = list(dict.fromkeys([*(x for x, _ in [*_EXTRA_REASONS, *_PATH_REASONS, *REASONS]), _NO_PAST_RUNS, OTHER_REASON]))
_RUN_REASONS = _FROM_PAST_RUNS | {"獲得賞金", "着差", "ブリンカー"}


def _reason(feature: str, tables: list[tuple[str, tuple[str, ...]]]) -> str:
    return next((label for label, prefixes in tables if feature.startswith(prefixes)), OTHER_REASON)


# ── 確定オッズを発走前の値に戻す ──────────────────────────────────────────────

Moves = tuple[np.ndarray, list[np.ndarray]]


def moves(final: pd.DataFrame, now: pd.DataFrame) -> Moves:
    """確定時の単勝の支持率で分けた帯ごとの、発走前との対数比。1 頭分の ``MARKET`` は組のまま持つ。"""
    m = final[[*KEYS, *MARKET]].merge(now[[*KEYS, *MARKET]], on=KEYS, suffixes=("", "_s"))
    d = np.column_stack([np.log(m[f"{c}_s"] / m[c]) for c in MARKET])
    edges = np.quantile(m["win_share"], np.linspace(0, 1, _BINS + 1)[1:-1])
    band = np.searchsorted(edges, m["win_share"])
    return edges, [d[band == b] for b in range(_BINS)]


def shake(df: pd.DataFrame, moved: Moves, seed: int) -> pd.DataFrame:
    """確定オッズの表を、実際の動き方で発走前の値に戻す。"""
    edges, pool = moved
    rng = np.random.default_rng(seed)
    band = np.searchsorted(edges, df["win_share"])
    d = np.empty((len(df), len(MARKET)))
    for b in range(_BINS):
        at = np.flatnonzero(band == b)
        d[at] = pool[b][rng.integers(0, len(pool[b]), len(at))]
    move = np.exp(d)
    race = df["race_id"]
    share = df["win_share"] * move[:, 0]
    total = df.groupby("race_id")["win_share"].transform("sum")
    low = (df["place_low"] * move[:, 1]).clip(lower=1.0)
    return pd.DataFrame({
        "win_share": (share / share.groupby(race).transform("sum") * total).astype("float32"),
        "place_low": low.astype("float32"),
        "place_high": np.maximum(df["place_high"] * move[:, 2], low).astype("float32"),
    })  # fmt: skip


# ── 学習 ──────────────────────────────────────────────────────────────────────


@dataclass
class Payout:
    """複勝の払戻の見込み。オッズは幅しか分からないため、的中したときの実際の払戻から見積もる。"""

    coef: np.ndarray
    scale: float

    @staticmethod
    def _design(low: pd.Series, high: pd.Series) -> np.ndarray:
        return np.column_stack([np.ones(len(low)), np.log(low), np.log(high)])

    @classmethod
    def fit(cls, low: pd.Series, high: pd.Series, paid: pd.Series) -> Payout:
        hit = paid > 0
        x, y = cls._design(low[hit], high[hit]), paid[hit]
        k = np.linalg.lstsq(x, np.log(y), rcond=None)[0]
        return cls(k, float((y / np.exp(x @ k)).mean()))

    def expected(self, low: pd.Series, high: pd.Series) -> np.ndarray:
        return self.scale * np.exp(self._design(low, high) @ self.coef)


def _exposure(df: pd.DataFrame, payout: Payout, prefix: str = "") -> dict[str, np.ndarray]:
    """確定オッズでの払戻の見込みの逆数。"""
    place = payout.expected(df[f"{prefix}place_low"], df[f"{prefix}place_high"])
    return {"win": 1 / df[f"{prefix}win_odds"].to_numpy("float64"), "place": 1 / place}


def join_inputs(x: np.ndarray, market: pd.DataFrame) -> np.ndarray:
    """1 段目の入力。特徴量 ``x`` の後ろに、``market`` のオッズを付ける。"""
    n = x.shape[1]
    out = np.empty((len(x), n + len(MARKET)), dtype="float32")
    out[:, :n] = x
    for i, c in enumerate(MARKET):
        out[:, n + i] = np.log(market[c].clip(lower=1e-6))
    return out


def _dataset(x: np.ndarray, market: pd.DataFrame | None = None):  # noqa: ANN202 — lightgbm は必要になるまで読み込まない
    """学習の入力。``market`` を渡すと、ファイルに置いた ``x`` を少しずつ読みながら ``join_inputs`` と同じ値にする。"""
    import lightgbm as lgb

    if market is not None and len(x) < _SMALL:
        x, market = join_inputs(x, market), None
    if market is None:
        return lgb.Dataset(x, params=_PARAMS).construct()
    odds = join_inputs(np.empty((len(x), 0)), market)

    class Rows(lgb.Sequence):
        batch_size = 50_000  # 1 度に読む行数

        def __getitem__(self, i):  # noqa: ANN001, ANN204
            return np.concatenate([x[i], odds[i]], axis=-1).astype("float64")

        def __len__(self) -> int:
            return len(x)

    return lgb.Dataset(Rows(), params=_PARAMS).construct()


def _fit_trees(ds, pay: dict, base: dict, start: dict, rounds: int) -> dict[str, list[str]]:  # noqa: ANN001
    """``base`` は払戻の見込みの逆数、``start`` は期待値の対数の初期値。入力の前処理は券種とシードで使い回す。"""
    import lightgbm as lgb

    out = {}
    for bet in BETS:
        ds.set_label(pay[bet] * base[bet])
        ds.set_init_score(np.log(base[bet]) + start[bet])
        out[bet] = [lgb.train({**_PARAMS, "seed": s}, ds, rounds).model_to_string() for s in range(_SEEDS)]
    return out


def _pays(df: pd.DataFrame) -> dict[str, np.ndarray]:
    return {b: df[f"pay_{b}"].to_numpy("float64") for b in BETS}


@dataclass
class Stage:
    """片方の段。``level`` は全馬に共通の期待値 (対数)。"""

    features: list[str]
    level: dict[str, float]
    trees: dict[str, list[str]] = field(repr=False)
    reasons: list[str] = field(repr=False)

    def _boosters(self) -> dict[str, list]:
        cached = getattr(self, "_loaded", None)
        if cached is None:
            import lightgbm as lgb

            cached = self._loaded = {b: [lgb.Booster(model_str=s) for s in t] for b, t in self.trees.items()}
        return cached

    def __getstate__(self) -> dict:
        return {k: v for k, v in self.__dict__.items() if k != "_loaded"}

    def score(self, x: np.ndarray) -> dict[str, np.ndarray]:
        return {
            b: self.level[b] + np.mean([m.predict(x, raw_score=True) for m in t], axis=0)
            for b, t in self._boosters().items()
        }

    def explain(self, x: np.ndarray) -> dict[str, np.ndarray]:
        """要因ごとの分。列は ``_ORDER`` の順で、``level`` を除いた合計が ``score`` に一致する。"""
        labels = np.array([*self.reasons, OTHER_REASON])  # 最後の列は全馬に共通の分
        out = {}
        for b, trees in self._boosters().items():
            c = np.mean([m.predict(x, pred_contrib=True) for m in trees], axis=0)
            out[b] = np.column_stack([c[:, labels == name].sum(axis=1) for name in _ORDER])
        return out


def fit_first(past: pd.DataFrame, features: list[str], x: np.ndarray, moved: Moves) -> tuple[Stage, Payout]:
    """``past`` は確定オッズと払戻を持つ確定済みの出走馬、``x`` は同じ順に並んだ ``features`` の値。"""
    payout = Payout.fit(past["place_low"], past["place_high"], past["pay_place"])
    base, pay = _exposure(past, payout), _pays(past)
    level = {b: float(np.log((pay[b] * base[b]).sum() / base[b].sum())) for b in BETS}
    ds = _dataset(x, shake(past[["race_id", *MARKET]].reset_index(drop=True), moved, 0))
    trees = _fit_trees(ds, pay, base, {b: np.full(len(past), level[b]) for b in BETS}, _FIRST_ROUNDS)
    reasons = [_reason(f, [*_EXTRA_REASONS, *REASONS]) for f in features] + [MARKET_REASON] * len(MARKET)
    return Stage(features, level, trees, reasons), payout


def fit_second(frame: pd.DataFrame, features: list[str]) -> Stage:
    """``frame`` は推移の特徴量、1 段目がまだ見ていない年への予測 ``d_*``、確定オッズ ``close_*``、払戻を持つ表。"""
    payout = Payout.fit(frame["close_place_low"], frame["close_place_high"], frame["pay_place"])
    base, pay = _exposure(frame, payout, "close_"), _pays(frame)
    d = {b: frame[f"d_{b}"].to_numpy("float64") for b in BETS}
    level = {b: float(np.log((pay[b] * base[b]).sum() / (base[b] * np.exp(d[b])).sum())) for b in BETS}
    columns = [*features, *(f"d_{b}" for b in BETS)]
    trees = _fit_trees(_dataset(frame[columns].to_numpy("float32")), pay, base, {b: d[b] + level[b] for b in BETS}, _SECOND_ROUNDS)
    return Stage(columns, level, trees, [_reason(f, _PATH_REASONS) for f in columns])


# ── 予測 ──────────────────────────────────────────────────────────────────────

TOP_REASONS = 10  # 券種ごとに残す要因の数


@dataclass
class Reasons:
    """馬ごとの補正の要因。大きい順に ``TOP_REASONS`` 件で、``code`` は ``labels`` の番号、``effect`` は確率の差。"""

    labels: list[str]
    code: dict[str, np.ndarray]
    effect: dict[str, np.ndarray]

    def take(self, rows: np.ndarray) -> Reasons:
        return Reasons(self.labels, *({b: v[rows] for b, v in x.items()} for x in (self.code, self.effect)))

    @staticmethod
    def concat(parts: list[Reasons]) -> Reasons:
        code, effect = ({b: np.concatenate([getattr(p, n)[b] for p in parts]) for b in BETS} for n in ("code", "effect"))
        return Reasons(parts[0].labels, code, effect)

    def of(self, row: int, bet: str) -> list[tuple[str, float]]:
        pairs = zip(self.code[bet][row], self.effect[bet][row], strict=True)
        return [(self.labels[c], float(e)) for c, e in pairs]


@dataclass
class History:
    """検証した年の、2 段目の学習に使う表と予測。``prerace`` は直接実行するため、保存する型はここに置く。"""

    frame: pd.DataFrame
    pred: pd.DataFrame
    reasons: Reasons


def outputs(now: pd.DataFrame, score: dict[str, np.ndarray], payout: Payout) -> pd.DataFrame:
    """期待値と、画面に示す確率。

    ``p_*`` は期待値を判断する時点のオッズで割った値である。``market_*`` はオッズの逆数を、合計が的中する馬の数に
    なるように直した値で、オッズが示す評価がすべて正しいと仮定した場合の確率を表す。
    """
    out = now[[*KEYS, "win_odds", "place_low", "place_high"]].copy()
    race = out.groupby("race_id")
    out["place_payout"] = payout.expected(out["place_low"], out["place_high"])
    runners = race["no"].transform("size")
    for name, odds, winners in (
        ("market_win", out["win_odds"], 1), ("market_top3", out["place_payout"], np.where(runners < 8, 2, 3)),
    ):  # fmt: skip
        inverse = 1 / odds
        out[name] = (inverse / inverse.groupby(out["race_id"]).transform("sum") * winners).clip(upper=0.99)
    for bet, p, odds in (("win", "p_win", "win_odds"), ("place", "p_top3", "place_payout")):
        out[f"ev_{bet}"] = np.exp(score[bet])
        out[p] = (out[f"ev_{bet}"] / out[odds]).clip(upper=0.99)
    return out


def _price(pred: pd.DataFrame, bet: str) -> pd.Series:
    return pred["win_odds" if bet == "win" else "place_payout"]


def stakes_of(pred: pd.DataFrame, bet: str) -> np.ndarray:
    """馬ごとの購入額 (円)。0 なら購入候補にしない。"""
    return stakes(pred[f"ev_{bet}"], _price(pred, bet))


def shares_of(pred: pd.DataFrame, bet: str) -> np.ndarray:
    """馬ごとの、基準額に対する購入額の割合。"""
    return shares(pred[f"ev_{bet}"], _price(pred, bet))


def reasons_of(pred: pd.DataFrame, parts: dict[str, np.ndarray], starts: pd.Series) -> Reasons:
    """要因ごとの分 (期待値の対数) を、AI の予測と市場の予測の差に直す。

    期待値は要因の掛け算で決まるので、差を対数の分に比例させて配ると、合計が差に一致する。
    """
    code, effect = {}, {}
    names = np.array(_ORDER)
    keep = ~np.isin(names, [OTHER_REASON])
    for bet, p, market in (("win", "p_win", "market_win"), ("place", "p_top3", "market_top3")):
        c = parts[bet].copy()
        # 初出走の馬には過去走が無く、「無いこと」による分だけが付く
        runs = np.isin(names, list(_RUN_REASONS))
        first = starts.to_numpy() == 0
        c[first, _ORDER.index(_NO_PAST_RUNS)] = c[np.ix_(first, runs)].sum(axis=1)
        c[np.ix_(first, runs)] = 0
        ai, base = pred[p].to_numpy("float64"), pred[market].to_numpy("float64")
        gap = np.log(ai / base)
        scale = np.where(np.abs(gap) > 1e-9, (ai - base) / np.where(np.abs(gap) > 1e-9, gap, 1), base)
        c = np.where(keep, c * scale[:, None], 0)
        top = np.argsort(-np.abs(c), axis=1)[:, :TOP_REASONS]
        code[bet], effect[bet] = top.astype("uint8"), np.take_along_axis(c, top, 1).astype("float32")
    return Reasons(_ORDER, code, effect)


@dataclass
class ValueModel:
    first: Stage
    second: Stage
    payout: Payout
    trained_until: str = ""

    def predict(self, df: pd.DataFrame) -> tuple[pd.DataFrame, Reasons]:
        """``df`` はレースの全出走馬の、特徴量・判断する時点のオッズ・推移の特徴量。"""
        x = join_inputs(df[self.first.features].to_numpy("float32"), df)
        d, parts = self.first.score(x), self.first.explain(x)
        z = df.assign(**{f"d_{b}": d[b] for b in BETS})[self.second.features].to_numpy("float32")
        more, extra = self.second.score(z), self.second.explain(z)
        pred = outputs(df, {b: d[b] + more[b] for b in BETS}, self.payout)
        return pred, reasons_of(pred, {b: parts[b] + extra[b] for b in BETS}, df["starts"])

    def save(self, path: Path) -> None:
        path.write_bytes(pickle.dumps(self))

    @staticmethod
    def load(path: Path) -> ValueModel:
        return pickle.loads(path.read_bytes())  # noqa: S301 — 自分で保存したファイルだけを読む
