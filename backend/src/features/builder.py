"""Feature frame construction for training and inference.

build_training_frame and build_inference_frame both delegate to _build_entry_row,
which strictly uses only data before each race's date to prevent leakage.

Within-race relative features (compute_within_race_features) require all
entries for a race to be available simultaneously. To populate
`jockey_recent_win_rate_vs_field` and `course_place_rate_vs_field` without
duplicating DB queries, we build raw entry rows first (which compute jockey
recent win rate and horse same-course place rate), then derive the per-race
relative dict from those values and merge it back.

Caching: build_training_frame は entry × ~6 SQL の N+1 構造のため、3,300
race のフルスキャンに 15-20 分かかる。そこで、races/entries の
**内容シグネチャ** (レース件数 + 最新レース日 + entry 件数) と (start, end) を
key として、feature DataFrame を data/cache/training_frames/ に pickle で
キャッシュし、同じ条件での 2 回目以降の呼び出しを秒単位に短縮する。

シグネチャは ingest でレース/出走馬が増えると変わるため、cache は自動で
miss する。一方、**model_runs / bet_records など無関係なテーブルへの書き込み
では変わらない**ため、モデル保存・active 切替の後も、生成に時間のかかる
feature cache は保持される (旧実装は DB ファイルの mtime を参照しており、
これらの書き込みのたびに再生成していた)。

注意: 行数を変えない in-place 編集 (payout / race_meta の refill で既存行を
上書きするケース) はシグネチャに反映されないため検知できない。そうした
backfill の後は cache を削除するか KEIBA_DISABLE_FRAME_CACHE=1 で無効化すること。
"""

from __future__ import annotations

import hashlib
import logging
import math
import os
from datetime import date
from pathlib import Path

import pandas as pd
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from core.paths import data_dir
from db.models.entry import Entry
from db.models.horse import Horse
from db.models.race import Race, is_central_race
from features.extractors.course import extract_race_features
from features.extractors.horse_history import (
    HorseHistoryCache,
    build_horse_history_cache,
    compute_horse_history,
    compute_horse_history_from_cache,
    race_class_weight,
)
from features.extractors.jockey import (
    JockeyHistoryCache,
    build_jockey_history_cache,
    compute_jockey_stats,
    compute_jockey_stats_from_cache,
)
from features.extractors.odds import extract_odds_features
from features.extractors.pedigree import (
    PedigreeCache,
    build_pedigree_cache,
    compute_pedigree_features,
    compute_pedigree_features_from_cache,
)
from features.extractors.relative_features import compute_within_race_features
from features.extractors.trainer import (
    TrainerHistoryCache,
    build_trainer_history_cache,
    compute_trainer_stats,
    compute_trainer_stats_from_cache,
)

log = logging.getLogger(__name__)

