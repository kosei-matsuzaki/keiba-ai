/**
 * TypeScript types mirroring backend/src/keiba_ai/api/schemas.py.
 * Field names use snake_case to match API JSON responses directly.
 */

export interface HealthResponse {
  status: string;
  version: string;
  db_path: string;
  /** PC から最後に更新された時刻。公開用の画面だけが返す。 */
  synced_at?: string | null;
  /** ログイン中の役割。公開用の画面だけが返す。 */
  role?: 'admin' | 'viewer';
}

// ── Race ─────────────────────────────────────────────────────────────────────

export interface EntrySummary {
  horse_id: string;
  horse_name: string | null;
  post_position: number | null;
  jockey_id: string | null;
  jockey_name: string | null;
  trainer_id: string | null;
  age: number | null;
  sex: string | null;
  horse_weight: number | null;
  horse_weight_diff: number | null;
  odds_win: number | null;
  popularity: number | null;
  finish_position: number | null;
}

export interface RaceSummary {
  race_id: string;
  date: string;
  course: string;
  surface: string;
  distance: number;
  race_class: string | null;
  n_runners: number | null;
  name: string | null;
  /** 発走時刻 (日本時間の ISO 8601)。出馬表を取り込むまでは null。 */
  post_time?: string | null;
}

/** 確定払戻 1 行 (100 円あたり)。答え合わせで推奨買い目と照合する。 */
export interface PayoutEntry {
  bet_type: string;
  combo: string;
  amount: number;
  popularity: number | null;
}

export interface RaceDetail extends RaceSummary {
  weather: string | null;
  track_condition: string | null;
  entries: EntrySummary[];
  payout_win: number | null;
  payout_place: string | null;
  /** 全券種の確定払戻。発走前は空。 */
  payouts?: PayoutEntry[];
}

export interface UpcomingRacesResponse {
  races: RaceSummary[];
}

// ── Prediction ────────────────────────────────────────────────────────────────

export interface HorsePrediction {
  horse_id: string;
  score: number;
  win_prob: number;
  place_prob: number;
  top_features: string[];
}

export interface CombinationPrediction {
  combo: string;
  prob: number;
  est_odds: number;
  ev: number;
  post_positions: number[];
}

export interface CombinationPredictions {
  tansho: CombinationPrediction[];     // 単勝
  fukusho: CombinationPrediction[];    // 複勝
  umaren: CombinationPrediction[];     // 馬連
  wide: CombinationPrediction[];       // ワイド
  umatan: CombinationPrediction[];     // 馬単
  sanrenpuku: CombinationPrediction[]; // 三連複
  sanrentan: CombinationPrediction[];  // 三連単
}

/** このレースの予想に使用できる情報の量。新馬戦では履歴特徴を一切使用できない。 */
export interface RaceInfoCoverage {
  n_runners: number;
  n_debut: number;
  debut_ratio: number;
  mean_starts: number;
  is_low_information: boolean;
}

export interface PredictionResponse {
  race_id: string;
  model_id: number;
  predictions: HorsePrediction[];
  combinations: CombinationPredictions | null;
  info_coverage?: RaceInfoCoverage | null;
}

/** カレンダーのセルに表示する重賞 1 レース分。 */
export interface GradedRace {
  race_id: string;
  name: string;
  /** G1 / G2 / G3 / 重賞。格が分からないと重要度を判断できないため、必ず含める。 */
  race_class: string;
  course: string;
}

/** GET /api/races/calendar — カレンダー 1 日分の取り込み状況。 */
export interface CalendarDay {
  date: string;
  /** 取り込んだレース数。 */
  race_count: number;
  /** 着順が確定しているレース数。0 なら出馬表のみ取り込み済みの状態。 */
  result_count: number;
  courses: string[];
  /** その日の G3 以上。格の高い順に並び、同格は race_id 順 = 開催場コード →
   *  レース番号 (レース番号順ではない)。該当するレースが無い日は空。 */
  graded: GradedRace[];
  highlight_race_id: string | null;
  highlight_name: string | null;
  highlight_class: string | null;
}

