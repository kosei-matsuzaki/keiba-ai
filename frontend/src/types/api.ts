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

// ── Calendar ──────────────────────────────────────────────────────────────────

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

// ── Scraper ───────────────────────────────────────────────────────────────────

export interface DiscoverTodayRaceIdsResponse {
  race_ids: string[];
  /** ISO 8601 timestamp of when the discovery was performed. */
  discovered_at: string;
}

export interface ScraperStatus {
  stopped: boolean;
  last_fetched_date: string | null;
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

/** 日次の資産推移ポイント (グラフ表示用)。 */
export interface ProfitPoint {
  date: string;       // YYYY-MM-DD
  profit: number;     // その日の最終 race 後の累計損益 (0 から開始・負の値もある)
  invested: number;   // その日の累計 stake
  payout: number;     // その日の累計 payout (整数化)
  n_bets: number;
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

// ── Edge モデル (ai/edge) ─────────────────────────────────────────────────────

export type EdgeBet = 'win' | 'place';

export interface EdgeRunner {
  post_position: number;
  horse_name: string | null;
  finish_position: number | null;
  /** 100 円あたりの払戻。不的中は 0、結果が未確定なら null。 */
  return_win: number | null;
  return_place: number | null;
  win_odds: number;
  place_low: number;
  place_high: number;
  /** 全券種のオッズから逆算した、市場の予測。 */
  market_win: number;
  market_top3: number;
  /** AI の予測。 */
  p_win: number;
  p_top3: number;
  /** 複勝が当たったときの払戻の見込み (倍)。 */
  place_payout: number;
  ev_win: number;
  ev_place: number;
  pick_win: boolean;
  pick_place: boolean;
  /**
   * AI の予測と市場の予測の差のうち、影響の大きい要因。effect の単位は確率。
   * 公開用の過去のレースは、送り直すまで以前の形のままで、この項目が無い。
   */
  factors?: Record<EdgeBet, { label: string; effect: number }[]>;
}

export interface EdgeRace {
  race_id: string;
  /** walkforward = そのレースより前の年だけで学習した予測 */
  source: 'walkforward' | 'model';
  variant: 'full' | 'win_place';
  /** fixed = 発走の約 6 分前のオッズで固定した予測、live = 発走前の最新のオッズ */
  odds: 'fixed' | 'live' | 'confirmed';
  /** 発走前のオッズの時点 (日本時間)。確定オッズなら null。 */
  odds_at?: string | null;
  /** fixed のとき、オッズが発表されたのは発走の何分前か。 */
  minutes_before?: number | null;
  runners: EdgeRunner[];
  /** 三連複の購入候補 (試験中)。期待値の高い順。 */
  trio?: EdgeTrio[];
}

export interface EdgeTrio {
  numbers: number[];
  odds: number;
  p: number;
  ev: number;
  /** 100 円あたりの払戻。不的中は 0、結果が未確定なら null。 */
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
  /** 同じレースを、判断する時点だけ変えて選んだ場合の成績。早い順で、0 は確定オッズ。 */
  timing: (EdgeSummary & { minutes: number })[];
  profit: { month: string; units: number }[];
}

/** 購入方法と材料を 1 つずつ変えた成績。該当する買い目が無い方法は含まれない。 */
export interface EdgeMethod extends Omit<EdgeSummary, 'level'> {
  method: 'favorite' | 'top_pick' | 'market_only' | 'win_place' | 'full';
}

/** 単勝オッズの帯 (low 以上 high 未満) ごとの、出走馬の数と購入候補の成績。 */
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

export type SimulationBet = EdgeBet;
/** edge: 期待値で選んだ購入候補、top_pick: AI の本命、favorite: 1番人気。 */
export type SimulationMethod = 'edge' | 'top_pick' | 'favorite';

/** 検証結果を画面で集計するためのデータ。列の意味は backend/src/ai/edge/simulation.py。 */
export interface SimulationData {
  rules: Partial<Record<SimulationBet, number>>;
  min_level: number;
  days: string[];
  races_per_day: number[];
  /** 1 レース 1 文字の区分の番号 (36 進)。分類できなければ `-`。 */
  race_dims: Record<
    'course' | 'class' | 'surface' | 'distance' | 'going' | 'field',
    { labels: string[]; codes: string }
  >;
  bet_dims: { odds: string[]; rank: string[] };
  rows: {
    method: SimulationMethod;
    bet: SimulationBet;
    odds: string;
    rank: string;
    /** レースの番号。前の行からの差。 */
    race: number[];
    /** 100 円あたりの払戻 (10 円単位)。 */
    pay: number[];
    /** 期待値 (0.01 単位、切り捨て)。 */
    level?: number[];
  }[];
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
  /** 成績を示す型。過去の推移が提供されている単勝・複勝のオッズだけを使う。 */
  main: 'full' | 'win_place';
  /** 購入候補を選んだオッズは、発走の約何分前の値か。 */
  minutes: number;
  variants: Partial<Record<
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
  >>;
}