# Fixed column order — must stay stable across training and inference.
FEATURE_COLUMNS: list[str] = [
    # Race / course
    "distance",
    "n_runners",
    "post_position",
    # 2026-06 audit: post_position_ratio は post_position と r=0.94 で冗長 → 削除
    # Entry basics
    "age",
    "horse_weight",
    "horse_weight_diff",
    # Odds / market (audit: odds_win が gain 84%。log_odds_win/odds_win_rank/
    # odds_win_diff_from_favorite は odds_win・popularity と r≥0.94 で冗長 → 削除)
    "odds_win",
    "popularity",
    # Horse history (original)
    "recent_avg_finish",
    "recent_n_starts",
    "starts_same_distance",
    "starts_same_course",
    # Jockey
    "jockey_recent_win_rate",
    "jockey_recent_place_rate",
    "jockey_course_place_rate",
    # Trainer
    "trainer_course_place_rate",
    # Categorical (listed last; referenced by name in CATEGORICAL_FEATURES)
    "surface",
    "course",
    "weather",
    "track_condition",
    "race_class",
    "sex",
    # Horse history extensions (PR-C)
    "recent_avg_agari_3f",
    "days_since_last_race",
    "wins_same_course",
    "recent_finish_1",
    "recent_finish_2",
    "recent_finish_3",
    # Race-level (Q4): クラス重み付きの履歴指標
    "recent_avg_class_weight",
    "high_class_starts",
    "high_class_places",
    # Phase B: margin / finish_time / passing 由来の履歴指標
    "recent_avg_margin",
    "recent_avg_finish_time_norm",
    "recent_best_margin_in_top3",
    "recent_avg_position_change",
    "recent_passing_volatility",
    # Within-race relative features (PR-C)
    # audit: odds_win_rank(=popularity r=1.00)/odds_win_diff_from_favorite(=odds_win
    # r=1.00)/jockey_recent_win_rate_vs_field(=jockey_recent_win_rate r=0.95) を冗長削除
    "horse_weight_pct",
    "weight_carried_pct",
    "course_place_rate_vs_field",
    # Pedigree (PR-C)
    "sire_progeny_win_rate",
    "dam_progeny_win_rate",
    # Phase C: 脚質 / 瞬発ピーク / クラス・斤量の動き
    "recent_early_position_ratio",   # 平均(第1コーナー位置/頭数): 逃(低)〜追(高)
    "recent_late_position_ratio",    # 平均(最終コーナー位置/頭数): 勝負所の位置
    "recent_best_agari_3f",          # 直近最速上がり3F (瞬発ピーク)
    "class_change",                  # 今走 class weight − 前走 (昇級+/降級−)
    "weight_carried_diff",           # 今走 斤量 − 前走 斤量
]

CATEGORICAL_FEATURES: list[str] = [
    "surface",
    "course",
    "weather",
    "track_condition",
    "race_class",
    "sex",
]

# 高基数 ID 特徴量。FEATURE_COLUMNS には絶対に含めない。
# sire_id / dam_sire_id は netkeiba の馬 ID（10 桁英数字）であり、
# ユニークな値は数万種類に及ぶ。高基数カテゴリは有効に汎化できず、
# 過学習とメモリ使用量の増大を招くため除外する。
# 代わりに集約特徴量（sire_progeny_win_rate / dam_progeny_win_rate）を使用する。
HIGH_CARDINALITY_ID_FEATURES: list[str] = [
    "sire_id",
    "dam_sire_id",
]

# 単勝オッズ由来の特徴量。市場予想を直接 model に入力しない A/B 評価のために
# 除外できるようにしている。KEIBA_EXCLUDE_ODDS_FEATURES=1 のとき
# get_active_features はこれらを除いた FEATURE_COLUMNS を返す。
ODDS_FEATURE_COLUMNS: list[str] = [
    "odds_win",
    "popularity",
]

# 欠損インジケータ (A1)。NNPreprocessor は数値の NaN を 0 (= 標準化後の平均) で
# 補完するため、「データなし (新馬 / 新騎手 / 血統不明 / 馬体重未発表)」と「実際に
# 平均的な馬」を NN が区別できない。欠損の発生源ごとにバイナリ列 {col}_is_missing
# を追加し、この情報を補う。共線性のある発生源 (新馬は履歴系が同時に NaN) もあるが、
# NN/embedding は冗長な入力を許容できるため、異なる発生源を網羅することを優先する。
# KEIBA_MISSING_INDICATORS=1 で get_active_features に追加され、builder が出力する。
MISSING_INDICATOR_SOURCE_COLS: list[str] = [
    "recent_avg_finish",         # 過去走なし = 新馬 / 未出走
    "days_since_last_race",      # 過去走なし / 長期休養明け
    "jockey_recent_win_rate",    # 騎手統計なし (新騎手 / jockey_id 欠損)
    "trainer_course_place_rate", # 調教師 × コース統計なし
    "sire_progeny_win_rate",     # 血統不明
    "horse_weight",              # 馬体重未発表
]

# B2 ペース想定特徴 (KEIBA_PACE_FEATURES=1)。脚質 (recent_early_position_ratio) を
# 出走馬全体で集約した projected_pace (先行馬比率) と、自馬の脚質とペースの交互作用
# pace_fit。compute_within_race_features が算出し、_build_race_rows がマージする。
PACE_FEATURE_COLS: list[str] = [
    "projected_pace",
    "pace_fit",
]

