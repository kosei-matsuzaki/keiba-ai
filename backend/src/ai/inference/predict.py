"""Single-race and batch inference for NN models.

公開 API (bundle-aware):
    predict_race(bundle, frame)
    predict_race_with_combinations(bundle, frame, ...)
    predict_race_with_shap(bundle, frame, top_n=...)

bundle は registry.load_model_full() が返す NN ModelBundle。win_prob /
place_prob への変換と各馬券種の EV 計算 (馬連 / ワイド / 馬単 / 三連複 /
三連単) を行う。place_prob の実装は KEIBA_PLACE_PROB_METHOD で選択:
  plackett_luce  (default) — Plackett-Luce Monte Carlo, per-horse probabilities
  heuristic                — legacy top_k_cumulative_prob approximation

SHAP による特徴量寄与は廃止済み。predict_race_with_shap は互換性のため残しており、
常に top_features=[] を返す。
"""

from __future__ import annotations

import os
from itertools import combinations, permutations
from typing import TYPE_CHECKING

import numpy as np
import pandas as pd

from ai.core.probabilities import (
    compute_all_combination_probs,
    compute_place_prob,
    softmax_within_race,
    top_k_cumulative_prob,
)
from ai.core.types import CombinationPrediction
from core.bet_types import COMBINATION_BET_TYPES

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

    from ai.model.registry import ModelBundle

_PLACE_PROB_METHOD = os.environ.get("KEIBA_PLACE_PROB_METHOD", "plackett_luce")

#: 券種ごとに候補として残す組合せの上限 (EV の高い順に残す)。
#:
#: **RACE 画面とシミュレーションで同じ値を使用する。** 三連単は最大 4,896 通りあり、
#: この値が異なると `generate_box` / `generate_formation` に渡す候補が両者で変わり、
#: シミュレーションが本番と異なる買い目を評価することになる。
DEFAULT_TOP_K_COMBINATIONS = 50


def _compute_place_prob(scores: np.ndarray, place_temperature: float = 1.0) -> np.ndarray:
    """Dispatch to the configured place-probability estimator.

    Reads KEIBA_PLACE_PROB_METHOD at call time so that monkeypatching the
    module-level variable in tests takes immediate effect.

    Args:
        scores: Raw model scores for n horses.
        place_temperature: Temperature divisor for PL score scaling (TemperatureScaler).
            1.0 = no scaling (default, backward-compatible).
    """
    method = os.environ.get("KEIBA_PLACE_PROB_METHOD", _PLACE_PROB_METHOD)
    if method == "heuristic":
        # Temperature not applied for heuristic method (legacy path)
        return top_k_cumulative_prob(scores, k=3)
    # Default: plackett_luce with optional temperature scaling
    return compute_place_prob(scores, k=3, n_samples=10_000, place_temperature=place_temperature)


def derive_wide_prob_from_triple(
    triple_prob: dict[frozenset, float],
    n: int,
) -> np.ndarray:
    """Derive wide (ワイド) probabilities from triple_prob.

    ワイド: both horse i and horse j finish in the top-3 (order irrelevant).
    This equals the sum of triple_prob over all triples that contain both i and j.

    wide_prob[(i,j)] = sum_{k != i,j} triple_prob[{i,j,k}]

    The result is a symmetric matrix with 0 on the diagonal. Each off-diagonal
    entry [i,j] is P(both i and j are in the top-3).

    This is a Monte Carlo approximation derived from the same PL samples used
    for three-horse combinations — it is internally consistent with triple_prob
    but is an approximation of the true PL marginal (exact computation would
    require summing over all triples analytically, which matches this approach
    when triple_prob was derived from MC samples).

    Args:
        triple_prob: Dict mapping frozenset of 3 horse indices to probability.
        n: Number of horses in the race.

    Returns:
        Symmetric ndarray of shape (n, n) where result[i,j] = P(i and j in top-3).
    """
    out = np.zeros((n, n))
    for fs, p in triple_prob.items():
        members = sorted(fs)
        # Each triple contributes to all 3 pairs within it
        for a, b in [
            (members[0], members[1]),
            (members[0], members[2]),
            (members[1], members[2]),
        ]:
            out[a, b] += p
            out[b, a] += p
    return out


