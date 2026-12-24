"""Pydantic v2 response schemas for all API endpoints."""

from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from ai.core.types import CombinationPrediction

_ALL_BET_TYPES = frozenset(["単勝", "複勝", "枠連", "馬連", "ワイド", "馬単", "三連複", "三連単"])


class HealthResponse(BaseModel):
    status: str
    version: str
    db_path: str


# ── Race schemas ─────────────────────────────────────────────────────────────

class EntrySummary(BaseModel):
    horse_id: str
    horse_name: str | None = None
    post_position: int | None
    jockey_id: str | None
    jockey_name: str | None = None
    trainer_id: str | None
    age: int | None
    sex: str | None
    horse_weight: int | None = None
    horse_weight_diff: int | None = None
    odds_win: float | None
    popularity: int | None
    finish_position: int | None


class RaceSummary(BaseModel):
    race_id: str
    date: str
    course: str
    surface: str
    distance: int
    race_class: str | None
    n_runners: int | None
    name: str | None = None
    post_time: str | None = None


class PayoutEntry(BaseModel):
    """確定払戻 1 行 (100 円あたり)。

    答え合わせで **推奨買い目をすべて買った場合** の収支を計算するために返す。
    races.payout_win で単勝のみを参照していたときは、実際に推奨している複勝・連系の
    結果が画面に表示されなかった。
    """

    bet_type: str
    combo: str
    amount: int
    popularity: int | None = None


class RaceDetail(RaceSummary):
    weather: str | None
    track_condition: str | None
    entries: list[EntrySummary]
    payout_win: int | None
    payout_place: str | None
    #: 全券種の確定払戻。未確定 (発走前) なら空。
    payouts: list[PayoutEntry] = []


class UpcomingRacesResponse(BaseModel):
    races: list[RaceSummary]


# ── Prediction schemas ────────────────────────────────────────────────────────

class HorsePrediction(BaseModel):
    horse_id: str
    score: float
    win_prob: float
    place_prob: float
    top_features: list[str]  # SHAP is M6+; empty list for M5


class CombinationPredictions(BaseModel):
    tansho: list[CombinationPrediction]       # 単勝
    fukusho: list[CombinationPrediction]      # 複勝
    umaren: list[CombinationPrediction]       # 馬連
    wide: list[CombinationPrediction]         # ワイド
    umatan: list[CombinationPrediction]       # 馬単
    sanrenpuku: list[CombinationPrediction]   # 三連複
    sanrentan: list[CombinationPrediction]    # 三連単


class RaceInfoCoverageOut(BaseModel):
    """このレースについて、予想に使用できる情報がどれだけあるか。

    出走馬がすべて初出走 (新馬戦など) の場合は履歴特徴を使用できず、枠順・馬体重・騎手・
    血統・オッズのみの予想になる。同じモデルでも入力の質が大きく異なるため、画面で明示する。
    """

    n_runners: int
    n_debut: int
    debut_ratio: float
    mean_starts: float
    is_low_information: bool


class PredictionResponse(BaseModel):
    race_id: str
    model_id: int
    predictions: list[HorsePrediction]
    combinations: CombinationPredictions | None = None
    info_coverage: RaceInfoCoverageOut | None = None


class GradedRace(BaseModel):
    """カレンダーのセルに表示する重賞 1 レース分。

    G3 以上はその日の主要なレースを示す情報のため、1 日に何レースあっても
    すべて表示する (最大 4 レースの日がある)。格が分からないと重要度を判断
    できないため、``race_class`` を必ず含める。
    """

    race_id: str
    name: str
    race_class: str
    course: str


class CalendarDay(BaseModel):
    """カレンダー 1 日分の取り込み状況。

    「どの日のデータを取り込み済みか」を月表示で示すためのサマリ。
    race_count は取り込んだレース数、result_count は着順が確定している
    レース数 (= 結果まで取り込み済みの数)。両者が一致していれば完了、
    result_count が 0 なら出馬表のみ取り込み済みの状態。
    """
    date: str
    race_count: int
    result_count: int
    courses: list[str]
    #: その日の G3 以上。格の高い順に並び、同格は race_id 順 = 開催場コード →
    #: レース番号 (レース番号順ではない。同格が 2 場にあると場ごとにまとまる)。
    #: 該当するレースが無い日は空。
    graded: list[GradedRace] = []
    # その日の主要レース (重賞に限らない)。graded が空の日に、セルへ 1 レースのみ表示する。
    highlight_race_id: str | None = None
    highlight_name: str | None = None
    highlight_class: str | None = None


