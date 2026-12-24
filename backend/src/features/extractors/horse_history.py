"""Horse historical performance features.

All aggregations are strictly before before_date to prevent target leakage.

Two implementations:

  compute_horse_history          — per-horse SQL query (1 query per call). Used
                                   for one-off inference (build_inference_frame).

  HorseHistoryCache + compute_horse_history_from_cache
                                 — preload-all-once then per-call pandas slice.
                                   Used by build_training_frame to eliminate the
                                   N+1 SQL pattern (the bulk pre-load is one
                                   query for the entire training run).
"""

from __future__ import annotations

import math
import statistics
from dataclasses import dataclass
from datetime import date

import pandas as pd
from sqlalchemy import select
from sqlalchemy.orm import Session

from db.models.entry import Entry
from db.models.race import Race

# ---------------------------------------------------------------------------
# Race class weight — レース格を 1-8 の整数 weight に変換する
# ---------------------------------------------------------------------------
# 格の高いレースほど weight が大きい。重み付き平均に使用する。
# G1 が最も大きく、新馬 / 未勝利が最も小さい。

_RACE_CLASS_WEIGHTS: dict[str, int] = {
    "G1": 8,
    "GI": 8,
    "G2": 7,
    "GII": 7,
    "G3": 6,
    "GIII": 6,
    "Listed": 5,
    "L": 5,
    "OP": 5,
    "オープン": 5,
    "3勝クラス": 4,
    "2勝クラス": 3,
    "1勝クラス": 2,
    "未勝利": 1,
    "新馬": 1,
}

# G1 / G2 / G3 (グレード戦) を判定する set。high_class_* 特徴量で使用する。
_HIGH_CLASS_SET: frozenset[str] = frozenset(
    ["G1", "GI", "G2", "GII", "G3", "GIII"]
)


def race_class_weight(race_class: str | None) -> int:
    """race_class 文字列 → 1-8 の整数 weight。未知の文字列は 1 とする。"""
    if race_class is None:
        return 1
    return _RACE_CLASS_WEIGHTS.get(race_class, 1)


def is_high_class(race_class: str | None) -> bool:
    """G1 / G2 / G3 のいずれかなら True。Listed や OP は False。"""
    return race_class in _HIGH_CLASS_SET if race_class is not None else False


# ---------------------------------------------------------------------------
# Margin / passing parsers — netkeiba 着差・通過順位文字列を float / int に変換
# ---------------------------------------------------------------------------
# `entries.margin` は前着馬との差を馬身単位で表す文字列:
#   ハナ / アタマ / クビ        — 1 馬身未満 (head / nose / neck)
#   1/2, 3/4                    — 分数のみ
#   1.1/4, 2.3/4 など           — 整数 + 分数
#   1, 2, 3, ..., 10           — 整数馬身
#   大 / 大差                    — 10 馬身超 (控えめに 10 として保存)
#   同着                         — 0 馬身 (dead heat)
#   3+ハナ など                  — ごくまれ (~0.001%)。None として無視する

_MARGIN_LITERAL: dict[str, float] = {
    "ハナ": 0.05,
    "アタマ": 0.10,
    "クビ": 0.15,
    "同着": 0.0,
    "大": 12.0,
    "大差": 12.0,
}


def parse_margin(s: str | None) -> float | None:
    """着差文字列を馬身単位の float に変換する。

    Returns None for unparseable / empty / None / NaN inputs.
    勝ち馬には前着馬がおらず、着差は通常 None なので、呼び出し側で 0.0 に補完する。
    """
    if s is None:
        return None
    # pandas は string 列の None を float NaN に変換するため、型も確認する
    if not isinstance(s, str):
        return None
    s = s.strip()
    if not s:
        return None
    if s in _MARGIN_LITERAL:
        return _MARGIN_LITERAL[s]
    if "/" in s:
        try:
            if "." in s:
                # "1.1/4" → 1 + 1/4
                int_str, frac_str = s.split(".", 1)
                num_str, den_str = frac_str.split("/", 1)
                return float(int_str) + float(num_str) / float(den_str)
            num_str, den_str = s.split("/", 1)
            return float(num_str) / float(den_str)
        except (ValueError, ZeroDivisionError):
            return None
    try:
        return float(s)
    except ValueError:
        return None