# ---------------------------------------------------------------------------
# Bundle-aware inference (NN)
# ---------------------------------------------------------------------------


def predict_race(
    bundle: ModelBundle,
    frame: pd.DataFrame,
    session: Session | None = None,
) -> pd.DataFrame:
    """Score all horses in a single race using a NN ModelBundle.

    Args:
        bundle: ModelBundle loaded via registry.load_model_full().
        frame:  Feature DataFrame for one race. Must contain horse_id and
                the feature columns used at training time.
        session: optional DB session.  Required for models that use the
                per-race history encoder (bundle.nn_history_feat_dim > 0) — the
                past-race sequences are built leak-safe from the DB at inference.
                履歴モデルに None を渡すと、履歴の寄与なし (ability-only) に degrade する。

    Returns:
        DataFrame with columns: horse_id, score, win_prob, place_prob.
        Sorted by score descending.
    """
    return _predict_race_nn(bundle, frame, session=session)


def _build_inference_history_tensors(bundle, frame, session, torch):
    """推論レースの per-race 履歴を [1,n,L,H] と lengths [1,n] のテンソルに変換する。

    leak-safe (race date より過去のみを参照)。学習時と同じ正規化器 (bundle.nn_history_norm)
    で標準化する。過去走が 0 件の馬は length=0 (zero 行) とする。
    """
    from datetime import date as _date

    from features.history_sequence import build_inference_history

    horse_ids = [str(h) for h in frame["horse_id"].tolist()]
    before = _date.fromisoformat(str(frame["date"].iloc[0]))
    max_len = bundle.nn_history_max_len or 15
    # B1: speed_fig を含むモデルでは、学習データで fit した par テーブルを渡して
    # トークンを再構築する。
    seqs = build_inference_history(
        session, horse_ids, before, max_len,
        speed_model=bundle.nn_speed_model,
    )

    hdim = bundle.nn_history_feat_dim
    mean, std = bundle.nn_history_norm if bundle.nn_history_norm else (None, None)
    per_horse: list[np.ndarray] = []
    lengths: list[int] = []
    for hid in horse_ids:
        raw = seqs.get(hid)
        if raw is None or len(raw) == 0:
            per_horse.append(np.zeros((0, hdim), dtype="float32"))
            lengths.append(0)
        else:
            if mean is not None:
                raw = np.nan_to_num((raw - mean) / std, nan=0.0).astype("float32")
            per_horse.append(raw)
            lengths.append(len(raw))

    l_max = max((s.shape[0] for s in per_horse), default=0)
    l_max = max(l_max, 1)
    arr = np.zeros((len(horse_ids), l_max, hdim), dtype="float32")
    for j, s in enumerate(per_horse):
        if s.shape[0] > 0:
            arr[j, : s.shape[0]] = s
    history_seq_t = torch.tensor(arr, dtype=torch.float32).unsqueeze(0)  # [1, n, L, H]
    history_lengths_t = torch.tensor(lengths, dtype=torch.long).unsqueeze(0)  # [1, n]
    return history_seq_t, history_lengths_t