export interface CalendarResponse {
  /** 1 レース以上ある日のみを含む。含まれない日は未取得。 */
  days: CalendarDay[];
}

/** GET /api/races/coverage — 取り込み済みデータ全体の状況。 */
export interface DataCoverage {
  first_date: string | null;
  last_date: string | null;
  race_count: number;
  result_count: number;
  entry_count: number;
  recent_days_with_data: number;
  recent_days_span: number;
}

export interface TopHorse {
  post_position: number | null;
  horse_name: string | null;
  win_prob: number;
  /** 単勝オッズ。未確定なら null。 */
  odds_win: number | null;
  /** 単勝 EV = win_prob × odds_win。オッズ未確定なら null。 */
  win_ev: number | null;
}

export interface RacePredictionSummary {
  top_horses: TopHorse[];
}

export interface BulkPredictionsResponse {
  predictions: Record<string, RacePredictionSummary>;
}

// ── Metrics ───────────────────────────────────────────────────────────────────

export interface MetricsSummary {
  ndcg1: number | null;
  ndcg3: number | null;
  top1_hit: number | null;
  place_hit: number | null;
  payback_win: number | null;
  payback_place: number | null;
  /** 本命の二値 log-loss（小さいほど良い）。backtest --persist でのみ算出される */
  log_loss: number | null;
  /** 同じレース集合での市場（1/オッズ）の log-loss。モデルの比較対象 */
  market_log_loss: number | null;
  n_races: number | null;
  model_id: number | null;
  /** 'backtest'（実運用の賭けルールで実測）か 'training'（学習時）か。**値により画面のラベルが変わる** */
  source: 'backtest' | 'training' | null;
  eval_start: string | null;
  eval_end: string | null;
}

// ── Model ─────────────────────────────────────────────────────────────────────

export interface ModelMeta {
  id: number;
  created_at: string;
  model_path: string;
  name: string | null;
  train_range: string | null;
  valid_range: string | null;
  params: Record<string, unknown> | null;
  metrics: Record<string, unknown> | null;
  is_active: boolean;
  /** 確率モデル（複勝の確信度・連系の確率）として設定されているか。active とは別の役割 */
  is_probability_model?: boolean;
}

export interface UpdateModelRequest {
  name: string | null;
}

// ── Scraper ───────────────────────────────────────────────────────────────────

export interface DiscoverTodayRaceIdsResponse {
  race_ids: string[];
  /** ISO 8601 timestamp of when the discovery was performed. */
  discovered_at: string;
}

export interface DiscoverThisWeekendRaceIdsResponse {
  race_ids: string[];
  saturday_date: string;   // YYYY-MM-DD
  sunday_date: string;     // YYYY-MM-DD
  total_kaisai_days_probed: number;
  discovered_at: string;   // ISO 8601
}

export interface ScraperStatus {
  stopped: boolean;
  last_fetched_date: string | null;
  missing_dates_count: number | null;
  current_job_id: string | null;
}

export interface JobAccepted {
  job_id: string;
  status: string;
  started_at: string;
}

export interface JobInfo {
  job_id: string;
  type: string;
  status: 'pending' | 'running' | 'completed' | 'success' | 'failed' | string;
  started_at: string;
  finished_at: string | null;
  error: string | null;
  /** 完了時の結果 payload。simulation の場合は { run_id: number }。 */
  result?: Record<string, unknown> | null;
}

export interface ScraperRecentActivity {
  window_minutes: number;
  total_fetched: number;
  ok_count: number;
  error_count: number;
  skipped_count: number;
  rate_per_min: number;
  latest_fetched_at: string | null;
  latest_race_id: string | null;
}

export interface TrainRequest {
  train_end?: string;
  valid_months?: number;
  test_months?: number;
}

export interface ScraperRunRequest {
  date: string; // YYYY-MM-DD（バックエンドで pattern 検証）
  limit?: number;
}

