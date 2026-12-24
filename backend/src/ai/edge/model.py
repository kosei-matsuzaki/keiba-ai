"""市場のロジットを初期値にした勾配ブースティング。

1. 市場の確率を、オッズの指標だけで当てはめる (1 着はレース内 softmax、3 着内はロジスティック)
2. その値を初期値として、過去走などの特徴量で「市場からのズレ」だけを学習する

初期値が市場なので、特徴量に情報が無ければ予測は市場どおりになる。ゼロから勝敗を学習する
方式と違い、市場が既に知っていることを学び直さずに済む。
"""

from __future__ import annotations

import pickle
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.optimize import minimize
from scipy.special import expit

from ai.edge.market import FULL_COLUMNS, WIN_PLACE_COLUMNS

# full: 全券種のオッズを使う。win_place: 単勝・複勝のオッズだけで動く (発走前に全券種を取れないとき用)
VARIANTS = {"full": FULL_COLUMNS, "win_place": WIN_PLACE_COLUMNS}
_GAPS = ["exacta_first", "trifecta_first", "trio_any", "wide_any", "quinella_any", "place_low"]
_NOT_FEATURES = {
    "race_id", "no", "date", "year", "win_odds", "win", "top3", "pay_win", "pay_place", *FULL_COLUMNS,
}
_PARAMS = {
    "learning_rate": 0.03, "num_leaves": 15, "min_data_in_leaf": 400, "feature_fraction": 0.4,
    "bagging_fraction": 0.7, "bagging_freq": 1, "lambda_l2": 20, "min_sum_hessian_in_leaf": 20,
    "verbose": -1,
}
_ROUNDS = 200

# 「市場からのズレ」の内訳を画面に出すときのまとまり。先に一致したものを使う。
REASONS: list[tuple[str, tuple[str, ...]]] = [
    ("騎手", ("jockey", "rel_jockey", "pair")),
    ("厩舎", ("trainer", "rel_trainer")),
    ("血統", ("sire", "dam")),
    ("適性", ("horse_", "d_distance", "surface_changed", "last_distance", "distance", "surface", "going")),
    ("時計", ("last_speed", "last2_speed", "avg_speed", "best_speed", "rel_avg_speed", "rel_best_speed",
              "rel_last_speed", "last_last3f", "last2_last3f", "avg_last3f", "best_last3f", "rel_avg_last3f")),
    ("着順", ("last_finish", "last2_finish", "avg_finish", "best_finish", "rel_avg_finish", "last_beat",
              "last2_beat", "avg_beat", "rel_avg_beat")),
    ("展開・枠", ("draw", "last_early", "last2_early", "avg_early", "rel_avg_early", "last_late",
                  "front_runners")),
    ("状態", ("days_since", "body", "last_body", "carried", "rel_carried", "last_carried", "d_carried",
              "starts", "age", "sex")),
    ("格", ("class_rank", "last_class", "d_class")),
    ("オッズ", ("market:", "last_market", "last2_market", "avg_market", "rel_avg_market", "rel_last_market")),
]
_OTHER_REASON = "その他"


def reason_of(feature: str) -> str:
    """特徴量の名前から、画面に出すまとまりの名前を返す。"""
    for label, prefixes in REASONS:
        if feature.startswith(prefixes):
            return label
    return _OTHER_REASON


def softmax_by(score: np.ndarray, group: np.ndarray) -> np.ndarray:
    """レースごとの softmax。``group`` は 0 始まりの連番。"""
    n = int(group.max()) + 1
    top = np.full(n, -np.inf)
    np.maximum.at(top, group, score)
    e = np.exp(score - top[group])
    return e / np.bincount(group, e, n)[group]


def _codes(df: pd.DataFrame) -> np.ndarray:
    return pd.factorize(df["race_id"])[0]