def _predict_race_nn(
    bundle: ModelBundle, frame: pd.DataFrame, session: Session | None = None
) -> pd.DataFrame:
    """NN inference for a single race.

    Builds a single-batch tensor from frame, runs the RaceTransformerModel forward pass,
    converts scores to win_prob (softmax) and place_prob (Plackett-Luce MC),
    and returns a DataFrame with columns horse_id, score, win_prob, place_prob.

    torch は遅延 import する。torch が入っていない環境では呼ばれない想定。
    """
    import torch  # noqa: PLC0415 — intentional lazy import

    if frame.empty:
        return pd.DataFrame(columns=["horse_id", "score", "win_prob", "place_prob"])

    horse_feature_cols: list[str] = bundle.nn_horse_feature_cols or []
    race_feature_cols: list[str] = bundle.nn_race_feature_cols or []

    if bundle.nn_preprocessor is None:
        raise ValueError(
            "ModelBundle.nn_preprocessor is None — cannot run inference without the "
            "fitted preprocessor (categorical maps + numeric standardization)."
        )
    encoded = bundle.nn_preprocessor.transform(frame)

    n_horses = len(encoded)

    # Horse features: [1, n_horses, horse_feat_dim]
    if horse_feature_cols:
        hf_np = encoded[horse_feature_cols].values.astype("float32")
    else:
        hf_np = np.zeros((n_horses, 0), dtype="float32")
    hf = torch.tensor(hf_np, dtype=torch.float32).unsqueeze(0)  # [1, n, F]

    # Race features: [1, race_feat_dim]
    if race_feature_cols:
        rf_np = encoded[race_feature_cols].iloc[0].values.astype("float32")
    else:
        rf_np = np.zeros(0, dtype="float32")
    rf = torch.tensor(rf_np, dtype=torch.float32).unsqueeze(0)  # [1, R]

    mask = torch.ones(1, n_horses, dtype=torch.bool)  # all valid

    # odds-at-scoring head: odds は head に入力する (encoder には入力しない)。encoded は
    # transform 済みのため、オッズも標準化済み。odds 列なし (exclude-odds) は None。
    odds_t = None
    odds_cols = bundle.nn_odds_feature_cols or []
    if odds_cols:
        odds_np = encoded[odds_cols].values.astype("float32")
        odds_t = torch.tensor(odds_np, dtype=torch.float32).unsqueeze(0)  # [1, n, odds_dim]

    # per-race 履歴エンコーダ: 推論時に過去走系列を leak-safe に構築する (要 session)。
    history_seq_t = history_lengths_t = None
    if bundle.nn_history_feat_dim > 0 and session is not None and "date" in frame.columns:
        history_seq_t, history_lengths_t = _build_inference_history_tensors(
            bundle, frame, session, torch
        )

    model = bundle.nn_model
    assert model is not None, "nn_model is None in NN bundle"

    # forward は履歴/odds が None でも動作する (履歴は zero、odds は zero またはなし)。
    with torch.no_grad():
        scores_t = model(
            hf, rf, mask,
            history_seq=history_seq_t,
            history_lengths=history_lengths_t,
            odds_features=odds_t,
        )  # [1, n_horses]
    scores: np.ndarray = scores_t[0, :n_horses].cpu().numpy()

    # Masked -inf positions (shouldn't occur for single-race batch) → replace with min
    finite_mask = np.isfinite(scores)
    if not finite_mask.all():
        scores = np.where(finite_mask, scores, scores[finite_mask].min() if finite_mask.any() else 0.0)

    ts = bundle.temperature_scaler
    win_probs = ts.transform_win(scores) if ts is not None else softmax_within_race(scores)

    place_temperature = ts.T_place if ts is not None else 1.0
    place_probs = _compute_place_prob(scores, place_temperature=place_temperature)

    result = pd.DataFrame(
        {
            "horse_id": frame["horse_id"].values,
            "score": scores,
            "win_prob": win_probs,
            "place_prob": place_probs,
        }
    )
    return result.sort_values("score", ascending=False).reset_index(drop=True)