export interface ScraperRunShutubaRequest {
  /** YYYY-MM-DD。race_ids 未指定時は必須。両方指定時は race_ids 優先。 */
  date?: string;
  /** 12 桁 race_id のリスト。指定時はカレンダーの取得を省略する。 */
  race_ids?: string[];
  limit?: number;
}

/** POST /api/scraper/run_results — 期間内の確定レース（結果と確定オッズ）のうち、未取得分のみを取り込む。 */
export interface ScraperRunResultsRequest {
  /** 開始日 YYYY-MM-DD（to とセットで指定）。 */
  from?: string;
  /** 終了日 YYYY-MM-DD。 */
  to?: string;
  /** from/to 未指定時の直近日数（既定 14、最大 90）。 */
  days?: number;
}

// ── Settings ──────────────────────────────────────────────────────────────────

export interface SettingsResponse {
  user_agent: string;
  rate_min_seconds: number;
  rate_max_seconds: number;
  night_min_seconds: number;
  win_min_odds: number;
  scraper_stopped: boolean;
  /** 1 レースに使用できる上限 (円)。使い切る必要はない。 */
  race_budget: number;
  /**
   * 確率モデル（proper scoring rule で学習）のディレクトリ。data/ からの相対パスでも可。
   * 設定すると、複勝の確信度フィルタと連系の確率にこのモデルを使用する。null で無効。
   */
  probability_model_path: string | null;
  /** 複勝を買う下限。確率モデルが算出した、本命の 3 着内率で指定する */
  place_min_hit_prob: number;
  /** 連系を買う確信度の下限 (券種ごと)。下限を超えた買い目のみを買う。 */
  combo_min_hit_prob: Record<string, number>;
}

export interface SettingsUpdate {
  user_agent?: string;
  rate_min_seconds?: number;
  rate_max_seconds?: number;
  night_min_seconds?: number;
  win_min_odds?: number;
  scraper_stopped?: boolean;
  race_budget?: number;
  probability_model_path?: string | null;
  place_min_hit_prob?: number;
  combo_min_hit_prob?: Record<string, number>;
}

// ── Recommendations ───────────────────────────────────────────────────────────

/**
 * est_odds の出所:
 *   confirmed = payouts / entries.odds_win 由来の確定値
 *   scraped   = odds.db に取り込んだ実市場オッズ（全 combo の確定オッズ）
 *   implied   = 単勝オッズから Plackett-Luce で推定した値
 *   unknown   = 推定不能（est_odds は null）
 */
export type EstOddsSource = 'confirmed' | 'scraped' | 'implied' | 'unknown';

export interface RecommendationCandidate {
  bet_type: string;
  combo: string;
  pattern: string;
  /**
   * 画面の「確信度」。その買い目が当たる確率で、買う順序の決定に使用する。意味は全券種で
   * 共通 (単勝=1着 / 複勝=3着以内 / 連系=組合せ的中)。単複は active の確率。
   */
  confidence: number;
  /**
   * 画面の「確率モデル」。confidence と同じ確率を、確率専用モデルで算出した値。複勝を
   * 買うかどうかと点数はこの値で決まる。連系は confidence と同値。確率モデル未設定なら null。
   */
  probability_model_confidence?: number | null;
  /** 推定値を含むオッズ。確定オッズを取得できなければ、単勝オッズから推定した値。 */
  est_odds: number | null;
  /**
   * est_odds の出所。UI でバッジ表示する。
   * 古い API レスポンスとの互換性のため optional だが、
   * 現行のサーバは必ず "confirmed" / "implied" / "unknown" のいずれかを返す。
   */
  est_odds_source?: EstOddsSource;
  /** 期待値 = confidence × est_odds。est_odds が null の場合は null。 */
  ev: number | null;
  stake: number;
  post_positions: number[];
}