def parse_passing(s: str | None) -> list[int] | None:
    """通過順位文字列 (例 "11-12-11-10") を int リストに変換する。

    Returns None for invalid / empty / None / NaN inputs.
    """
    if s is None:
        return None
    if not isinstance(s, str):
        return None
    s = s.strip()
    if not s:
        return None
    try:
        return [int(p) for p in s.split("-") if p]
    except ValueError:
        return None


def _passing_std(positions: list[int] | None) -> float:
    """通過順位 list の標準偏差 (population std)。len < 2 のとき NaN。"""
    if not positions or len(positions) < 2:
        return math.nan
    return float(statistics.pstdev(positions))


def _clip01(x: float) -> float:
    """[0, 1] にクリップする。passing 位置 / 頭数の異常値 (>1 や負) への対策。"""
    return min(max(x, 0.0), 1.0)


# 馬の過去成績として builder に渡すキー。**定義はここに一元化する。**
#
# 同じキーを返す実装には、SQL から算出する版 (compute_horse_history)、一括で読み込んだ
# DataFrame から算出する版 (compute_horse_history_from_cache)、履歴 0 件の版
# (_empty_horse_history) の 3 つがある。値の算出方法は異なってよいが、
# **キーが一致しないと学習と推論で列がずれる**。以前は 3 箇所に同じキー列を
# 書いていた。キーの一致は test_features_horse_history.py で検証している。
HORSE_HISTORY_KEYS: tuple[str, ...] = (
    "recent_avg_finish",
    "recent_n_starts",
    "starts_same_distance",
    "starts_same_course",
    "recent_avg_agari_3f",
    "recent_avg_agari_rel",
    "recent_avg_agari_rank_pct",
    "recent_avg_time_rel",
    "days_since_last_race",
    "wins_same_course",
    "horse_course_place_rate",
    "recent_finish_1",
    "recent_finish_2",
    "recent_finish_3",
    "recent_avg_class_weight",
    "high_class_starts",
    "high_class_places",
    "recent_avg_margin",
    "recent_avg_finish_time_norm",
    "recent_best_margin_in_top3",
    "recent_avg_position_change",
    "recent_passing_volatility",
    "recent_early_position_ratio",
    "recent_late_position_ratio",
    "recent_best_agari_3f",
    "last_class_weight",
    "last_weight_carried",
)

# 履歴が 1 件もないときに 0 を返すキー (件数を表すもの)。残りは NaN。
_COUNT_KEYS: frozenset[str] = frozenset((
    "recent_n_starts",
    "starts_same_distance",
    "starts_same_course",
    "wins_same_course",
    "high_class_starts",
    "high_class_places",
))


def _empty_horse_history() -> dict[str, float | int | None]:
    """履歴 0 件のときの返却値。SQL 版と cache 版が同じ値を返すよう一元化している。"""
    return {k: (0 if k in _COUNT_KEYS else math.nan) for k in HORSE_HISTORY_KEYS}