def predict_race_with_combinations(
    bundle: ModelBundle,
    frame: pd.DataFrame,
    session: Session | None = None,
    n_samples: int = 10_000,
    rng: np.random.Generator | None = None,
    top_k_combinations: int | None = None,
    race_odds: dict[str, dict[str, float]] | None = None,
    race_odds_sources: dict[str, dict[str, str]] | None = None,
) -> dict[str, list[CombinationPrediction]]:
    """Predict + per-combination EV for all 馬券種 using a NN ModelBundle.

    Computes base predictions via the NN forward pass, then derives the
    Plackett-Luce combination probabilities and EVs.

    Args:
        bundle:    ModelBundle loaded via registry.load_model_full().
        frame:     Feature DataFrame for one race.
        session:   履歴エンコーダ (nn_history_feat_dim>0) 用。None なら履歴は zero になる。
        n_samples: Number of Plackett-Luce Monte Carlo samples.
        rng:       Optional Generator for reproducibility.
        top_k_combinations: Truncate each bet type list to top-K by EV.
        race_odds: Confirmed odds dict (bet_type → combo → odds).
        race_odds_sources: Source labels for odds.

    Returns:
        Dict mapping bet_type name to list of CombinationPrediction.
    """
    base_df = _predict_race_nn(bundle, frame, session=session)
    if frame.empty or frame["post_position"].isna().any():
        return {bt: [] for bt in COMBINATION_BET_TYPES}
    return _combinations_from_base(
        base_df=base_df,
        frame=frame,
        n_samples=n_samples,
        rng=rng,
        top_k_combinations=top_k_combinations,
        race_odds=race_odds,
        race_odds_sources=race_odds_sources,
    )


def predict_race_with_shap(
    bundle: ModelBundle,
    frame: pd.DataFrame,
    session: Session | None = None,
    top_n: int = 3,
) -> pd.DataFrame:
    """Predict + (NN) empty top_features.

    SHAP による特徴量寄与は廃止済み。top_features は空リストで返す
    (UI で「説明なし」と表示できる)。``top_n`` はシグネチャ互換のため残すが使用しない。

    ``session`` は履歴エンコーダ用で :func:`predict_race` にそのまま渡す。

    Returns:
        DataFrame with columns: horse_id, score, win_prob, place_prob, top_features.
    """
    result_df = predict_race(bundle, frame, session=session)
    result_df["top_features"] = [[] for _ in range(len(result_df))]
    return result_df


def merge_combination_sources(
    from_bet_model: dict[str, list],
    from_probability_model: dict[str, list],
) -> dict[str, list]:
    """単勝・複勝は **買うモデル (active)** の候補、連系は確率モデルの候補を使用する。

    **この関数が必要な理由**: `_combinations_from_base` は渡された base_df から連系だけで
    なく単勝・複勝の候補も生成する。連系確率を確率モデルから算出する目的で base_df 全体を
    差し替えると、`recommend_for_race` が選ぶ**本命まで確率モデルのものに変わる**。
    確率モデルは勝ち馬の的中率が高いが、人気馬に偏るため回収率は低下する
    (単勝 0.824 / active 0.933、複勝 0.881 / active 0.893)。買う馬を active のままに
    しないと、回収率の低い選択に気づかないうちに切り替わる。

    連系のみ確率モデルを使用するのは、連系確率が `compute_all_combination_probs(scores)`
    で解析的 PL から導出され、スコアが PL の強度パラメータであることを
    前提としているため (active は回収率で学習しており、その保証が無い)。
    """
    merged = dict(from_probability_model)
    for bet_type in ("単勝", "複勝"):
        if bet_type in from_bet_model:
            merged[bet_type] = from_bet_model[bet_type]
    return merged