# レース内相対の走破指標 (KEIBA_RELATIVE_FORM=1)。
#
# 既存の recent_avg_agari_3f / recent_avg_finish_time_norm は**生の秒数**なので、
# 「その日の時計水準」の影響を含む。重馬場の 34.0 と良馬場の 34.0 が同じ値になり、
# 馬場・ペース・クラスの異なるレース間では比較できない。同じレースを走った馬は
# 条件を共有するため、レース内平均からの差を取ると水準の影響を除ける。
# ハンデ師の言う「上がり最速だった」「時計の速い決着だった」は、この相対量を指す。
RELATIVE_FORM_COLS: list[str] = [
    "recent_avg_agari_rel",        # 上がり3F のレース内偏差 (秒、負ほど速い)
    "recent_avg_agari_rank_pct",   # 上がり順位のパーセンタイル (小さいほど速い)
    "recent_avg_time_rel",         # 走破時計のレース内偏差 (秒、負ほど速い)
]


def _exclude_odds_flag_set() -> bool:
    """KEIBA_EXCLUDE_ODDS_FEATURES が truthy か。

    "1" / "true" / "yes" を真として扱う（大文字と小文字は区別しない）。
    """
    raw = os.environ.get("KEIBA_EXCLUDE_ODDS_FEATURES", "").strip().lower()
    return raw in {"1", "true", "yes"}


def _missing_indicator_flag_set() -> bool:
    """KEIBA_MISSING_INDICATORS が truthy か (大文字と小文字は区別しない)。"""
    raw = os.environ.get("KEIBA_MISSING_INDICATORS", "").strip().lower()
    return raw in {"1", "true", "yes"}


def _pace_features_flag_set() -> bool:
    """KEIBA_PACE_FEATURES が truthy か (大文字と小文字は区別しない, B2)。"""
    raw = os.environ.get("KEIBA_PACE_FEATURES", "").strip().lower()
    return raw in {"1", "true", "yes"}


def _relative_form_flag_set() -> bool:
    """KEIBA_RELATIVE_FORM が truthy か (大文字と小文字は区別しない)。"""
    raw = os.environ.get("KEIBA_RELATIVE_FORM", "").strip().lower()
    return raw in {"1", "true", "yes"}


def missing_indicator_cols() -> list[str]:
    """欠損インジケータの列名 ({source}_is_missing)。"""
    return [f"{c}_is_missing" for c in MISSING_INDICATOR_SOURCE_COLS]


def _attach_missing_indicators(df: pd.DataFrame) -> None:
    """KEIBA_MISSING_INDICATORS=1 のとき {col}_is_missing 列を df に直接追加する。

    builder は NaN をそのまま残す (補完は preprocess が行う) ため、ここで isna() を
    使用すれば補完前の欠損を判定できる。元の列がない場合は全行を欠損 (1.0) とする。
    """
    if not _missing_indicator_flag_set():
        return
    for col in MISSING_INDICATOR_SOURCE_COLS:
        flag = f"{col}_is_missing"
        if col in df.columns:
            df[flag] = df[col].isna().astype("float64")
        else:
            df[flag] = 1.0


def get_active_features() -> list[str]:
    """学習・推論で実際に使用する特徴量列を返す。

    KEIBA_EXCLUDE_ODDS_FEATURES=1 のとき ODDS_FEATURE_COLUMNS を除外した
    FEATURE_COLUMNS を返す。KEIBA_MISSING_INDICATORS=1 のとき末尾に
    missing_indicator_cols() を追加する (両フラグは併用可)。

    呼び出しごとに環境変数を読むため、テストや 1 回限りの CLI 実行でも上書きできる。
    """
    if _exclude_odds_flag_set():
        excluded = set(ODDS_FEATURE_COLUMNS)
        cols = [c for c in FEATURE_COLUMNS if c not in excluded]
    else:
        cols = list(FEATURE_COLUMNS)
    if _missing_indicator_flag_set():
        cols = cols + missing_indicator_cols()
    if _pace_features_flag_set():
        cols = cols + list(PACE_FEATURE_COLS)
    if _relative_form_flag_set():
        cols = cols + list(RELATIVE_FORM_COLS)
    return cols


