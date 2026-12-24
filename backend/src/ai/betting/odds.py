"""Race-level odds dictionaries used by predict / simulation / evaluate.

Entry point is :func:`compute_race_odds_with_sources` which merges three
sources (live odds → past payouts → tansho-implied) into a single
``{bet_type: {combo: odds}}`` dict alongside per-combo source markers.
"""

from __future__ import annotations

import json
from itertools import combinations, permutations

import numpy as np
from sqlalchemy import select
from sqlalchemy.orm import Session

from ai.core.probabilities import (
    compute_all_combination_probs,
    compute_analytical_combo_probs,
)
from core.bet_types import normalize_combo
from db.models.entry import Entry
from db.models.payout import Payout
from db.models.race import Race
from db.odds_db import load_race_odds

# odds.db に格納される、券種ではないマーカー（オッズが無いレースの sentinel）。scraped 層では無視する。
_ODDS_SENTINEL_PREFIX = "__"

# SELECTION（EV 計算）に使用してよい confirmed 券種。単勝の entries.odds_win は
# 締切オッズで、レース前に確定するため安全。複勝(payout_place)・連系(payouts)は
# **レース後の払戻** に由来し、締切時点では知り得ないため、選択用の EV に混ぜると
# look-ahead リークになる（過去の backtest で入着馬や的中 combo の実払戻が EV に反映
# され、的中率・ROI が実態と異なる値になる）。
# 複勝・連系は scraped(odds.db, pre-race) → implied(PL) で補い、payout 由来は決済専用とする。
_PRE_RACE_CONFIRMED_BET_TYPES = frozenset({"単勝"})


#: payouts の combo 表記 (``10 - 14``) を買い目側の表記 (``10-14``) に揃える。
#: 実装は core.bet_types に一本化している (決済側も同じ関数を使用する)。
_normalize_combo = normalize_combo


def compute_past_race_odds(
    session: Session,
    race_id: str,
) -> dict[str, dict[str, float]]:
    """過去レースの確定オッズを返す（取得できた combo のみ）。

    - 単勝: entries.odds_win から全馬の確定オッズ（締切時オッズ）
    - 複勝: races.payout_place JSON の 1〜3 着馬のみ payout/100 = 確定オッズ
    - 連系（馬連/ワイド/馬単/三連複/三連単）: payouts テーブルの amount/100 のみ（的中 combo のみ）

    取得不能な combo（複勝の 4 着以下、連系の外れ）は dict に含めない。
    呼び出し側は dict に無い combo を est_odds=None として扱うこと。

    Args:
        session: SQLAlchemy Session.
        race_id: 対象レースの race_id。

    Returns:
        {bet_type: {combo: odds}} 形式の 2 段ネスト dict。
        compute_race_odds_with_sources と同じ構造。
    """
    result: dict[str, dict[str, float]] = {}

    # ── 単勝: entries.odds_win から全馬 ─────────────────────────────────────
    entry_rows = session.execute(
        select(Entry.post_position, Entry.odds_win)
        .where(Entry.race_id == race_id)
        .where(Entry.odds_win.is_not(None))
        .where(Entry.post_position.is_not(None))
    ).all()

    if entry_rows:
        result["単勝"] = {
            str(row.post_position): row.odds_win
            for row in entry_rows
        }

    # ── 複勝: races.payout_place JSON の 1〜3 着馬 ─────────────────────────
    race_row = session.execute(
        select(Race.payout_place)
        .where(Race.race_id == race_id)
    ).first()

    if race_row is not None and race_row.payout_place is not None:
        try:
            # payout_place は {"1": 110, "2": 160, "3": 150} 形式の JSON 文字列
            payout_place_map: dict[str, int] = json.loads(race_row.payout_place)
        except (json.JSONDecodeError, TypeError):
            payout_place_map = {}

        if payout_place_map:
            # finish_position ごとの post_position を取得する
            # payout_place_map のキーは finish_position（着順）
            finish_positions = [int(k) for k in payout_place_map if k.isdigit()]
            if finish_positions:
                place_entry_rows = session.execute(
                    select(Entry.post_position, Entry.finish_position)
                    .where(Entry.race_id == race_id)
                    .where(Entry.finish_position.in_(finish_positions))
                    .where(Entry.post_position.is_not(None))
                ).all()

                finish_to_post = {
                    row.finish_position: row.post_position
                    for row in place_entry_rows
                }

                fuku_odds: dict[str, float] = {}
                for finish_pos_str, amount in payout_place_map.items():
                    if not finish_pos_str.isdigit():
                        continue
                    finish_pos = int(finish_pos_str)
                    post_pos = finish_to_post.get(finish_pos)
                    if post_pos is not None and amount is not None:
                        fuku_odds[str(post_pos)] = amount / 100.0

                if fuku_odds:
                    result["複勝"] = fuku_odds

    # ── 連系: payouts テーブルから的中 combo のみ ─────────────────────────
    payout_rows = session.execute(
        select(Payout.bet_type, Payout.combo, Payout.amount)
        .where(Payout.race_id == race_id)
        .where(Payout.amount.is_not(None))
    ).all()

    for row in payout_rows:
        if row.bet_type in ("単勝", "複勝"):
            # 単勝・複勝は上で処理済み（payouts の単勝/複勝も登録すると重複するが、
            # payouts テーブルの方が着順 1 位の確定値のため、上書きしても問題はない）
            continue
        if row.bet_type not in result:
            result[row.bet_type] = {}
        # 連系の combo は payouts テーブルでは "10 - 14" のように空白を含むが、
        # predict 側は "10-14" を生成するため、空白を除去して揃える。
        result[row.bet_type][_normalize_combo(row.combo)] = row.amount / 100.0

    return result