def _combinations_from_base(
    base_df: pd.DataFrame,
    frame: pd.DataFrame,
    n_samples: int,
    rng: np.random.Generator | None,
    top_k_combinations: int | None,
    race_odds: dict[str, dict[str, float]] | None,
    race_odds_sources: dict[str, dict[str, str]] | None,
) -> dict[str, list[CombinationPrediction]]:
    """Shared combination computation given a pre-computed base_df.

    base_df must have columns: horse_id, score, win_prob, place_prob.
    frame must have columns: horse_id, post_position.

    This mirrors the combination logic used by predict_race_with_combinations but
    accepts an already-computed base_df of NN scores.
    """
    confirmed: dict[str, dict[str, float]] = race_odds if race_odds is not None else {}
    sources_map: dict[str, dict[str, str]] = (
        race_odds_sources if race_odds_sources is not None else {}
    )

    horse_to_score = dict(zip(base_df["horse_id"].values, base_df["score"].values, strict=True))
    horse_to_win = dict(zip(base_df["horse_id"].values, base_df["win_prob"].values, strict=True))
    horse_to_place = dict(zip(base_df["horse_id"].values, base_df["place_prob"].values, strict=True))

    frame_scores = np.array([horse_to_score[hid] for hid in frame["horse_id"].values])
    frame_win_probs = np.array([horse_to_win[hid] for hid in frame["horse_id"].values])
    frame_place_probs = np.array([horse_to_place[hid] for hid in frame["horse_id"].values])
    post_positions = frame["post_position"].values

    n = len(frame_scores)
    combo_probs = compute_all_combination_probs(frame_scores, k=3, n_samples=n_samples, rng=rng)

    wide_matrix = derive_wide_prob_from_triple(combo_probs["triple"], n)
    ordered_triple: np.ndarray = combo_probs["ordered_triple"]

    result: dict[str, list[CombinationPrediction]] = {}

    def _est_odds(bet_type: str, combo: str) -> float | None:
        return confirmed.get(bet_type, {}).get(combo)

    def _est_source(bet_type: str, combo: str, has_odds: bool) -> str:
        explicit = sources_map.get(bet_type, {}).get(combo)
        if explicit is not None:
            return explicit
        return "confirmed" if has_odds else "unknown"

    def _sort_key(cp: CombinationPrediction) -> tuple[int, float]:
        if cp.ev is None:
            return (1, 0.0)
        return (0, -cp.ev)

    # 単勝
    tansho_list: list[CombinationPrediction] = []
    for idx in range(n):
        prob = float(frame_win_probs[idx])
        pp = int(post_positions[idx])
        combo = str(pp)
        est = _est_odds("単勝", combo)
        ev = prob * est if est is not None else None
        tansho_list.append(CombinationPrediction(
            combo=combo, prob=prob, est_odds=est,
            est_odds_source=_est_source("単勝", combo, est is not None),
            ev=ev, post_positions=(pp,),
        ))
    tansho_list.sort(key=_sort_key)
    result["単勝"] = tansho_list[:top_k_combinations] if top_k_combinations else tansho_list

    # 複勝
    fukusho_list: list[CombinationPrediction] = []
    for idx in range(n):
        prob = float(frame_place_probs[idx])
        pp = int(post_positions[idx])
        combo = str(pp)
        est = _est_odds("複勝", combo)
        ev = prob * est if est is not None else None
        fukusho_list.append(CombinationPrediction(
            combo=combo, prob=prob, est_odds=est,
            est_odds_source=_est_source("複勝", combo, est is not None),
            ev=ev, post_positions=(pp,),
        ))
    fukusho_list.sort(key=_sort_key)
    result["複勝"] = fukusho_list[:top_k_combinations] if top_k_combinations else fukusho_list

    # 馬連
    pair_matrix: np.ndarray = combo_probs["pair"]
    umaren_list: list[CombinationPrediction] = []
    for i, j in combinations(range(n), 2):
        prob = float(pair_matrix[i, j])
        pp_i, pp_j = int(post_positions[i]), int(post_positions[j])
        pp_lo, pp_hi = (pp_i, pp_j) if pp_i <= pp_j else (pp_j, pp_i)
        combo = f"{pp_lo}-{pp_hi}"
        est = _est_odds("馬連", combo)
        ev = prob * est if est is not None else None
        umaren_list.append(CombinationPrediction(
            combo=combo, prob=prob, est_odds=est,
            est_odds_source=_est_source("馬連", combo, est is not None),
            ev=ev, post_positions=(pp_lo, pp_hi),
        ))
    umaren_list.sort(key=_sort_key)
    result["馬連"] = umaren_list[:top_k_combinations] if top_k_combinations else umaren_list

    # ワイド
    wide_list: list[CombinationPrediction] = []
    for i, j in combinations(range(n), 2):
        prob = float(wide_matrix[i, j])
        pp_i, pp_j = int(post_positions[i]), int(post_positions[j])
        pp_lo, pp_hi = (pp_i, pp_j) if pp_i <= pp_j else (pp_j, pp_i)
        combo = f"{pp_lo}-{pp_hi}"
        est = _est_odds("ワイド", combo)
        ev = prob * est if est is not None else None
        wide_list.append(CombinationPrediction(
            combo=combo, prob=prob, est_odds=est,
            est_odds_source=_est_source("ワイド", combo, est is not None),
            ev=ev, post_positions=(pp_lo, pp_hi),
        ))
    wide_list.sort(key=_sort_key)
    result["ワイド"] = wide_list[:top_k_combinations] if top_k_combinations else wide_list

    # 馬単
    ordered_pair_matrix: np.ndarray = combo_probs["ordered_pair"]
    umatan_list: list[CombinationPrediction] = []
    for i, j in permutations(range(n), 2):
        prob = float(ordered_pair_matrix[i, j])
        pp_i, pp_j = int(post_positions[i]), int(post_positions[j])
        combo = f"{pp_i}→{pp_j}"
        est = _est_odds("馬単", combo)
        ev = prob * est if est is not None else None
        umatan_list.append(CombinationPrediction(
            combo=combo, prob=prob, est_odds=est,
            est_odds_source=_est_source("馬単", combo, est is not None),
            ev=ev, post_positions=(pp_i, pp_j),
        ))
    umatan_list.sort(key=_sort_key)
    result["馬単"] = umatan_list[:top_k_combinations] if top_k_combinations else umatan_list

    # 三連複
    triple_prob: dict[frozenset, float] = combo_probs["triple"]
    sanrenpuku_list: list[CombinationPrediction] = []
    for i, j, k in combinations(range(n), 3):
        fs = frozenset({i, j, k})
        prob = float(triple_prob.get(fs, 0.0))
        pp_i, pp_j, pp_k = int(post_positions[i]), int(post_positions[j]), int(post_positions[k])
        pps = tuple(sorted([pp_i, pp_j, pp_k]))
        combo = f"{pps[0]}-{pps[1]}-{pps[2]}"
        est = _est_odds("三連複", combo)
        ev = prob * est if est is not None else None
        sanrenpuku_list.append(CombinationPrediction(
            combo=combo, prob=prob, est_odds=est,
            est_odds_source=_est_source("三連複", combo, est is not None),
            ev=ev, post_positions=pps,
        ))
    sanrenpuku_list.sort(key=_sort_key)
    result["三連複"] = sanrenpuku_list[:top_k_combinations] if top_k_combinations else sanrenpuku_list

    # 三連単
    sanrentan_list: list[CombinationPrediction] = []
    for i, j, k in permutations(range(n), 3):
        prob = float(ordered_triple[i, j, k])
        pp_i, pp_j, pp_k = int(post_positions[i]), int(post_positions[j]), int(post_positions[k])
        combo = f"{pp_i}→{pp_j}→{pp_k}"
        est = _est_odds("三連単", combo)
        ev = prob * est if est is not None else None
        sanrentan_list.append(CombinationPrediction(
            combo=combo, prob=prob, est_odds=est,
            est_odds_source=_est_source("三連単", combo, est is not None),
            ev=ev, post_positions=(pp_i, pp_j, pp_k),
        ))
    sanrentan_list.sort(key=_sort_key)
    result["三連単"] = sanrentan_list[:top_k_combinations] if top_k_combinations else sanrentan_list

    return result