def _build_entry_row(
    session: Session,
    race: Race,
    entry: Entry,
    n_runners: int,
    race_date: date,
    horse_cache: HorseHistoryCache | None = None,
    jockey_cache: JockeyHistoryCache | None = None,
    trainer_cache: TrainerHistoryCache | None = None,
    pedigree_cache: PedigreeCache | None = None,
) -> dict[str, object]:
    """Build a single feature row for one entry in one race.

    All historical lookups use race_date (strictly before) to prevent leakage.
    Relative features are absent here — _build_race_rows merges them in a
    second pass once the full field is known.

    *_cache: 渡された場合は呼び出しごとの SQL を発行せず、preload 済みの pandas
    DataFrame から該当の特徴量を計算する（build_training_frame の N+1 解消用）。
    None なら従来どおり SQL を発行する。
    """
    if horse_cache is not None:
        horse_feats = compute_horse_history_from_cache(
            horse_cache,
            entry.horse_id,
            before_date=race_date,
            distance=race.distance,
            course=race.course,
        )
    else:
        horse_feats = compute_horse_history(
            session,
            entry.horse_id,
            before_date=race_date,
            distance=race.distance,
            course=race.course,
        )
    if entry.jockey_id:
        if jockey_cache is not None:
            jockey_feats = compute_jockey_stats_from_cache(
                jockey_cache,
                entry.jockey_id,
                before_date=race_date,
                course=race.course,
                days=30,
            )
        else:
            jockey_feats = compute_jockey_stats(
                session,
                entry.jockey_id,
                before_date=race_date,
                course=race.course,
                days=30,
            )
    else:
        jockey_feats = {
            "jockey_recent_win_rate": math.nan,
            "jockey_recent_place_rate": math.nan,
            "jockey_course_place_rate": math.nan,
        }
    if entry.trainer_id:
        if trainer_cache is not None:
            trainer_feats = compute_trainer_stats_from_cache(
                trainer_cache,
                entry.trainer_id,
                before_date=race_date,
                course=race.course,
            )
        else:
            trainer_feats = compute_trainer_stats(
                session,
                entry.trainer_id,
                before_date=race_date,
                course=race.course,
            )
    else:
        trainer_feats = {"trainer_course_place_rate": math.nan}

    race_feats = extract_race_features(race, entry, n_runners)
    odds_feats = extract_odds_features(entry)

    # Pedigree features (PR-C); None → NaN so downstream gets float columns
    if pedigree_cache is not None:
        sire, dam = pedigree_cache.horse_to_sire_dam.get(
            entry.horse_id, (None, None)
        )
        _ped = compute_pedigree_features_from_cache(
            pedigree_cache, sire, dam, race_date
        )
    else:
        horse = session.get(Horse, entry.horse_id)
        sire = horse.sire if horse else None
        dam = horse.dam if horse else None
        _ped = compute_pedigree_features(session, sire, dam, race_date)
    pedigree_feats = {
        k: (v if v is not None else math.nan) for k, v in _ped.items()
    }

    row: dict[str, object] = {
        "race_id": race.race_id,
        "horse_id": entry.horse_id,
        "date": race.date,
        "finish_position": entry.finish_position,
        "payout_place": race.payout_place,
    }
    row.update(race_feats)
    row.update(odds_feats)
    row.update(horse_feats)
    row.update(jockey_feats)
    row.update(trainer_feats)
    row.update(pedigree_feats)

    # Phase C: 今走の class / 斤量と、前走 (horse_feats の last_*) との差分。
    # last_* が NaN (デビュー戦など) のときは差分も NaN。両モデルが NaN を処理する。
    last_cw = horse_feats.get("last_class_weight", math.nan)
    if last_cw is not None and not (isinstance(last_cw, float) and math.isnan(last_cw)):
        row["class_change"] = float(race_class_weight(race.race_class)) - float(last_cw)
    else:
        row["class_change"] = math.nan

    last_wc = horse_feats.get("last_weight_carried", math.nan)
    if (
        entry.weight_carried is not None
        and last_wc is not None
        and not (isinstance(last_wc, float) and math.isnan(last_wc))
    ):
        row["weight_carried_diff"] = float(entry.weight_carried) - float(last_wc)
    else:
        row["weight_carried_diff"] = math.nan

    return row


