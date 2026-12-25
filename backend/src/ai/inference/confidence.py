"""「AI の本命をどの程度信頼できるか」を、確率専用モデルから算出する。

**別のモデルが必要な理由**: 本番の active は `log_growth` 系 (回収率) で学習しており、
順序は良いが**確率の大きさに意味が無い**。実測 (test 19ヶ月・5,390 レース) では
本命の `win_prob` と実際の勝敗の相関が **0.073** しかない (市場の暗黙確率は 0.354)。
回収率を直接最適化する損失は順序のみを最適化し、値の大きさに確率としての意味を
持たせないためである。

そこで proper scoring rule (`--loss plackett_luce`) で学習したモデルを別に用意し、
**active が選んだ馬に対する確率をそのモデルから取得する**。この確率は実際の勝敗との
相関が 0.267 あり、勝敗を反映している。用途は「買う馬を変えること」ではない (確率モデルに
馬を選ばせると人気馬に偏り、回収率が低下する: 複勝 0.881 < active の 0.893)。
**active の選択は変えず、複勝を買うかどうかのみを判定する。**

実測 (前進検証で作った 4.5 年分の out-of-sample 出力、15,073 点):

    しきい値   買う割合   複勝回収率   95%CI            複勝的中率
    (なし)     100%      0.866      [0.848,0.884]    0.501
    0.30        22%      0.907      [0.887,0.927]    0.744
    0.40        11%      0.931      [0.909,0.955]    0.798

9 fold すべてで基準を上回る (最低 0.861 / 最高 0.969)。**市場価格を固定しても有効**で、
本命が 1.0〜3.0 倍のレース (4,386 件) に限定し、確信度の上位と下位に分けると
0.933 vs 0.845 (差 +0.088) となる。確信度は「人気馬かどうか」の代理指標ではなく、
市場に無い情報を持っている。

なお、単勝には有効でない。単勝のレース選別では、前進検証で信号を確認できなかった
(目的変数をシャッフルした対照が最良になる)。
"""

from __future__ import annotations

import pandas as pd
from sqlalchemy.orm import Session

from ai.inference.predict import predict_race
from ai.model.registry import ModelBundle
from core.logging import get_logger

log = get_logger(__name__)


# ── 画面の用語との対応 ──────────────────────────────────────────────────────
#
# 2026-09-04 に UI の用語を **「確信度」** に一本化した。以前は同じ量を
# 「的中確率」と「確信度」で呼び分けており、**呼び分けの基準が量ではなく出所**
# だったため、連系では同じ値が 2 列に並んでいた。
#
#   画面「確信度」     = その買い目が当たる確率。買う順序を決める値
#                       → API では RecommendationCandidate.confidence
#   画面「確率モデル」  = 同じ量を確率専用モデルが答えたもの
#                       → API では RecommendationCandidate.probability_model_confidence
#
# 2026-09-05 に **API のフィールド名を画面の用語に揃えた**。それまでは
# 画面「確信度」= `prob` / 画面「確率モデル」= `confidence` と**名前が入れ違って
# おり**、コードのみを読むと必ず取り違える状態だった。
#
# 連系では両者が同一 (merge_combination_sources が連系の候補を確率モデルから
# 取得するため) で、画面では「同じ」と表示する。設定の `place_min_hit_prob` /
# `combo_min_hit_prob` はいずれも画面上「確信度の下限」と表示する。
#
# **`ai/` 内部の `BetCandidate.prob` / `CombinationPrediction.prob` は変えていない。**
# いずれもドメインの値で、画面に 2 列で表示するという都合とは無関係のため。名前を
# 揃える範囲は API の応答 (`api/routers/recommendations.py`) までとする。

#: 券種 → 確率モデルのどの確率を「確信度」とするか。
#:
#: **確信度は券種をまたいで同じ意味にする**: 「その買い目が当たる確率」。
#: 単勝なら 1 着になる確率、複勝なら 3 着以内に入る確率、連系なら組合せの的中確率
#: (連系は `merge_combination_sources` が既に確率モデル由来の値を入れている)。
#:
#: 以前は複勝の判定にも **1 着確率** を使用していた。前進検証で有効なことは確認して
#: いたが、「複勝を買うかを 1 着確率で決める」のは意味が通らず、画面に表示しても
#: 読み手が解釈できない。3 着内率に替えても成績は同等 (OOF 14,619 レース、
#: 買う割合 25% で 0.904 → 0.907、10% で 0.925 → 0.930)。
_CONFIDENCE_COLUMN: dict[str, str] = {"単勝": "win_prob", "複勝": "place_prob"}