def compute_horse_history(
    session: Session,
    horse_id: str,
    before_date: date,
    distance: int | None = None,
    course: str | None = None,
    n_recent: int = 5,
) -> dict[str, float | int | None]:
    """Compute horse performance aggregates using only races strictly before before_date.

    Returns a dict with NaN values for horses with no prior history; downstream
    consumers treat NaN as "no prior history".

    Returned keys:
        recent_avg_finish, recent_n_starts, starts_same_distance,
        starts_same_course, wins_same_course, horse_course_place_rate,
        recent_avg_agari_3f, days_since_last_race,
        recent_finish_1, recent_finish_2, recent_finish_3,
        recent_avg_class_weight, high_class_starts, high_class_places,
        recent_avg_margin, recent_avg_finish_time_norm,
        recent_best_margin_in_top3, recent_avg_position_change,
        recent_passing_volatility.

    horse_course_place_rate is the share of finishes <= 3 at the given course
    (NaN when course is None or starts_same_course == 0). It is consumed by
    builder.py to compute `course_place_rate_vs_field` and is not itself part
    of FEATURE_COLUMNS.

    Race-level (Q4) keys:
      recent_avg_class_weight  — 直近 n_recent 戦の race_class を 1-8 の weight
                                 に変換した値の平均。出走経験のレベルを示す指標。
                                 履歴 0 件のとき NaN。
      high_class_starts        — G1/G2/G3 のいずれかへの出走回数 (過去の全戦績)。
      high_class_places        — G1/G2/G3 で finish_position ≤ 3 だった回数。

    Phase B keys (margin / finish_time / passing 由来):
      recent_avg_margin             — 直近 n_recent 戦の着差 (馬身) の平均。
                                      勝ち馬は 0 として扱う。すべて None なら NaN。
      recent_avg_finish_time_norm   — 直近 n_recent 戦の finish_time/distance
                                      (秒/m) の平均。距離で正規化した速度指標。
      recent_best_margin_in_top3    — 直近 n_recent 戦のうち 3 着以内に入った
                                      ときの最小着差 (馬身)。3 着以内がなければ NaN。
      recent_avg_position_change    — 直近 n_recent 戦の (last passing - finish)
                                      の平均。正なら追い込み、負なら失速。
      recent_passing_volatility     — 直近 n_recent 戦の通過順位 std の平均。
                                      レース内の位置の変動を示す指標。
    """
    before_str = before_date.isoformat()

    stmt = (
        select(Entry, Race)
        .join(Race, Entry.race_id == Race.race_id)
        .where(Entry.horse_id == horse_id)
        .where(Race.date < before_str)
        .order_by(Race.date.desc())
    )
    rows = session.execute(stmt).all()

    nan = math.nan

    if not rows:
        return _empty_horse_history()

    recent_rows = rows[:n_recent]
    finish_positions = [
        r.Entry.finish_position
        for r in recent_rows
        if r.Entry.finish_position is not None
    ]

    recent_avg_finish = (
        sum(finish_positions) / len(finish_positions) if finish_positions else nan
    )

    starts_same_distance = (
        sum(1 for r in rows if distance is not None and r.Race.distance == distance)
        if distance is not None
        else 0
    )
    starts_same_course = (
        sum(1 for r in rows if course is not None and r.Race.course == course)
        if course is not None
        else 0
    )

    # PR-C: average agari_3f over last n_recent starts (skip None values)
    agari_values = [
        r.Entry.agari_3f
        for r in recent_rows
        if r.Entry.agari_3f is not None
    ]
    recent_avg_agari_3f = sum(agari_values) / len(agari_values) if agari_values else nan

    # レース内の相対指標。**cache 版と同じ値を返さないと、学習 (cache 経路) と
    # 推論 (この SQL 経路) で特徴量が変わる。** 履歴 GRU で同種の不具合が発生し、
    # 単勝回収率が 0.912 から 0.823 に低下したことがあるため、必ず両経路の値をそろえる。
    #
    # 各過去走について「そのレースの完走馬全体」の平均が必要なため、レースごとに
    # クエリを発行せず、対象レースの race_id をまとめて 1 クエリで取得する。
    past_race_ids = [r.Entry.race_id for r in recent_rows]
    field_rows = (
        session.execute(
            select(Entry.race_id, Entry.agari_3f, Entry.finish_time)
            .where(Entry.race_id.in_(past_race_ids))
        ).all()
        if past_race_ids
        else []
    )
    field = pd.DataFrame(field_rows, columns=["race_id", "agari_3f", "finish_time"])
    agari_rels: list[float] = []
    rank_pcts: list[float] = []
    time_rels: list[float] = []
    for r in recent_rows:
        same = field[field["race_id"] == r.Entry.race_id]
        a, ft = r.Entry.agari_3f, r.Entry.finish_time
        agari_field = same["agari_3f"].dropna()
        if a is not None and not agari_field.empty:
            agari_rels.append(float(a) - float(agari_field.mean()))
            # pandas の rank(pct=True, method="average") と**同じ規約にそろえる**。
            # pandas の順位は 1 始まりなので、最速でも値は 0 ではなく 1/n になる。
            # 0 始まりで計算すると全体が 0.5/n ずれ、学習 (cache 経路) と推論
            # (この SQL 経路) で特徴量の分布が変わる。
            n_less = float((agari_field < a).sum())
            n_tie = float((agari_field == a).sum())
            rank_pcts.append((n_less + (n_tie + 1.0) / 2.0) / float(len(agari_field)))
        time_field = same["finish_time"].dropna()
        if ft is not None and not time_field.empty:
            time_rels.append(float(ft) - float(time_field.mean()))

    recent_avg_agari_rel = sum(agari_rels) / len(agari_rels) if agari_rels else nan
    recent_avg_agari_rank_pct = sum(rank_pcts) / len(rank_pcts) if rank_pcts else nan
    recent_avg_time_rel = sum(time_rels) / len(time_rels) if time_rels else nan

    # PR-C: days between the most recent race and before_date
    last_race_date_str = rows[0].Race.date
    try:
        last_race_date = date.fromisoformat(last_race_date_str)
        days_since_last_race = float((before_date - last_race_date).days)
    except (ValueError, TypeError):
        days_since_last_race = nan

    # Win / place counts at the given course (before before_date).
    # place rate uses starts_same_course as denominator; NaN when 0 starts.
    wins_same_course = 0
    places_same_course = 0
    if course is not None:
        for r in rows:
            if r.Race.course != course:
                continue
            pos = r.Entry.finish_position
            if pos == 1:
                wins_same_course += 1
            if pos is not None and pos <= 3:
                places_same_course += 1
    horse_course_place_rate = (
        places_same_course / starts_same_course
        if starts_same_course > 0
        else nan
    )

    # PR-C: individual finish positions for the last 3 races
    def _nth_finish(n: int) -> float:
        """Return finish_position of the n-th most recent race (1-indexed), or NaN."""
        if len(rows) >= n:
            pos = rows[n - 1].Entry.finish_position
            return float(pos) if pos is not None else nan
        return nan

    # Q4: race-level features
    # recent_avg_class_weight = mean over last n_recent of class weight (1-8)
    recent_class_weights = [race_class_weight(r.Race.race_class) for r in recent_rows]
    recent_avg_class_weight = (
        sum(recent_class_weights) / len(recent_class_weights)
        if recent_class_weights
        else nan
    )

    high_class_starts = sum(1 for r in rows if is_high_class(r.Race.race_class))
    high_class_places = sum(
        1
        for r in rows
        if is_high_class(r.Race.race_class)
        and r.Entry.finish_position is not None
        and r.Entry.finish_position <= 3
    )

    # Phase B: margin / finish_time / passing 由来の特徴量
    # Phase C: 脚質 (passing 前後位置 ratio) も同じループで集計する。
    margin_values: list[float] = []
    top3_margins: list[float] = []
    finish_time_norms: list[float] = []
    position_changes: list[float] = []
    passing_stds: list[float] = []
    early_position_ratios: list[float] = []
    late_position_ratios: list[float] = []
    for r in recent_rows:
        m = parse_margin(r.Entry.margin)
        if m is None and r.Entry.finish_position == 1:
            # 勝ち馬には着差の文字列がないため、0 馬身として扱う
            m = 0.0
        if m is not None:
            margin_values.append(m)
            if r.Entry.finish_position is not None and r.Entry.finish_position <= 3:
                top3_margins.append(m)
        if (
            r.Entry.finish_time is not None
            and r.Race.distance is not None
            and r.Race.distance > 0
        ):
            finish_time_norms.append(r.Entry.finish_time / r.Race.distance)
        passing_positions = parse_passing(r.Entry.passing)
        if passing_positions:
            if r.Entry.finish_position is not None:
                position_changes.append(
                    float(passing_positions[-1] - r.Entry.finish_position)
                )
            std_val = _passing_std(passing_positions)
            if not math.isnan(std_val):
                passing_stds.append(std_val)
            # Phase C: 第1コーナー / 最終コーナー位置を頭数で正規化 (0=前, 1=後)。
            n_run = r.Race.n_runners
            if n_run is not None and n_run > 0:
                early_position_ratios.append(_clip01(passing_positions[0] / n_run))
                late_position_ratios.append(_clip01(passing_positions[-1] / n_run))

    recent_avg_margin = (
        sum(margin_values) / len(margin_values) if margin_values else nan
    )
    recent_avg_finish_time_norm = (
        sum(finish_time_norms) / len(finish_time_norms) if finish_time_norms else nan
    )
    recent_best_margin_in_top3 = min(top3_margins) if top3_margins else nan
    recent_avg_position_change = (
        sum(position_changes) / len(position_changes) if position_changes else nan
    )
    recent_passing_volatility = (
        sum(passing_stds) / len(passing_stds) if passing_stds else nan
    )

    # Phase C: 脚質 / 瞬発ピーク / 前走属性
    recent_early_position_ratio = (
        sum(early_position_ratios) / len(early_position_ratios)
        if early_position_ratios
        else nan
    )
    recent_late_position_ratio = (
        sum(late_position_ratios) / len(late_position_ratios)
        if late_position_ratios
        else nan
    )
    recent_best_agari_3f = min(agari_values) if agari_values else nan
    # 前走の class weight / 斤量。builder が今走との差
    # (class_change / weight_carried_diff) を計算するための raw 値。
    last_class_weight = float(race_class_weight(rows[0].Race.race_class))
    _last_wc = rows[0].Entry.weight_carried
    last_weight_carried = float(_last_wc) if _last_wc is not None else nan

    return {
        "recent_avg_finish": recent_avg_finish,
        "recent_n_starts": len(rows),
        "starts_same_distance": starts_same_distance,
        "starts_same_course": starts_same_course,
        "recent_avg_agari_3f": recent_avg_agari_3f,
        "recent_avg_agari_rel": recent_avg_agari_rel,
        "recent_avg_agari_rank_pct": recent_avg_agari_rank_pct,
        "recent_avg_time_rel": recent_avg_time_rel,
        "days_since_last_race": days_since_last_race,
        "wins_same_course": wins_same_course,
        "horse_course_place_rate": horse_course_place_rate,
        "recent_finish_1": _nth_finish(1),
        "recent_finish_2": _nth_finish(2),
        "recent_finish_3": _nth_finish(3),
        "recent_avg_class_weight": recent_avg_class_weight,
        "high_class_starts": high_class_starts,
        "high_class_places": high_class_places,
        "recent_avg_margin": recent_avg_margin,
        "recent_avg_finish_time_norm": recent_avg_finish_time_norm,
        "recent_best_margin_in_top3": recent_best_margin_in_top3,
        "recent_avg_position_change": recent_avg_position_change,
        "recent_passing_volatility": recent_passing_volatility,
        # Phase C
        "recent_early_position_ratio": recent_early_position_ratio,
        "recent_late_position_ratio": recent_late_position_ratio,
        "recent_best_agari_3f": recent_best_agari_3f,
        "last_class_weight": last_class_weight,
        "last_weight_carried": last_weight_carried,
    }