def _build_race_rows(
    session: Session,
    race: Race,
    entries: list[Entry],
    horse_cache: HorseHistoryCache | None = None,
    jockey_cache: JockeyHistoryCache | None = None,
    trainer_cache: TrainerHistoryCache | None = None,
    pedigree_cache: PedigreeCache | None = None,
) -> list[dict[str, object]]:
    """Build all entry rows for a single race, including within-race relative features.

    Two-phase: build raw rows first so jockey_recent_win_rate and
    horse_course_place_rate become available, then derive the relative dict
    and merge it back. This avoids re-querying the DB for those stats.
    """
    n_runners = race.n_runners or len(entries)
    race_date = date.fromisoformat(race.date)

    rows = [
        _build_entry_row(
            session, race, entry, n_runners, race_date,
            horse_cache=horse_cache,
            jockey_cache=jockey_cache,
            trainer_cache=trainer_cache,
            pedigree_cache=pedigree_cache,
        )
        for entry in entries
    ]

    nan = math.nan
    jockey_recent_win_rates = {
        row["horse_id"]: row.get("jockey_recent_win_rate", nan) for row in rows
    }
    horse_course_place_rates = {
        row["horse_id"]: row.get("horse_course_place_rate", nan) for row in rows
    }
    # B2: フラグが有効なときに限り脚質 (recent_early_position_ratio) を渡し、
    # projected_pace / pace_fit を算出する。未設定なら None で、従来の relative 特徴のみ。
    early_position_ratios = (
        {row["horse_id"]: row.get("recent_early_position_ratio", nan) for row in rows}
        if _pace_features_flag_set()
        else None
    )

    relative_dict = compute_within_race_features(
        entries,
        jockey_recent_win_rates=jockey_recent_win_rates,
        horse_course_place_rates=horse_course_place_rates,
        early_position_ratios=early_position_ratios,
    )
    for row in rows:
        row.update(relative_dict.get(row["horse_id"], {}))
    return rows


def _frame_cache_dir() -> Path:
    d = data_dir() / "cache" / "training_frames"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _frame_content_signature(session: Session) -> str:
    """Cheap content signature of the tables that feed feature building.

    Race count + max race date + entry count. Stable across writes to
    unrelated tables (model_runs, bet_records), so the expensive feature
    cache survives model save / activation. Changes when an ingest adds
    races or entries (the common invalidation case).

    Caveat: row-count-preserving in-place edits (payout / race_meta refill
    overwriting existing rows) are not reflected — clear the cache or set
    KEIBA_DISABLE_FRAME_CACHE=1 after such a backfill.
    """
    n_races = session.scalar(select(func.count()).select_from(Race)) or 0
    max_date = session.scalar(select(func.max(Race.date))) or ""
    n_entries = session.scalar(select(func.count()).select_from(Entry)) or 0
    return f"{n_races}|{max_date}|{n_entries}"


def _frame_cache_key(
    db_path_str: str | None,
    content_signature: str,
    train_start: str | None,
    train_end: str | None,
) -> str:
    """Build a cache key from DB path + content signature + (start, end).

    Keyed off the source-table content signature rather than the DB file
    mtime so unrelated writes (model_runs/bet_records) don't invalidate the
    cache, while ingests that change race/entry counts do. Per-range outputs
    stay separate; the db path keeps distinct DBs from colliding.
    """
    raw = f"{db_path_str}|{content_signature}|{train_start}|{train_end}"
    return hashlib.sha256(raw.encode()).hexdigest()[:24]