def pick_confidence(
    prob_bundle: ModelBundle,
    frame: pd.DataFrame,
    horse_id: str,
    session: Session | None = None,
    bet_type: str = "複勝",
) -> float | None:
    """確率モデルから見た「その買い目が当たる確率」。算出できなければ None。

    Args:
        prob_bundle: proper scoring rule で学習したモデル (`loss_type="plackett_luce"`)。
        frame: 1 レース分の feature frame。
        horse_id: **active が選んだ馬**。確率モデル自身の本命ではない。
        session: 履歴 GRU 用。**必ず渡すこと** (None だと履歴が zero に degrade する)。
        bet_type: 単勝なら 1 着確率、複勝 (既定) なら 3 着内率を返す。

    Returns:
        0.0〜1.0 の確率、または算出できないとき None。
    """
    try:
        preds = predict_race(prob_bundle, frame, session=session)
    except Exception as exc:  # noqa: BLE001
        log.warning("confidence model failed: %s", exc)
        return None
    row = preds[preds["horse_id"] == horse_id]
    if row.empty:
        return None
    column = _CONFIDENCE_COLUMN.get(bet_type, "place_prob")
    if column not in row.columns:
        return None
    value = float(row.iloc[0][column])
    return value if 0.0 <= value <= 1.0 else None


def is_place_worth_buying(confidence: float | None, threshold: float) -> bool:
    """複勝を買ってよいか。

    確率を取得できない (確率モデル未設定・推論失敗) ときは **買うと判定する**。
    確信度は買い目を絞り込む機能であり、取得できないときに買わなくなると
    「設定していないのに挙動が変わる」ことになるため。
    """
    if confidence is None:
        return True
    return confidence >= threshold


#: 確信度から点数を算出するときの基準 (券種ごと)。**確信度の大きさが券種で異なる**
#: ため、一つの基準では表せない。単勝の確信度は 1 着確率 (中央値 0.18)、複勝は
#: 3 着内率 (0.5 前後) である。基準は券種ごとの典型値とし、確信度が基準と等しいときに
#: base 点になる。
#:
#: 連系は含めない。連系は 1 組合せを 1 点とし、**何点買うかは的中確率の下限を
#: 超えた買い目の数**で決まる (`DEFAULT_COMBO_MIN_HIT_PROB`)。
CONFIDENCE_REFERENCE: dict[str, float] = {"単勝": 0.25, "複勝": 0.50}

#: 基準の確信度のときに買う点数 (1 点 = 100 円)。
BASE_POINTS = 5

#: 点数の上限。確信度が高くても 1 レースに賭けすぎないように制限する。
MAX_POINTS = 15

#: 確信度に対する反応の強さ。2 = 二乗。
CONFIDENCE_EXPONENT = 2


def points_for_confidence(
    bet_type: str,
    confidence: float | None,
    base_points: int = BASE_POINTS,
) -> int:
    """確信度に応じた点数 (1 点 = 100 円)。

    ``base × (確信度 / 基準)^2`` を 1〜15 点に丸める。実測 (前進検証 9 fold・
    OOF 14,700 レース):

    **複勝** (基準 0.50 = 3 着以内に入る確率が半々) では有効。

        定額 5 点          0.875   3.80 点/レース
        段階 x1/x2/x3      0.882   8.87 点/レース   ← 旧実装
        連続 (p/0.5)^2     0.891   5.42 点/レース   ← 現在の実装

    5 年すべてでプラス (+0.037 / +0.007 / +0.019 / +0.008 / +0.016)。

    **単勝** (基準 0.25) ではほとんど効果がないが、悪影響もない。

        定額 5 点              0.8438   5.00 点/レース   fold 0.767〜0.955
        連続 (p/0.25)^2        0.8483   4.66 点/レース   fold 0.776〜0.913

    回収率の差 +0.005 は誤差の範囲で、確信度と回収率の相関も −0.005 しかない
    (的中率は 6% → 37% と変わるのに回収率は変わらず、市場が正しく値付けしている
    ことを示している)。それでも同じ式を使用するのは、**券種ごとに賭け金の決め方を
    変える理由が無い**ことに加え、fold ごとのばらつきが小さくなるため。

    確信度を取得できないとき (確率モデル未設定・推論失敗) は基準の点数とする。
    取得できないときに賭け金が変わると、挙動を予測できないため。
    """
    reference = CONFIDENCE_REFERENCE.get(bet_type)
    if reference is None or confidence is None:
        return base_points
    raw = round(base_points * (confidence / reference) ** CONFIDENCE_EXPONENT)
    return max(1, min(MAX_POINTS, int(raw)))