# ---------------------------------------------------------------------------
# Bulk-preload variant — eliminates N+1 SQL by loading all horse history once.
# ---------------------------------------------------------------------------


@dataclass
class HorseHistoryCache:
    """Pre-loaded horse race history for fast feature lookup.

    Build once at the start of build_training_frame; pass to
    compute_horse_history_from_cache for each (horse, target_date) pair.

    Memory: ~24 bytes per past entry × ~100k entries (2 years) ≈ 2 MB.
    """

    # DataFrame with columns: horse_id, date (str), distance (int), course (str),
    # finish_position (int|None), agari_3f (float|None).
    # Rows already sorted by (horse_id, date desc) for fast head() of recent.
    df: pd.DataFrame
    # Per-horse subset cache so each lookup avoids a full-frame filter.
    # Sorted by date desc within each group.
    by_horse: dict[str, pd.DataFrame]


def build_horse_history_cache(session: Session) -> HorseHistoryCache:
    """Load all horse race history in one SQL pass.

    Returns a HorseHistoryCache pre-grouped by horse_id with each group
    sorted descending by date (for fast recent-N head() calls).

    Q4: race_class も同時に取得し、recent_avg_class_weight などの計算に使用する。
    Phase B: margin / finish_time / passing も取得し、関連する 5 特徴量の計算に使用する。
    """
    query = (
        select(
            Entry.horse_id,
            Entry.race_id,
            Race.date,
            Race.distance,
            Race.course,
            Race.race_class,
            Race.n_runners,
            Entry.finish_position,
            Entry.agari_3f,
            Entry.margin,
            Entry.finish_time,
            Entry.passing,
            Entry.weight_carried,
        )
        .join(Race, Entry.race_id == Race.race_id)
    )
    rows = session.execute(query).all()
    df = pd.DataFrame(
        rows,
        columns=[
            "horse_id", "race_id", "date", "distance", "course", "race_class", "n_runners",
            "finish_position", "agari_3f",
            "margin", "finish_time", "passing", "weight_carried",
        ],
    )
    # ── レース内の相対指標 ───────────────────────────────────────────────
    # 生の agari_3f / finish_time は「その日の時計水準」の影響を含む。重馬場の
    # 34.0 と良馬場の 34.0 は意味が異なるが、同じ値として扱われていた。**同じレースを
    # 走った馬は同じ条件を共有する**ため、レース内平均からの差を取ると、
    # 馬場・ペース・クラスによる水準の影響を除ける。ハンデ師の言う「上がり最速だった」
    # 「時計の速い決着だった」は、この相対量を指す。
    #
    # レース単位の集計なので、ここで 1 度だけベクトル化して計算し、保持する。
    grp = df.groupby("race_id")
    df["agari_rel"] = df["agari_3f"] - grp["agari_3f"].transform("mean")
    # 上がり順位のパーセンタイル (0.0 = そのレースで最速)
    df["agari_rank_pct"] = grp["agari_3f"].rank(pct=True, method="average")
    # 走破時計のレース内偏差 (秒)。同一レース内の比較では距離が共通なため、
    # 距離では割らない。
    df["time_rel"] = df["finish_time"] - grp["finish_time"].transform("mean")

    # Pre-compute class_weight column once (vectorised) so per-pair lookup
    # is just a column read.
    df["class_weight"] = df["race_class"].map(_RACE_CLASS_WEIGHTS).fillna(1).astype(int)

    # Phase B: margin / finish_time / passing 由来の派生列を 1 度だけ計算する。
    # 行ごとに parse する SQL 版と同じ semantics を維持しつつ、ペアごとの参照を
    # 単純な列の読み取りで済ませるためのキャッシュ。
    margin_values = df["margin"].map(parse_margin)
    # 勝ち馬 (finish_position == 1) で margin 文字列を parse できないときは、
    # 0 馬身として扱う (勝ち馬には前着馬がいないため、netkeiba では空になる)。
    winner_no_margin = (df["finish_position"] == 1) & margin_values.isna()
    margin_values = margin_values.where(~winner_no_margin, 0.0)
    df["margin_value"] = margin_values

    # finish_time / distance: distance が 0 や None の行は、inf にならないよう NaN にする。
    distance_safe = df["distance"].where(df["distance"] > 0)
    df["finish_time_norm"] = df["finish_time"] / distance_safe

    passing_lists = df["passing"].map(parse_passing)
    df["passing_std"] = passing_lists.map(_passing_std)
    # last_pos - finish_position。正なら追い込み (最終コーナーより上昇)、負なら失速。
    df["passing_last_pos"] = passing_lists.map(
        lambda lst: float(lst[-1]) if lst else math.nan
    )
    df["position_change"] = df["passing_last_pos"] - df["finish_position"]

    # Phase C: 脚質 — 第1コーナー / 最終コーナー位置を頭数で正規化 (0=前, 1=後)。
    df["passing_first_pos"] = passing_lists.map(
        lambda lst: float(lst[0]) if lst else math.nan
    )
    n_runners_safe = df["n_runners"].where(df["n_runners"] > 0)
    df["early_position_ratio"] = (df["passing_first_pos"] / n_runners_safe).clip(0.0, 1.0)
    df["late_position_ratio"] = (df["passing_last_pos"] / n_runners_safe).clip(0.0, 1.0)

    # Sort by date desc so head(n_recent) gives the n most recent races.
    # Stable sort keeps insertion order across ties (rare but harmless).
    df = df.sort_values(["horse_id", "date"], ascending=[True, False], kind="stable")

    by_horse = {hid: g for hid, g in df.groupby("horse_id", sort=False)}
    return HorseHistoryCache(df=df, by_horse=by_horse)