def _frame_cache_load(key: str) -> pd.DataFrame | None:
    path = _frame_cache_dir() / f"{key}.pkl"
    if not path.exists():
        return None
    try:
        df = pd.read_pickle(path)
        log.info("Loaded cached training frame from %s (rows=%d)", path, len(df))
        return df
    except Exception as exc:  # noqa: BLE001 — cache corruption shouldn't fail builds
        log.warning("Failed to read frame cache %s: %s", path, exc)
        return None


def _frame_cache_save(key: str, frame: pd.DataFrame) -> None:
    if frame.empty:
        return  # skip empty frames; trivial to recompute and avoids polluting cache
    path = _frame_cache_dir() / f"{key}.pkl"
    try:
        frame.to_pickle(path)
        log.info("Cached training frame to %s (rows=%d)", path, len(frame))
    except Exception as exc:  # noqa: BLE001
        log.warning("Failed to write frame cache %s: %s", path, exc)


def _session_db_path(session: Session) -> str | None:
    """Best-effort extraction of the underlying SQLite file path from a Session.

    Returns None for in-memory DBs (no stable mtime → cache key would collide
    across independent in-memory engines, leading to cross-contamination).
    """
    bind = session.get_bind()
    try:
        path = bind.url.database  # type: ignore[union-attr]
    except AttributeError:
        return None
    if not path or path == ":memory:":
        return None
    return path


def _load_races_in_range(
    session: Session,
    start_date: str | None,
    end_date: str | None,
) -> list[Race]:
    # 地方の交流重賞は馬の過去走にだけ使い、学習・評価の対象にはしない。
    stmt = select(Race).where(is_central_race()).order_by(Race.date)
    if start_date:
        stmt = stmt.where(Race.date >= start_date)
    if end_date:
        stmt = stmt.where(Race.date <= end_date)
    return list(session.scalars(stmt).all())


