"""Centralized bet-type string constants.

予測 / シミュレーション / calibration / API / UI 設定が同じ馬券種文字列を
別々にハードコードしていたため、このモジュールを単一の出典 (single source of
truth) としてまとめる。schemas.py の `BetType = Literal[...]` は PEP 586 上、
文字列リテラルを直接書く必要があり、変数参照に置き換えられない (schemas.py のみ
二重定義が残る)。
"""

from __future__ import annotations

# predict_race_with_combinations が返す bet_type キーの集合。枠連は払戻には
# 出現するが、当 AI の組合せ予測の対象外のため含めない。
COMBINATION_BET_TYPES: tuple[str, ...] = (
    "単勝",
    "複勝",
    "馬連",
    "ワイド",
    "馬単",
    "三連複",
    "三連単",
)

# 連系のみ (combo calibrator の学習・診断で使用する)
RENKEI_BET_TYPES: tuple[str, ...] = (
    "馬連",
    "ワイド",
    "馬単",
    "三連複",
    "三連単",
)

def supported_bet_types(bet_types: object) -> list[str]:
    """予測できる馬券種のみに絞り込む。

    **枠連は当 AI の予測対象外**（`COMBINATION_BET_TYPES` に無い）。払戻・オッズは
    取得しているため DB や設定に文字列として現れる可能性はあるが、買い目候補は 1 件も
    生成されない。設定に残っていると「選べるのに何も起きない」選択肢になるため、
    読み込み時にここで除外する。

    Args:
        bet_types: 設定から読み込んだ値 (list 以外・None も想定)。

    Returns:
        COMBINATION_BET_TYPES に含まれるもののみを元の順序で返す。空になった場合は
        DEFAULT_ENABLED_BET_TYPES にフォールバックする (何も買えない設定になるのを
        防ぐため)。
    """
    if not isinstance(bet_types, (list, tuple)):
        return list(DEFAULT_ENABLED_BET_TYPES)
    kept = [b for b in bet_types if b in COMBINATION_BET_TYPES]
    return kept or list(DEFAULT_ENABLED_BET_TYPES)


# UI のデフォルト有効馬券種 (settings.json 初期値 + 未設定時のフォールバック)
DEFAULT_ENABLED_BET_TYPES: tuple[str, ...] = (
    "単勝",
    "複勝",
    "ワイド",
    "馬連",
)


#: 連系を買う **的中確率の下限** (券種ごと)。**連系の買い目はこの値のみで決まる。**
#: 下限を超えた買い目をすべて買うため、買う点数がレースごとに変わる。
#:
#: 券種で値が異なるのは的中確率の桁が違うため (ワイドの本命は 21% 前後、三連単は
#: 1.5% 前後)。値は OOF 14,697 レースの券種別中央値の 1.25 倍。
#:
#: 実測 (前進検証 9 fold・2019-10〜2024-10・連系のみ・1 点 100 円・上限なし):
#:
#:   下限 0.75x   0.872   7.29 点/レース   fold 0.772〜0.942
#:   下限 1.0x    0.864   5.47 点/レース   fold 0.784〜0.961
#:   **下限 1.25x  0.867   4.23 点/レース   fold 0.798〜0.979**  ← 採用
#:   下限 1.5x    0.841   3.35 点/レース
#:   下限 2.0x    0.853   2.24 点/レース
#:   下限 3.0x    0.862   1.16 点/レース
#:
#: **下限をどの値にしても 0.84〜0.87 で頭打ち**のため、1.25 倍を選んだ理由は回収率
#: ではなく「同じ成績を最も少ない点数で得られる」こと。なお、券種ごとに上位 2 点で
#: 打ち切る旧実装は 0.887 (3.19 点/レース) で **採用した設定より 0.02 高い** が、
#: 「券種ごとに何点まで」という固定の上限は使用しない方針とした (ワイドが有効な
#: レースや三連単が有効なレースの買い目まで、一律の点数で切り捨ててしまうため)。
#:
#: 注意: この定数は評価に使用したものと同じ OOF から算出している (分布の中央値を
#: 目安にしたもので ROI の最適化はしていないが、完全な out-of-sample ではない)。
DEFAULT_COMBO_MIN_HIT_PROB: dict[str, float] = {
    "馬連": 0.075,
    "ワイド": 0.260,
    "馬単": 0.025,
    "三連複": 0.024,
    "三連単": 0.019,
}


def normalize_combo(combo: str) -> str:
    """払戻テーブルの combo 表記を、推論・買い目側の表記に揃える。

    netkeiba の払戻 HTML から入る combo は ``10 - 14`` / ``14 → 10`` と
    **区切りの前後に空白**が入る。一方、`predict_race_with_combinations` が
    生成する買い目は空白なし (``10-14`` / ``14→10``) で、`bet_records.combo` にも
    そのまま入る。**単純な文字列比較では連系が 1 件も一致しない**ため、
    照合する側は必ずこの関数を通す。

    通さない場合、決済 (`services.bet_settlement`) が連系をすべて外れとして確定し、
    答え合わせ・収支が誤った値になる。空白をすべて除去すれば両者の表記は一致する。
    """
    return "".join(combo.split())