class CalendarResponse(BaseModel):
    """期間内で 1 レース以上取り込み済みの日のみを返す (無い日は含めない)。"""
    days: list[CalendarDay]


class DataCoverage(BaseModel):
    """取り込み済みデータ全体の状況。何をどこまで取り込んだかの一覧に使用する。"""
    first_date: str | None
    last_date: str | None
    race_count: int
    result_count: int
    entry_count: int
    # 直近 30 日 / 90 日に開催日が何日あり、そのうち何日を取り込み済みか
    recent_days_with_data: int
    recent_days_span: int


class TopHorse(BaseModel):
    """上位馬の簡易情報 — bulk predictions 用。"""
    post_position: int | None
    horse_name: str | None
    win_prob: float
    # 表示用。EV は買う/買わないの判定には使用しない (docs/set-transformer.md「推奨ベットルール」)。
    odds_win: float | None = None
    win_ev: float | None = None


class RacePredictionSummary(BaseModel):
    """1 レース分の top-N 馬情報。entries またはモデルが無い場合は top_horses=[]。"""
    top_horses: list[TopHorse]


class BulkPredictionsResponse(BaseModel):
    """GET /api/predictions/bulk レスポンス。

    race_id → RacePredictionSummary のマップ。
    active モデルが無い場合は、すべての race に空の RacePredictionSummary を返す。
    """
    predictions: dict[str, RacePredictionSummary]


# ── Metrics schemas ───────────────────────────────────────────────────────────

class MetricsSummary(BaseModel):
    """Dashboard の KPI。

    `source` は数値の出所で、これが無いと画面のラベルが実際の値と食い違う:
      - "backtest" … `backtest --persist` が実運用の賭けルールで計測した実測値。
      - "training" … 学習ループが test split で計測した値。**複勝的中率は定義が異なる**
        (backtest=上位3頭のうち1頭以上が3着以内 / training=予想1位が3着以内。
        実測値はそれぞれ 0.885 と 0.503)。
    """

    ndcg1: float | None
    ndcg3: float | None
    top1_hit: float | None
    place_hit: float | None
    payback_win: float | None
    payback_place: float | None
    # 本命の二値 log-loss と、市場 (1/オッズ) の同じ指標。小さいほど良い。
    # 確率の質はこの指標で評価する (回収率よりノイズに強い proper scoring rule)。
    log_loss: float | None
    market_log_loss: float | None
    n_races: int | None
    model_id: int | None
    source: str | None
    eval_start: str | None
    eval_end: str | None


class TimeseriesPoint(BaseModel):
    date: str
    value: float | None


class MetricsTimeseries(BaseModel):
    metric: str
    points: list[TimeseriesPoint]


# ── Model schemas ─────────────────────────────────────────────────────────────

class ModelMeta(BaseModel):
    id: int
    created_at: str
    model_path: str
    name: str | None = None
    train_range: str | None
    valid_range: str | None
    params: dict[str, Any] | None
    metrics: dict[str, Any] | None
    is_active: bool
    #: 確率モデル (複勝の確信度 / 連系の確率) として設定されているか。
    #: active とは別の役割で、両方が True になることもある。
    is_probability_model: bool = False


class UpdateModelRequest(BaseModel):
    name: str | None = None


# ── Scraper schemas ───────────────────────────────────────────────────────────

class ScraperStatus(BaseModel):
    stopped: bool
    last_fetched_date: str | None
    missing_dates_count: int | None
    current_job_id: str | None


class ScraperRecentActivity(BaseModel):
    """Aggregate of scrape_log over the last `window_minutes` minutes.

    Useful to show CLI-driven ingest progress (the JobRegistry only sees
    jobs that the UI itself launched, so without this aggregate the UI
    would appear silent during a CLI ingest_range run).
    """
    window_minutes: int
    total_fetched: int
    ok_count: int
    error_count: int
    skipped_count: int
    rate_per_min: float
    latest_fetched_at: str | None
    latest_race_id: str | None


class JobAccepted(BaseModel):
    job_id: str
    status: str
    started_at: str


# ── Settings schemas ──────────────────────────────────────────────────────────

class SettingsResponse(BaseModel):
    user_agent: str
    rate_min_seconds: float
    rate_max_seconds: float
    night_min_seconds: float
    win_min_odds: float
    scraper_stopped: bool
    race_budget: int
    probability_model_path: str | None = None
    #: 複勝を買う下限。本命に対して確率モデルが算出した **3 着内率** で指定する。
    #: 旧 `place_min_confidence` (1 着確率・0.30) とは尺度が異なる。
    place_min_hit_prob: float = 0.60
    #: 連系を買う的中確率の下限 (券種ごと)。下限を超えた買い目のみを買うため、
    #: **買う点数がレースごとに変わる** (確信度の高いレースほど点数が増える)。
    combo_min_hit_prob: dict[str, float] = {}