def build_training_frame(
    session: Session,
    train_start: str | None = None,
    train_end: str | None = None,
    *,
    use_cache: bool = True,
) -> pd.DataFrame:
    """Build a feature DataFrame for all races in [train_start, train_end].

    Includes finish_position for label assignment.
    Leakage prevention: each entry's features are computed using only records
    strictly before that race's date.

    `use_cache=True` (default) なら DB mtime + (start, end) を基準として pickle
    キャッシュを読み書きする。env `KEIBA_DISABLE_FRAME_CACHE=1` でも無効化できる。
    """
    cache_disabled = os.getenv("KEIBA_DISABLE_FRAME_CACHE") == "1"
    cache_active = use_cache and not cache_disabled
    cache_key: str | None = None

    if cache_active:
        db_path_str = _session_db_path(session)
        if db_path_str is None:
            # In-memory DB or unknown bind — no stable identity, so refuse to cache.
            cache_active = False
        else:
            signature = _frame_content_signature(session)
            # 欠損インジケータ / ペース特徴の有無で frame の列構成が変わるため、cache
            # key を分ける (同一 signature でフラグのみを切り替えても古い cache を返さない)。
            if _missing_indicator_flag_set():
                signature += "|mi"
            if _pace_features_flag_set():
                signature += "|pace"
            cache_key = _frame_cache_key(db_path_str, signature, train_start, train_end)
            cached = _frame_cache_load(cache_key)
            if cached is not None:
                return cached

    races = _load_races_in_range(session, train_start, train_end)
    if not races:
        return pd.DataFrame(
            columns=["race_id", "horse_id", "date", "finish_position"] + FEATURE_COLUMNS
        )

    n_total = len(races)
    import time as _time

    # 全 horse / jockey / trainer / pedigree の race history を一括ロードし、
    # N+1 SQL の最大要因である呼び出しごとの SQL をなくす。
    log.info("Pre-loading horse / jockey / trainer / pedigree caches...")
    t_preload = _time.perf_counter()
    horse_cache = build_horse_history_cache(session)
    jockey_cache = build_jockey_history_cache(session)
    trainer_cache = build_trainer_history_cache(session)
    pedigree_cache = build_pedigree_cache(session)
    log.info(
        "Pre-loaded: horse=%d, jockey=%d, trainer=%d rows, "
        "pedigree=%d horses (%d sires, %d dams) in %.1fs",
        len(horse_cache.df),
        len(jockey_cache.df),
        len(trainer_cache.df),
        len(pedigree_cache.horse_to_sire_dam),
        len(pedigree_cache.by_sire),
        len(pedigree_cache.by_dam),
        _time.perf_counter() - t_preload,
    )

    log.info("Building features for %d races (all DB lookups now bulk-cached)", n_total)

    rows: list[dict[str, object]] = []
    # ユーザが進行状況を把握できるよう、100 race ごとに進捗ログを出力する
    progress_step = max(50, n_total // 50)

    t0 = _time.perf_counter()
    for i, race in enumerate(races):
        entry_stmt = select(Entry).where(Entry.race_id == race.race_id)
        entries = list(session.scalars(entry_stmt).all())
        if not entries:
            continue
        rows.extend(_build_race_rows(
            session, race, entries,
            horse_cache=horse_cache,
            jockey_cache=jockey_cache,
            trainer_cache=trainer_cache,
            pedigree_cache=pedigree_cache,
        ))
        if (i + 1) % progress_step == 0 or (i + 1) == n_total:
            elapsed = _time.perf_counter() - t0
            eta_sec = elapsed / (i + 1) * (n_total - i - 1)
            log.info(
                "  feature progress: %d/%d races (%.0fs elapsed, ETA %.0fs)",
                i + 1,
                n_total,
                elapsed,
                eta_sec,
            )

    df = pd.DataFrame(rows)
    # Ensure all feature columns exist (fill with NaN if missing)
    for col in FEATURE_COLUMNS:
        if col not in df.columns:
            df[col] = float("nan")

    # Guard: 高基数 ID 特徴量が混入していた場合に除去する。
    # sire_id / dam_sire_id は netkeiba の馬 ID であり、FEATURE_COLUMNS に含まれない。
    # 将来の feature builder の変更で誤って行に追加されても学習データに含まれない
    # よう、ここで明示的に drop する。
    _id_cols_in_df = [c for c in HIGH_CARDINALITY_ID_FEATURES if c in df.columns]
    if _id_cols_in_df:
        log.warning(
            "Dropping high-cardinality ID columns from training frame: %s",
            _id_cols_in_df,
        )
        df = df.drop(columns=_id_cols_in_df)

    # 欠損インジケータ (A1) は補完前の NaN から生成するため、NaN が残っているこの
    # 段階で付与する。フラグ未設定なら no-op。
    _attach_missing_indicators(df)

    if cache_active and cache_key is not None:
        _frame_cache_save(cache_key, df)

    return df


def build_inference_frame(session: Session, race_id: str) -> pd.DataFrame:
    """Build a feature DataFrame for a single race (no finish_position).

    Usable at entry-form stage — finish_position is excluded.
    Uses the race's own date as the cutoff for historical lookups.
    """
    race = session.get(Race, race_id)
    if race is None:
        raise ValueError(f"Race {race_id!r} not found")

    entry_stmt = select(Entry).where(Entry.race_id == race_id)
    entries = list(session.scalars(entry_stmt).all())

    rows = _build_race_rows(session, race, entries)
    for row in rows:
        row.pop("finish_position", None)

    df = pd.DataFrame(rows)
    for col in FEATURE_COLUMNS:
        if col not in df.columns:
            df[col] = float("nan")

    # Guard: 高基数 ID 特徴量が混入していた場合に除去する（build_training_frame と同様）。
    _id_cols_in_df = [c for c in HIGH_CARDINALITY_ID_FEATURES if c in df.columns]
    if _id_cols_in_df:
        log.warning(
            "Dropping high-cardinality ID columns from inference frame: %s",
            _id_cols_in_df,
        )
        df = df.drop(columns=_id_cols_in_df)

    _attach_missing_indicators(df)

    return df