# ---------------------------------------------------------------------------
# Tansho-implied combination odds (Plackett-Luce)
#
# 単勝オッズ → 暗黙勝率 → Plackett-Luce score → 各券種の確率 → 控除率込みオッズ。
# 過去レースで連系オッズが取得できない場合（外れた combo は payouts に記録されない）に、
# 全体平均より精度の高い「市場を基準とする推定オッズ」として使用する。
# ---------------------------------------------------------------------------

# JRA 公式の券種別控除率（払戻率は 1 - takeout）
_JRA_TAKEOUT_RATES: dict[str, float] = {
    "単勝": 0.20,
    "複勝": 0.20,
    "枠連": 0.225,
    "馬連": 0.225,
    "ワイド": 0.225,
    "馬単": 0.25,
    "三連複": 0.25,
    "三連単": 0.275,
}


def tansho_to_pl_scores(
    odds_win_by_post: dict[str, float],
) -> tuple[list[str], np.ndarray]:
    """単勝オッズから Plackett-Luce score を導出する。

    手順:
      1. raw_p_i = 1 / odds_i  （オッズが示す暗黙勝率。overround を含む）
      2. normalized_p_i = raw_p_i / Σ raw_p_j  （overround を補正し、合計が 1 になるよう正規化）
      3. score_i = log(normalized_p_i)  （PL の勝率は softmax(score) のため、log で逆算）

    Args:
        odds_win_by_post: {post_position(str): 単勝オッズ(float)}.
            odds が None や 0 以下のエントリは除外される。

    Returns:
        (post_positions, scores):
          - post_positions: post_position 昇順のリスト（数値順）。
          - scores: 同順の np.ndarray (n,)。

    Raises:
        ValueError: 有効なエントリが 0 件のとき。
    """
    valid_items: list[tuple[str, float]] = []
    for post, odds in odds_win_by_post.items():
        if odds is None or odds <= 0:
            continue
        valid_items.append((post, float(odds)))

    if not valid_items:
        raise ValueError("有効な単勝オッズが 0 件です")

    # post_position は文字列のため、int に変換して数値順にソートする
    # （文字列順では "10" が "2" より前になる）。
    valid_items.sort(key=lambda x: int(x[0]))
    post_positions = [p for p, _ in valid_items]

    raw_p = np.array([1.0 / o for _, o in valid_items])
    normalized_p = raw_p / raw_p.sum()
    scores = np.log(normalized_p)
    return post_positions, scores