export interface RecommendationsResponse {
  race_id: string;
  /** このレースに使用できる上限 (円)。 */
  race_budget: number;
  /** 1 点あたりの金額 (円)。賭け金は必ずこの倍数で、stake / stake_unit が点数。 */
  stake_unit?: number;
  candidates: RecommendationCandidate[];
  /**
   * 'live'    = 当日レースの市場オッズ（entries.odds_win 由来。締切前の単勝オッズ）
   * 'past'    = 確定オッズ（payouts/entries より。外れた combo は null）
   * 'unknown' = オッズの取得待ち、または該当データなし
   */
  odds_source: 'live' | 'past' | 'unknown';
  /** 確率モデルが算出した、AI の本命の 3 着内率。確率モデル未設定なら null */
  place_probability_model_confidence?: number | null;
  /** 複勝を買う下限。上の 3 着内率がこれ未満なら複勝を見送る */
  place_confidence_threshold?: number | null;
}

// ── Bet records ───────────────────────────────────────────────────────────────

export type BetType =
  | '単勝'
  | '複勝'
  | '枠連'
  | '馬連'
  | 'ワイド'
  | '馬単'
  | '三連複'
  | '三連単';

export interface BetRecordIn {
  race_id: string;
  bet_type: BetType;
  combo: string;
  stake: number;
  source: 'recommendation' | 'manual';
  recommendation_id?: number;
  notes?: string;
}

/** 一括登録の 1 点（買い目）。 */
export interface BetComboIn {
  combo: string;
  stake: number;
}

/** POST /api/bets/bulk — 流し/ボックス/フォーメーションを展開した複数点を一括登録する。 */
export interface BetRecordBulkIn {
  race_id: string;
  bet_type: BetType;
  source: 'recommendation' | 'manual';
  notes?: string;
  combos: BetComboIn[];
}

export interface BetRecordOut {
  id: number;
  created_at: string;
  race_id: string;
  bet_type: string;
  combo: string;
  stake: number;
  source: string;
  recommendation_id: number | null;
  settled_at: string | null;
  payout: number | null;
  profit: number | null;
  notes: string | null;
}

export interface BetRecordList {
  total: number;
  items: BetRecordOut[];
}

// ── Bet aggregation ────────────────────────────────────────────────────────────

export interface BetSummary {
  total_bets: number;
  settled_bets: number;
  pending_bets: number;
  total_invested: number;
  total_payout: number;
  total_profit: number;
  payback_rate: number;
  hit_rate: number;
  range_from: string | null;
  range_to: string | null;
}

export interface BetTimeseriesPoint {
  date: string;
  invested: number;
  payout: number;
  profit: number;
  cumulative_profit: number;
  bets: number;
}

export interface BetTimeseries {
  bucket: string;
  points: BetTimeseriesPoint[];
}

export interface BetBreakdownRow {
  group_key: string;
  bets: number;
  invested: number;
  payout: number;
  profit: number;
  payback_rate: number;
  hit_rate: number;
}

export interface BetBreakdown {
  group_by: string;
  rows: BetBreakdownRow[];
}

// ── Simulation (Ledger 「シミュレーション」 タブ) ─────────────────────────────

/** 券種 / クラス / コース別の集計 1 行分。 */
export interface SimulationGroupStats {
  /** 表示用ラベル: bet_type / race_class / course のいずれか */
  label: string;
  n_bets: number;
  invested: number;
  payout: number;
  /** payout / invested。0..∞ */
  payback_rate: number;
  /** hits / n_bets。0..1 */
  hit_rate: number;
}

/** 日次の資産推移ポイント (グラフ表示用)。 */
export interface ProfitPoint {
  date: string;       // YYYY-MM-DD
  profit: number;     // その日の最終 race 後の累計損益 (0 から開始・負の値もある)
  invested: number;   // その日の累計 stake
  payout: number;     // その日の累計 payout (整数化)
  n_bets: number;
}