class SettingsUpdate(BaseModel):
    user_agent: str | None = None
    rate_min_seconds: float | None = None
    rate_max_seconds: float | None = None
    night_min_seconds: float | None = None
    win_min_odds: float | None = None
    scraper_stopped: bool | None = None
    race_budget: int | None = None
    probability_model_path: str | None = None
    place_min_hit_prob: float | None = None
    combo_min_hit_prob: dict[str, float] | None = None

    @field_validator("place_min_hit_prob")
    @classmethod
    def place_hit_prob_in_range(cls, v: float | None) -> float | None:
        # 確率のため 0〜1。0 の場合、フィルタは実質的に無効。
        if v is not None and not (0.0 <= v <= 1.0):
            raise ValueError("place_min_hit_prob は 0.0〜1.0 の範囲で指定してください")
        return v

    @field_validator("combo_min_hit_prob")
    @classmethod
    def combo_floor_in_range(cls, v: dict[str, float] | None) -> dict[str, float] | None:
        # 確率のため 0〜1。空 dict は「下限なし」= 上限点数まで買う。
        if v is None:
            return v
        for bet_type, prob in v.items():
            if not (0.0 <= prob <= 1.0):
                raise ValueError(
                    f"combo_min_hit_prob[{bet_type}] は 0.0〜1.0 の範囲で指定してください"
                )
        return v

    @field_validator("race_budget")
    @classmethod
    def race_budget_ge_100(cls, v: int | None) -> int | None:
        # 100 円未満だと 1 点も買えない
        if v is not None and v < 100:
            raise ValueError("race_budget must be >= 100")
        return v


# ── Train request schema ──────────────────────────────────────────────────────

class TrainRequest(BaseModel):
    train_end: str | None = None
    valid_months: int | None = None
    test_months: int | None = None


# ── Scraper run request schema ────────────────────────────────────────────────

class ScraperRunRequest(BaseModel):
    date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$", description="YYYY-MM-DD")
    limit: int | None = Field(default=None, ge=1)


_RACE_ID_RE = re.compile(r"^\d{12}$")


class ScraperRunShutubaRequest(BaseModel):
    """POST /api/scraper/run_shutuba リクエストボディ。

    date か race_ids のいずれかが必須。両方を指定した場合は race_ids を優先する（CLI の仕様と同じ）。
    """
    date: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$", description="YYYY-MM-DD")
    race_ids: list[str] | None = Field(default=None, description="12 桁 race_id のリスト")
    limit: int | None = Field(default=None, ge=1)

    @field_validator("race_ids")
    @classmethod
    def validate_race_ids(cls, v: list[str] | None) -> list[str] | None:
        if v is not None:
            invalid = [rid for rid in v if not _RACE_ID_RE.match(rid)]
            if invalid:
                raise ValueError(f"race_ids に不正な値があります（12 桁の数字が必要）: {invalid}")
        return v

    @model_validator(mode="after")
    def require_date_or_race_ids(self) -> ScraperRunShutubaRequest:
        if self.date is None and (self.race_ids is None or len(self.race_ids) == 0):
            raise ValueError("date か race_ids のいずれかを指定してください")
        return self


class ScraperRunResultsRequest(BaseModel):
    """POST /api/scraper/run_results リクエストボディ。

    期間内の確定レース（結果と確定オッズ）のうち、未取得分のみを取り込む。対象は from/to を
    指定すればその範囲、未指定なら直近 days 日（昨日まで）。当日は未確定のため自動的に除外される。
    """
    from_: str | None = Field(
        default=None, alias="from", pattern=r"^\d{4}-\d{2}-\d{2}$", description="開始日 YYYY-MM-DD"
    )
    to: str | None = Field(
        default=None, pattern=r"^\d{4}-\d{2}-\d{2}$", description="終了日 YYYY-MM-DD"
    )
    days: int = Field(default=14, ge=1, le=90, description="from/to 未指定時の直近日数")


# ── Discover today race IDs schema ───────────────────────────────────────────

class DiscoverTodayRaceIdsResponse(BaseModel):
    """GET /api/scraper/discover_today_race_ids レスポンス。"""
    race_ids: list[str]
    discovered_at: str  # ISO 8601