def compute_horse_history_from_cache(
    cache: HorseHistoryCache,
    horse_id: str,
    before_date: date,
    distance: int | None = None,
    course: str | None = None,
    n_recent: int = 5,
) -> dict[str, float | int | None]:
    """Cached version of compute_horse_history.

    Output is bit-for-bit identical to compute_horse_history; only the data
    source changes (pandas slice instead of SQL query). The function exists to
    enable batch feature building without per-pair SQL round-trips.
    """
    nan = math.nan
    horse_df = cache.by_horse.get(horse_id)
    if horse_df is None:
        return _empty_horse_history()

    before_str = before_date.isoformat()
    h = horse_df[horse_df["date"] < before_str]

    if h.empty:
        return _empty_horse_history()

    # h is already sorted by date desc within the group — head(n_recent) gives
    # the n most recent rows.
    recent = h.head(n_recent)

    finish_positions_recent = recent["finish_position"].dropna()
    recent_avg_finish = (
        float(finish_positions_recent.mean()) if not finish_positions_recent.empty else nan
    )

    starts_same_distance = (
        int((h["distance"] == distance).sum()) if distance is not None else 0
    )

    if course is not None:
        same_course_mask = h["course"] == course
        starts_same_course = int(same_course_mask.sum())
    else:
        same_course_mask = None
        starts_same_course = 0

    agari_recent = recent["agari_3f"].dropna()
    recent_avg_agari_3f = float(agari_recent.mean()) if not agari_recent.empty else nan

    # レース内の相対指標。生の秒数と異なり「その日の時計水準」の影響を除いているため、
    # 馬場やペースの異なるレース間でも比較できる (build_horse_history_cache 参照)。
    def _rel_mean(col: str) -> float:
        if col not in recent.columns:
            return nan
        vals = recent[col].dropna()
        return float(vals.mean()) if not vals.empty else nan

    recent_avg_agari_rel = _rel_mean("agari_rel")
    recent_avg_agari_rank_pct = _rel_mean("agari_rank_pct")
    recent_avg_time_rel = _rel_mean("time_rel")

    # Most recent date is the first row (sorted desc).
    last_race_date_str = str(h["date"].iloc[0])
    try:
        last_race_date = date.fromisoformat(last_race_date_str)
        days_since_last_race = float((before_date - last_race_date).days)
    except (ValueError, TypeError):
        days_since_last_race = nan

    wins_same_course = 0
    places_same_course = 0
    if same_course_mask is not None and starts_same_course > 0:
        same_course = h[same_course_mask]
        # finish_position can be None; use sum() with bool conditions excluding NaN.
        wins_same_course = int((same_course["finish_position"] == 1).sum())
        # Place: finish in [1, 3]; pandas treats NaN as False in comparisons.
        places_same_course = int(
            ((same_course["finish_position"] >= 1) & (same_course["finish_position"] <= 3)).sum()
        )

    horse_course_place_rate = (
        places_same_course / starts_same_course
        if starts_same_course > 0
        else nan
    )

    def _nth_finish(n: int) -> float:
        if len(h) >= n:
            pos = h["finish_position"].iloc[n - 1]
            return float(pos) if pd.notna(pos) else nan
        return nan

    # Q4: race-level features
    if "class_weight" in recent.columns and not recent.empty:
        recent_avg_class_weight = float(recent["class_weight"].mean())
    else:
        recent_avg_class_weight = nan

    if "race_class" in h.columns:
        high_class_mask = h["race_class"].isin(_HIGH_CLASS_SET)
        high_class_starts = int(high_class_mask.sum())
        high_class_places = int(
            (
                high_class_mask
                & (h["finish_position"] >= 1)
                & (h["finish_position"] <= 3)
            ).sum()
        )
    else:
        high_class_starts = 0
        high_class_places = 0

    # Phase B: margin / finish_time / passing 由来 (直近 n_recent 戦のみ)
    margin_recent = recent["margin_value"].dropna() if "margin_value" in recent.columns else pd.Series(dtype=float)
    recent_avg_margin = float(margin_recent.mean()) if not margin_recent.empty else nan

    ftn_recent = recent["finish_time_norm"].dropna() if "finish_time_norm" in recent.columns else pd.Series(dtype=float)
    recent_avg_finish_time_norm = float(ftn_recent.mean()) if not ftn_recent.empty else nan

    if "margin_value" in recent.columns:
        top3_mask = (recent["finish_position"] >= 1) & (recent["finish_position"] <= 3)
        top3_margins = recent.loc[top3_mask, "margin_value"].dropna()
        recent_best_margin_in_top3 = (
            float(top3_margins.min()) if not top3_margins.empty else nan
        )
    else:
        recent_best_margin_in_top3 = nan

    pc_recent = recent["position_change"].dropna() if "position_change" in recent.columns else pd.Series(dtype=float)
    recent_avg_position_change = float(pc_recent.mean()) if not pc_recent.empty else nan

    pv_recent = recent["passing_std"].dropna() if "passing_std" in recent.columns else pd.Series(dtype=float)
    recent_passing_volatility = float(pv_recent.mean()) if not pv_recent.empty else nan

    # Phase C: 脚質 (early/late position ratio) / 瞬発ピーク / 前走属性
    epr_recent = (
        recent["early_position_ratio"].dropna()
        if "early_position_ratio" in recent.columns else pd.Series(dtype=float)
    )
    recent_early_position_ratio = float(epr_recent.mean()) if not epr_recent.empty else nan

    lpr_recent = (
        recent["late_position_ratio"].dropna()
        if "late_position_ratio" in recent.columns else pd.Series(dtype=float)
    )
    recent_late_position_ratio = float(lpr_recent.mean()) if not lpr_recent.empty else nan

    recent_best_agari_3f = float(agari_recent.min()) if not agari_recent.empty else nan

    # 前走 (most recent past row = h.iloc[0]) の class weight / 斤量。
    last_class_weight = float(h["class_weight"].iloc[0]) if "class_weight" in h.columns else nan
    _last_wc = h["weight_carried"].iloc[0] if "weight_carried" in h.columns else None
    last_weight_carried = float(_last_wc) if pd.notna(_last_wc) else nan

    return {
        "recent_avg_finish": recent_avg_finish,
        "recent_n_starts": int(len(h)),
        "starts_same_distance": starts_same_distance,
        "starts_same_course": starts_same_course,
        "recent_avg_agari_3f": recent_avg_agari_3f,
        "recent_avg_agari_rel": recent_avg_agari_rel,
        "recent_avg_agari_rank_pct": recent_avg_agari_rank_pct,
        "recent_avg_time_rel": recent_avg_time_rel,
        "days_since_last_race": days_since_last_race,
        "wins_same_course": wins_same_course,
        "horse_course_place_rate": horse_course_place_rate,
        "recent_finish_1": _nth_finish(1),
        "recent_finish_2": _nth_finish(2),
        "recent_finish_3": _nth_finish(3),
        "recent_avg_class_weight": recent_avg_class_weight,
        "high_class_starts": high_class_starts,
        "high_class_places": high_class_places,
        "recent_avg_margin": recent_avg_margin,
        "recent_avg_finish_time_norm": recent_avg_finish_time_norm,
        "recent_best_margin_in_top3": recent_best_margin_in_top3,
        "recent_avg_position_change": recent_avg_position_change,
        "recent_passing_volatility": recent_passing_volatility,
        # Phase C
        "recent_early_position_ratio": recent_early_position_ratio,
        "recent_late_position_ratio": recent_late_position_ratio,
        "recent_best_agari_3f": recent_best_agari_3f,
        "last_class_weight": last_class_weight,
        "last_weight_carried": last_weight_carried,
    }