export interface SimulationConditions {
  /** 確率モデルのディレクトリ名。null なら未使用（active モデルのみで実行） */
  probability_model: string | null;
  /** 複勝を買う確信度の下限。確率モデル未使用なら null */
  place_min_confidence: number | null;
  enabled_bet_types: string[];
  /** 1 レースに使用できる上限 (円)。使い切る必要はない。 */
  race_budget: number;
  /** 連系を買う確信度の下限 (券種ごと)。 */
  combo_min_hit_prob: Record<string, number>;
  /** 単勝を買うオッズの下限。2026-09-05 より前の run には値が無い。 */
  win_min_odds?: number;
  /** 券種ごとに候補として残した組合せの数。値の有無は win_min_odds と同じ。 */
  top_k_combinations?: number | null;
}

export interface SimulationResponse {
  window: { start: string | null; end: string | null };
  model_path: string;
  /** バックテストに使用したモデル (model_runs.id)。 */
  model_run_id: number | null;
  /** 1 レースに使用できる上限 (円)。使い切る必要はない。 */
  race_budget: number;
  /** 期間内の総 race 数 (stake=0 の race も含む) */
  n_races: number;
  /** finish_position が確定し、精算できた race 数 */
  n_settled_races: number;
  /** 期間終了時の累計損益 (0 から開始)。負の値なら期間全体で損失。 */
  final_profit: number;
  /** 期間中の累計損益の最大値。 */
  peak_profit: number;
  summary: SimulationGroupStats;
  by_bet_type: SimulationGroupStats[];
  by_race_class: SimulationGroupStats[];
  by_course: SimulationGroupStats[];
  /** 日次の損益推移 (date 昇順・0 から開始)。 */
  profit_timeseries: ProfitPoint[];
  /**
   * この run の実行条件。設定を変えて再実行したあとも、過去の run の条件を
   * 確認できるように保存している。
   * 古い run（migration 0013 より前）は null で、「条件の記録なし」を表す。
   */
  conditions: SimulationConditions | null;
  /** 期間中の累計損益の最小値 (負の値になりうる)。 */
  trough_profit: number;
  /** 途中で資金切れにならず、最後まで実行するために必要だった金額 (= −trough_profit)。 */
  required_capital: number;
  /** バックエンドが自動保存した行の id。null なら未保存 (旧サーバ互換)。 */
  run_id: number | null;
}

/** 保存済みシミュレーション実行の一覧表示用 (サイズの大きい JSON は含まない)。 */
export interface SimulationRunSummary {
  id: number;
  /** ISO 8601 UTC */
  created_at: string;
  /** バックテストに使用したモデル (model_runs.id)。 */
  model_run_id: number | null;
  race_budget: number;
  window_start: string | null;
  window_end: string | null;
  n_races: number;
  n_settled_races: number;
  final_profit: number;
  peak_profit: number;
}

export interface SimulationRunListResponse {
  runs: SimulationRunSummary[];
  total: number;
}

export interface SimulationRequest {
  start?: string;          // YYYY-MM-DD
  end?: string;            // YYYY-MM-DD
  /**
   * 1 レースに使用できる上限 (円)。**使い切る必要はない。**
   * 実際の賭け金は複勝と連系の確信度の下限によって決まるため、
   * レースごとに変わる。RACE 画面の「使う金額」と同じ意味。
   */
  race_budget: number;
  /** 対象モデル (model_runs.id)。未指定なら active モデル。 */
  model_id?: number;
  /** この実行に限り適用する対象券種。未指定なら設定値 (RACE 画面と同じ意味)。 */
  bet_types?: string[];
}

// ── 馬の過去走 ────────────────────────────────────────────────────────────────

/** 出走馬一覧から取得する「このレースより前」の 1 走。 */
export interface HorsePastRun {
  race_id: string;
  date: string;
  course: string;
  race_name: string | null;
  race_class: string | null;
  surface: string;
  distance: number;
  track_condition: string | null;
  n_runners: number | null;
  post_position: number | null;
  finish_position: number | null;
  odds_win: number | null;
  popularity: number | null;
  jockey_name: string | null;
  weight_carried: number | null;
  horse_weight: number | null;
  finish_time: number | null;
  agari_3f: number | null;
  /** そのレースでの上がり 3F の順位 (1 が最速)。同着は同順位。未計測なら null。 */
  agari_rank: number | null;
  passing: string | null;
  margin: string | null;
}