class DiscoverThisWeekendRaceIdsResponse(BaseModel):
    """GET /api/scraper/discover_this_weekend_race_ids レスポンス。

    今週末 (土・日) の JRA レースのみを返す。
    """
    race_ids: list[str]
    saturday_date: str        # YYYY-MM-DD
    sunday_date: str          # YYYY-MM-DD
    total_kaisai_days_probed: int  # 検出した一意の開催日キー (race_id[:10]) の数
    discovered_at: str        # ISO 8601


# ── Job info schema ───────────────────────────────────────────────────────────

class JobInfoSchema(BaseModel):
    job_id: str
    type: str
    status: str
    started_at: str
    finished_at: str | None = None
    error: str | None = None
    # 完了時の結果 payload (例: simulation の {"run_id": 42})
    result: dict | None = None


# ── Bet record schemas ────────────────────────────────────────────────────────

BetType = Literal["単勝", "複勝", "枠連", "馬連", "ワイド", "馬単", "三連複", "三連単"]


class BetRecordIn(BaseModel):
    """POST /api/bets リクエストボディ。"""
    race_id: str
    bet_type: BetType
    combo: str
    stake: int = Field(ge=1)
    source: Literal["recommendation", "manual"]
    recommendation_id: int | None = None
    notes: str | None = None


class BetComboIn(BaseModel):
    """一括登録の 1 点（買い目）。"""
    combo: str
    stake: int = Field(ge=1)


class BetRecordBulkIn(BaseModel):
    """POST /api/bets/bulk リクエストボディ。

    流し / ボックス / フォーメーションなど一つの買い方を、展開後の各点
    (combo, stake) のリストとして受け取り、1 トランザクションでまとめて登録する。
    各点は独立した bet_record として保存し、それぞれその場で結果との照合を試みる。
    """
    race_id: str
    bet_type: BetType
    source: Literal["recommendation", "manual"]
    notes: str | None = None
    combos: list[BetComboIn] = Field(min_length=1, max_length=1000)


class BetBulkDeleteIn(BaseModel):
    """POST /api/bets/bulk_delete — 買い方単位などで複数 bet_record をまとめて削除。"""
    ids: list[int] = Field(min_length=1, max_length=2000)


class BetRecordUpdate(BaseModel):
    """PUT /api/bets/{id} リクエストボディ — notes のみ更新可。"""
    notes: str | None = None


class BetRecordOut(BaseModel):
    """GET /api/bets レスポンス — 全カラム。"""
    id: int
    created_at: str
    race_id: str
    bet_type: str
    combo: str
    stake: int
    source: str
    recommendation_id: int | None
    settled_at: str | None
    payout: int | None
    profit: int | None
    notes: str | None
    #: この買い目を登録した時点の条件 (買い目を決めたモデル・確率モデルの有無・
    #: 確信度のしきい値など)。migration 0014 より前の記録は None。
    conditions: dict | None = None


class BetRecordList(BaseModel):
    """GET /api/bets の一覧レスポンスのラッパー。"""
    total: int
    items: list[BetRecordOut]


# ── Bet aggregation schemas ────────────────────────────────────────────────────

class BetSummary(BaseModel):
    """GET /api/bets/summary レスポンス。

    - range_from / range_to は settled_at（確定日）の期間を示す。
    - 期間フィルタは settled_at を基準とする。期間を指定すると未確定（pending）の bet は除外される。
    """
    total_bets: int
    settled_bets: int
    pending_bets: int          # 指定期間内で created かつ settled_at IS NULL の件数
    total_invested: int        # 円
    total_payout: int          # 円
    total_profit: int          # 円
    payback_rate: float        # 回収率 (1.0 = break-even)
    hit_rate: float            # 確定済みのうち payout > 0 の割合
    range_from: str | None     # settled_at フィルタの下限日 (YYYY-MM-DD)
    range_to: str | None       # settled_at フィルタの上限日 (YYYY-MM-DD)


class BetTimeseriesPoint(BaseModel):
    date: str                 # ISO date / year-week / year-month
    invested: int
    payout: int
    profit: int
    cumulative_profit: int    # 累計損益
    bets: int


class BetTimeseries(BaseModel):
    bucket: str               # 'day' | 'week' | 'month'
    points: list[BetTimeseriesPoint]


class BetBreakdownRow(BaseModel):
    group_key: str            # 例 '馬連' / 'G1' / '2024-12' / 'recommendation'
    bets: int
    invested: int
    payout: int
    profit: int
    payback_rate: float
    hit_rate: float


class BetBreakdown(BaseModel):
    group_by: str
    rows: list[BetBreakdownRow]