def compute_implied_combo_odds_from_tansho(
    odds_win_by_post: dict[str, float],
    n_samples: int = 10_000,
    rng: np.random.Generator | None = None,
    use_analytical: bool = True,
) -> dict[str, dict[str, float]]:
    """単勝オッズから連系券種のオッズを Plackett-Luce で推定する。

    過去レースで確定オッズを取得できない combo を補完するための
    「市場を基準とする推定オッズ」を返す。控除率を含む実オッズの近似値:

      fair_odds  = 1 / P(combo)
      est_odds   = max(1.0, fair_odds × (1 - takeout))   # JRA 最低払戻 100 円

    Returns:
        {bet_type: {combo_str: odds, ...}, ...} の 2 段ネスト dict。
        bet_type と combo 形式は compute_past_race_odds と一致:
          - 複勝:         "3"     (post_position のみ; top-3 入着確率の逆数)
          - 馬連 / ワイド: "3-7"  (post_position 昇順)
          - 馬単:         "3→7"  (1着→2着)
          - 三連複:       "3-5-7" (post_position 昇順)
          - 三連単:       "3→5→7" (1着→2着→3着)

    Args:
        odds_win_by_post: 全馬の単勝オッズ。
        n_samples: MC サンプル数 (use_analytical=False のときのみ意味を持つ)。
        rng: numpy Generator (use_analytical=False のときのみ)。
        use_analytical: True (デフォルト) で閉じた解析式を使用する。MC の
            サンプル数が有限であることによる量子化（10K samples では低確率 combo が
            1/10000, 2/10000... の離散値しか取れない）は発生しない。
            False で従来の MC を使用する。

    Raises:
        ValueError: 有効なエントリが 2 件未満のとき（連系の組合せを作れない）。
    """
    posts, scores = tansho_to_pl_scores(odds_win_by_post)
    n = len(posts)
    if n < 2:
        raise ValueError("連系オッズ推定には 2 頭以上の単勝オッズが必要です")

    if use_analytical:
        probs = compute_analytical_combo_probs(scores)
    else:
        probs = compute_all_combination_probs(
            scores, k=3, n_samples=n_samples, rng=rng
        )

    def _to_odds(prob: float, takeout: float) -> float | None:
        """fair odds × (1-takeout) を返し、JRA の最低払戻である 1.0 倍を下限とする。"""
        if prob <= 0:
            return None
        est = (1.0 / prob) * (1.0 - takeout)
        return max(1.0, est)

    result: dict[str, dict[str, float]] = {}

    # ── 複勝: place ベクトル (n,), P(horse i in top-3) ─────────────────────
    place_vec = probs.get("place")
    if place_vec is not None:
        fukusho: dict[str, float] = {}
        takeout = _JRA_TAKEOUT_RATES["複勝"]
        for i in range(n):
            prob = float(place_vec[i])
            est = _to_odds(prob, takeout)
            if est is None:
                continue
            fukusho[str(int(posts[i]))] = est
        if fukusho:
            result["複勝"] = fukusho

    # ── 馬連: pair_matrix (n, n) 対称, P({i, j}) ────────────────────────────
    pair_matrix = probs.get("pair")
    if pair_matrix is not None:
        umaren: dict[str, float] = {}
        takeout = _JRA_TAKEOUT_RATES["馬連"]
        for i, j in combinations(range(n), 2):
            prob = float(pair_matrix[i, j])
            est = _to_odds(prob, takeout)
            if est is None:
                continue
            pp_i, pp_j = int(posts[i]), int(posts[j])
            pp_lo, pp_hi = (pp_i, pp_j) if pp_i <= pp_j else (pp_j, pp_i)
            umaren[f"{pp_lo}-{pp_hi}"] = est
        if umaren:
            result["馬連"] = umaren

        # ── ワイド: P(both in top-3, unordered) ─────────────────────────────
        # ワイドの確率は「両馬 i,j が top-3 に含まれる」確率。PL モンテカルロの samples
        # から直接計算したいが、compute_all_combination_probs は samples を返さない。
        # place 確率の組み合わせからは近似できないため、ここでは
        # 三連複 (triple) の周辺化で正確に算出する。
        triple_dict: dict[frozenset, float] = probs.get("triple", {})
        if triple_dict:
            wide: dict[str, float] = {}
            takeout_wide = _JRA_TAKEOUT_RATES["ワイド"]
            for i, j in combinations(range(n), 2):
                # P({i,j} ⊂ top-3) = Σ_{k ∉ {i,j}} P({i,j,k} 三連複)
                prob = sum(
                    triple_dict.get(frozenset({i, j, k}), 0.0)
                    for k in range(n) if k != i and k != j
                )
                est = _to_odds(prob, takeout_wide)
                if est is None:
                    continue
                pp_i, pp_j = int(posts[i]), int(posts[j])
                pp_lo, pp_hi = (pp_i, pp_j) if pp_i <= pp_j else (pp_j, pp_i)
                wide[f"{pp_lo}-{pp_hi}"] = est
            if wide:
                result["ワイド"] = wide

    # ── 馬単: ordered_pair_matrix (n, n), P(i 1着 ∩ j 2着) ───────────────
    ordered_pair = probs.get("ordered_pair")
    if ordered_pair is not None:
        umatan: dict[str, float] = {}
        takeout = _JRA_TAKEOUT_RATES["馬単"]
        for i, j in permutations(range(n), 2):
            prob = float(ordered_pair[i, j])
            est = _to_odds(prob, takeout)
            if est is None:
                continue
            umatan[f"{int(posts[i])}→{int(posts[j])}"] = est
        if umatan:
            result["馬単"] = umatan

    # ── 三連複: triple_dict, P({i,j,k}) unordered ─────────────────────────
    triple_dict = probs.get("triple", {})
    if triple_dict:
        sanrenpuku: dict[str, float] = {}
        takeout = _JRA_TAKEOUT_RATES["三連複"]
        for i, j, k in combinations(range(n), 3):
            prob = float(triple_dict.get(frozenset({i, j, k}), 0.0))
            est = _to_odds(prob, takeout)
            if est is None:
                continue
            pps = sorted([int(posts[i]), int(posts[j]), int(posts[k])])
            sanrenpuku[f"{pps[0]}-{pps[1]}-{pps[2]}"] = est
        if sanrenpuku:
            result["三連複"] = sanrenpuku

    # ── 三連単: ordered_triple (n, n, n), P(i→j→k) ─────────────────────
    ordered_triple = probs.get("ordered_triple")
    if ordered_triple is not None:
        sanrentan: dict[str, float] = {}
        takeout = _JRA_TAKEOUT_RATES["三連単"]
        for i, j, k in permutations(range(n), 3):
            prob = float(ordered_triple[i, j, k])
            est = _to_odds(prob, takeout)
            if est is None:
                continue
            sanrentan[f"{int(posts[i])}→{int(posts[j])}→{int(posts[k])}"] = est
        if sanrentan:
            result["三連単"] = sanrentan

    return result