export interface HorseHistoryResponse {
  horse_id: string;
  /** この日より前の走りのみを含む (当日は含まない)。 */
  before: string | null;
  runs: HorsePastRun[];
}

// ── 割安度モデル (ai/edge) ─────────────────────────────────────────────────────

export type EdgeBet = 'win' | 'place';

export interface EdgeRunner {
  post_position: number;
  horse_name: string | null;
  finish_position: number | null;
  /** 100 円あたりの払戻。外れは 0、結果が未確定なら null。 */
  return_win: number | null;
  return_place: number | null;
  win_odds: number;
  place_low: number;
  place_high: number;
  /** 全券種のオッズから逆算した、市場の見立て。 */
  market_win: number;
  market_top3: number;
  /** AI の見立て。 */
  p_win: number;
  p_top3: number;
  /** 複勝が当たったときの払戻の見込み (倍)。 */
  place_payout: number;
  ev_win: number;
  ev_place: number;
  pick_win: boolean;
  pick_place: boolean;
  /** 市場の見立てからどちらへ動かしたか。正なら高く、負なら低く見ている。 */
  reasons: { label: string; effect: number }[];
}

export interface EdgeRace {
  race_id: string;
  /** walkforward = そのレースより前の年だけで学習した予測 */
  source: 'walkforward' | 'model';
  variant: 'full' | 'win_place';
  odds: 'confirmed' | 'live';
  /** 発走前のオッズの時点 (日本時間)。確定オッズなら null。 */
  odds_at?: string | null;
  runners: EdgeRunner[];
  /** 三連複の買い候補 (試験中)。期待値の高い順。 */
  trio?: EdgeTrio[];
}

export interface EdgeTrio {
  numbers: number[];
  odds: number;
  p: number;
  ev: number;
  /** 100 円あたりの払戻。外れは 0、結果が未確定なら null。 */
  paid: number | null;
}

export interface EdgeDay {
  date: string;
  races: EdgeRace[];
}

export interface EdgeSummary {
  level: number;
  bets: number;
  roi: number | null;
  ci: [number, number] | null;
  hit_rate: number | null;
}

export interface EdgeBetReport {
  rule: number;
  chosen: EdgeSummary;
  levels: EdgeSummary[];
  years: { year: number; bets: number; roi: number }[];
  drift: (EdgeSummary & { sigma: number })[];
  profit: { month: string; units: number }[];
}

/** 買い方と材料を 1 つずつ変えた成績。該当する買い目が無い方法は含まれない。 */
export interface EdgeMethod extends Omit<EdgeSummary, 'level'> {
  method: 'favorite' | 'top_pick' | 'market_only' | 'win_place' | 'full';
}

/** 単勝オッズの帯 (low 以上 high 未満) ごとの、出走馬の数と買い候補の成績。 */
export interface EdgeBand extends Omit<EdgeSummary, 'level'> {
  low: number;
  high: number;
  runners: number;
}

/** 三連複の検証結果。`later` は、条件を選んだ後の年だけの成績。 */
export interface EdgeTrioReport {
  rule: number;
  max_odds: number;
  first_year: number;
  later_from: number;
  days: number;
  chosen: Omit<EdgeSummary, 'level'>;
  later: Omit<EdgeSummary, 'level'>;
  drift: (Omit<EdgeSummary, 'level'> & { sigma: number })[];
}

export interface EdgeReport {
  first_year: number;
  last_date: string;
  trained_at: string;
  trained_races: number;
  rules: Record<EdgeBet, number>;
  methods: Record<EdgeBet, EdgeMethod[]>;
  bands: Record<EdgeBet, EdgeBand[]>;
  trio?: EdgeTrioReport;
  variants: Record<
    'full' | 'win_place',
    {
      races: number;
      bets: Record<EdgeBet, EdgeBetReport>;
      log_loss: {
        win_market: number;
        win_model: number;
        top3_market: number;
        top3_model: number;
      };
    }
  >;
}