def _fit_softmax(x: np.ndarray, target: np.ndarray, group: np.ndarray) -> np.ndarray:
    n = group.max() + 1

    def loss(b: np.ndarray) -> tuple[float, np.ndarray]:
        p = softmax_by(x @ b, group)
        value = -(target * np.log(p + 1e-12)).sum() / n + 1e-4 * b @ b
        return value, x.T @ (p - target) / n + 2e-4 * b

    return minimize(loss, np.zeros(x.shape[1]), jac=True, method="L-BFGS-B").x


def _fit_logistic(x: np.ndarray, y: np.ndarray) -> np.ndarray:
    x = np.column_stack([np.ones(len(x)), x])

    def loss(b: np.ndarray) -> tuple[float, np.ndarray]:
        z = x @ b
        value = (np.logaddexp(0, z) - y * z).mean() + 1e-6 * b @ b
        return value, x.T @ (expit(z) - y) / len(y) + 2e-6 * b

    return minimize(loss, np.zeros(x.shape[1]), jac=True, method="L-BFGS-B").x


@dataclass
class EdgeModel:
    variant: str
    mean: np.ndarray
    std: np.ndarray
    win_coef: np.ndarray
    top3_coef: np.ndarray
    payout_coef: np.ndarray
    payout_scale: float
    features: list[str]
    win_trees: list[str] = field(repr=False)
    top3_trees: list[str] = field(repr=False)
    trained_until: str = ""

    # ── 入力 ────────────────────────────────────────────────────────────────
    @staticmethod
    def _market_inputs(df: pd.DataFrame, variant: str) -> np.ndarray:
        cols = VARIANTS[variant]
        logs = np.log(df[cols].clip(lower=1e-6)).to_numpy("float64")
        squares = [logs[:, cols.index("win_share")] ** 2]
        if variant == "full":
            squares.append(logs[:, cols.index("trifecta_first")] ** 2)
        return np.column_stack([logs, *squares])

    @staticmethod
    def _tree_inputs(df: pd.DataFrame, variant: str, features: list[str]) -> np.ndarray:
        cols = VARIANTS[variant]
        logs = np.log(df[cols].clip(lower=1e-6))
        gaps = logs[[c for c in _GAPS if c in cols]].sub(logs["win_share"], axis=0)
        gaps = gaps - gaps.groupby(df["race_id"]).transform("mean")
        runners = df.groupby("race_id")["no"].transform("size")
        return np.column_stack([df[features], logs, gaps, runners]).astype("float32")

    def _reason_labels(self) -> list[str]:
        """``_tree_inputs`` の列順に対応する、内訳のまとまりの名前。"""
        cols = VARIANTS[self.variant]
        n_market = len(cols) + sum(c in cols for c in _GAPS)
        return [reason_of(f) for f in self.features] + [reason_of("market:")] * n_market + [_OTHER_REASON]

    # ── 学習 ────────────────────────────────────────────────────────────────
    @classmethod
    def fit(cls, df: pd.DataFrame, variant: str, *, seeds: int = 2, threads: int = 0) -> EdgeModel:
        """``df`` は特徴量・市場の指標・結果 (win / top3 / pay_place) を持つ確定済みの出走馬。"""
        import lightgbm as lgb

        features = [c for c in df.columns if c not in _NOT_FEATURES]
        x = cls._market_inputs(df, variant)
        mean, std = x.mean(0), x.std(0)
        z = (x - mean) / std
        group = _codes(df)
        target = (df["win"] / df.groupby("race_id")["win"].transform("sum")).to_numpy()
        top3 = df["top3"].to_numpy("float64")
        win_coef, top3_coef = _fit_softmax(z, target, group), _fit_logistic(z, top3)

        def softmax_objective(pred: np.ndarray, _ds: object) -> tuple[np.ndarray, np.ndarray]:
            p = softmax_by(pred, group)
            return p - target, np.maximum(p * (1 - p), 1e-5)

        inputs = cls._tree_inputs(df, variant, features)
        win_trees, top3_trees = [], []
        for seed in range(seeds):
            params = {**_PARAMS, "seed": seed, "num_threads": threads}
            ds = lgb.Dataset(inputs, init_score=z @ win_coef)
            win_trees.append(
                lgb.train({**params, "objective": softmax_objective}, ds, _ROUNDS).model_to_string()
            )
            ds = lgb.Dataset(inputs, top3, init_score=z @ top3_coef[1:] + top3_coef[0])
            params |= {"objective": "binary", "boost_from_average": False}
            top3_trees.append(lgb.train(params, ds, _ROUNDS).model_to_string())

        # 複勝は幅 (下限〜上限) でしか分からないので、3 着内だったときの払戻を幅から見積もる
        paid = df[df["pay_place"] > 0]
        a = np.column_stack([np.ones(len(paid)), np.log(paid["place_low"]), np.log(paid["place_high"])])
        coef = np.linalg.lstsq(a, np.log(paid["pay_place"]), rcond=None)[0]
        scale = float((paid["pay_place"] / np.exp(a @ coef)).mean())
        return cls(variant, mean, std, win_coef, top3_coef, coef, scale, features,
                   win_trees, top3_trees, str(df["date"].max()))

    # ── 予測 ────────────────────────────────────────────────────────────────
    def _boosters(self) -> tuple[list, list]:
        cached = getattr(self, "_loaded", None)
        if cached is None:
            import lightgbm as lgb

            cached = tuple([lgb.Booster(model_str=s) for s in t] for t in (self.win_trees, self.top3_trees))
            self._loaded = cached
        return cached

    def __getstate__(self) -> dict:
        return {k: v for k, v in self.__dict__.items() if k != "_loaded"}

    def predict(self, df: pd.DataFrame, *, explain: bool = False) -> pd.DataFrame:
        """馬ごとの確率と期待値。``df`` にはレースの全出走馬を渡す (レース内で正規化するため)。

        ``explain`` なら、3 着内の見積もりを市場からどちらへ動かしたかの内訳を、``why_<まとまり>``
        の列に足す (対数オッズの差。正なら市場より高く見ている)。
        """
        z = (self._market_inputs(df, self.variant) - self.mean) / self.std
        inputs = self._tree_inputs(df, self.variant, self.features)
        group = _codes(df)
        win_base, top3_base = z @ self.win_coef, z @ self.top3_coef[1:] + self.top3_coef[0]
        win_trees, top3_trees = self._boosters()
        win_adj = np.mean([m.predict(inputs, raw_score=True) for m in win_trees], axis=0)
        top3_adj = np.mean([m.predict(inputs, raw_score=True) for m in top3_trees], axis=0)
        c = self.payout_coef
        payout = self.payout_scale * np.exp(
            c[0] + c[1] * np.log(df["place_low"]) + c[2] * np.log(df["place_high"])
        )
        out = df[["race_id", "no", "win_odds", "place_low", "place_high"]].copy()
        out["market_win"] = softmax_by(win_base, group)
        out["market_top3"] = expit(top3_base)
        out["p_win"] = softmax_by(win_base + win_adj, group)
        out["p_top3"] = expit(top3_base + top3_adj)
        out["place_payout"] = payout.to_numpy()
        out["ev_win"] = out["p_win"] * out["win_odds"]
        out["ev_place"] = out["p_top3"] * out["place_payout"]
        if explain:
            contrib = np.mean([m.predict(inputs, pred_contrib=True)[:, :-1] for m in top3_trees], axis=0)
            labels = np.array(self._reason_labels())
            for label in dict.fromkeys(labels):
                out[f"why_{label}"] = contrib[:, labels == label].sum(axis=1).astype("float32")
        return out

    def save(self, path: Path) -> None:
        path.write_bytes(pickle.dumps(self))

    @staticmethod
    def load(path: Path) -> EdgeModel:
        return pickle.loads(path.read_bytes())  # noqa: S301 — 自分で保存したファイルだけを読む


def usable_variant(df: pd.DataFrame) -> str | None:
    """そのレースで使える型。全券種が揃えば full、単複だけなら win_place、無ければ None。"""
    if df.empty:
        return None
    for name, cols in VARIANTS.items():
        if df[cols].notna().all().all():
            return name
    return None