def _scraped_combo_odds(
    odds_session: Session,
    race_id: str,
) -> dict[str, dict[str, float]]:
    """odds.db の実オッズを {bet_type: {combo: odds}} に変換する。

    格納値は ``[v1, v2, popularity]``。オッズが単一の券種は v1、幅で示される券種
    （複勝/ワイド）は下限の v1 を採用する（選択用の EV を過大評価しないため）。
    ``__none__`` 等の sentinel bet_type は除外する。
    """
    raw = load_race_odds(odds_session, race_id)
    result: dict[str, dict[str, float]] = {}
    for bet_type, combos in raw.items():
        if bet_type.startswith(_ODDS_SENTINEL_PREFIX):
            continue
        result[bet_type] = {
            combo: float(vals[0])
            for combo, vals in combos.items()
            if vals and vals[0] is not None
        }
    return result


def compute_race_odds_with_sources(
    session: Session,
    race_id: str,
    n_samples: int = 10_000,
    odds_session: Session | None = None,
) -> tuple[dict[str, dict[str, float]], dict[str, dict[str, str]]]:
    """確定オッズ、実オッズ、単勝由来の推定オッズを統合して返す。レースの時期を問わず使用できる。

    SELECTION 用のため、pre-race オッズのみで構成する（look-ahead 防止）。優先順位:
      1. 単勝 entries.odds_win（締切オッズ。pre-race のみ）         → "confirmed"
      2. odds.db に取り込み済みの全 combo の実オッズ（あれば）     → "scraped"
      3. 残りの combo は単勝由来 Plackett-Luce 推定で補完          → "implied"
    複勝(payout_place)・連系(payouts) の払戻由来オッズはレース後の情報のため、
    ここには含めない（決済は compute_past_race_odds を直接使用する）。

    odds と source は同一構造の 2 段ネスト dict で返す。

    Args:
        session: keiba.db セッション。
        race_id: 対象レース。
        n_samples: PL 推定の MC サンプル数（解析式モードでは未使用）。
        odds_session: odds.db セッション。渡すと scraped 層（実オッズ）で
            未確定 combo を補完する。None なら従来どおり confirmed→implied のみ。

    Returns:
        odds:    {bet_type: {combo: odds}}
        sources: {bet_type: {combo: "confirmed" | "scraped" | "implied"}}

    odds が空（単勝も取得できない）の場合は ({}, {}) を返す。
    """
    # Step 1: 過去レースの確定オッズ。ただし SELECTION に含めてよいのは pre-race
    # （締切時点で知り得る）オッズである単勝(odds_win)のみ。複勝/連系の払戻由来は
    # look-ahead リークになるため除外し、scraped → implied で補う（決済は別途
    # compute_past_race_odds を直接使用する）。
    confirmed = {
        bt: combos
        for bt, combos in compute_past_race_odds(session, race_id).items()
        if bt in _PRE_RACE_CONFIRMED_BET_TYPES
    }

    # confirmed 由来の combo に "confirmed" マーカーを付与
    sources: dict[str, dict[str, str]] = {
        bt: {c: "confirmed" for c in combos}
        for bt, combos in confirmed.items()
    }

    # Step 2: odds.db に実オッズがあれば未確定 combo を補完する（implied より優先）
    if odds_session is not None:
        scraped = _scraped_combo_odds(odds_session, race_id)
        for bet_type, combos in scraped.items():
            confirmed.setdefault(bet_type, {})
            sources.setdefault(bet_type, {})
            for combo, odds in combos.items():
                if combo not in confirmed[bet_type]:
                    confirmed[bet_type][combo] = odds
                    sources[bet_type][combo] = "scraped"

    # Step 3: 単勝オッズから連系券種の推定オッズを生成
    tansho_odds = confirmed.get("単勝", {})
    if not tansho_odds:
        # confirmed に "単勝" が無い場合（live で連系のみ取得済み等）は、
        # entries.odds_win から直接取得する
        entry_rows = session.execute(
            select(Entry.post_position, Entry.odds_win)
            .where(Entry.race_id == race_id)
            .where(Entry.odds_win.is_not(None))
            .where(Entry.post_position.is_not(None))
        ).all()
        tansho_odds = {
            str(row.post_position): row.odds_win for row in entry_rows
        }

    if len(tansho_odds) < 2:
        return confirmed, sources

    try:
        implied = compute_implied_combo_odds_from_tansho(
            tansho_odds, n_samples=n_samples
        )
    except ValueError:
        return confirmed, sources

    # 未確定 combo のみを補完し、source も同時に記録する
    for bet_type, combos in implied.items():
        if bet_type not in confirmed:
            confirmed[bet_type] = {}
            sources[bet_type] = {}
        for combo, odds in combos.items():
            if combo not in confirmed[bet_type]:
                confirmed[bet_type][combo] = odds
                sources[bet_type][combo] = "implied"

    return confirmed, sources
