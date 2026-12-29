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
  /** 確定した単勝オッズ。 */
  odds_win: number | null;
  /** 確定した複勝オッズの下限と上限。公開用の過去のレースは、送り直すまでこの項目が無い。 */
  odds_place?: [number, number] | null;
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

/** GET /api/races/schedule — 今日以降の開催日程。出馬表が決まる前の日も含む。 */
export interface ScheduleResponse {
  days: {
    date: string;
    courses: string[];
    /** 重賞。格の高い順。 */
    graded: { name: string; grade: string; course: string }[];
  }[];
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

/** まとめて登録する馬券の 1 点。 */
export interface BetPoint {
  bet_type: BetType;
  combo: string;
  stake: number;
  /** recommendation: 購入候補と同じ馬券、manual: それ以外。 */
  source: 'recommendation' | 'manual';
}

/** POST /api/bets/bulk — 1 レースで購入した馬券。券種は混在してよい。 */
export interface BetRecordBulkIn {
  race_id: string;
  notes?: string;
  points: BetPoint[];
  /** 編集で置き換える記録。登録と同時に削除する。 */
  replace_ids?: number[];
}

/** 購入記録に添えるレースの情報。 */
export interface BetRace {
  date: string;
  course: string;
  name: string | null;
  race_class: string | null;
  surface: string;
  distance: number;
  track_condition: string | null;
  n_runners: number | null;
  post_time: string | null;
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
  /** レースを取り込んでいなければ null。 */
  race: BetRace | null;
}

export interface BetRecordList {
  total: number;
  items: BetRecordOut[];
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
/** 連系。馬連、ワイド、馬単、三連複、三連単の順。 */
export type EdgeComboBet = 'quinella' | 'wide' | 'exacta' | 'trio' | 'trifecta';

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
  /** オッズから求めた、市場の予測。 */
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
  /** 購入額 (円)。公開用の過去のレースは、送り直すまでこの項目が無い。 */
  stake_win?: number;
  stake_place?: number;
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
  /** fixed = 発走の約 6 分前のオッズで固定した予測、live = 発走前の最新のオッズ */
  odds: 'fixed' | 'live';
  /** 発走前のオッズの時点 (日本時間)。過去のレースなら null。 */
  odds_at?: string | null;
  /** fixed のとき、オッズが発表されたのは発走の何分前か。 */
  minutes_before?: number | null;
  runners: EdgeRunner[];
  /** 連系の購入候補。公開用の過去のレースは、送り直すまでこの項目が無い。 */
  combos?: EdgeCombo[];
}

export interface EdgeCombo {
  bet: EdgeComboBet;
  /** 馬単と三連単は着順どおり。 */
  numbers: number[];
  ev: number;
  /** 的中した場合の倍率の見込み。単勝の支持率から求めた値で、発表されたオッズではない。 */
  price: number;
  /** 購入額 (円)。 */
  stake: number;
  /** 100 円あたりの払戻。不的中は 0、結果が未確定なら null。 */
  paid: number | null;
}

export interface EdgeDay {
  date: string;
  races: EdgeRace[];
}

export interface EdgeSummary {
  bets: number;
  /** 購入額の合計 (円)。 */
  stake: number;
  roi: number | null;
  ci: [number, number] | null;
  hit_rate: number | null;
}

/** 期間ごとの成績。`days` は検証した開催日の数。 */
export interface EdgePeriods {
  chosen: EdgeSummary & { days: number };
  later: EdgeSummary & { days: number };
  recent: EdgeSummary & { days: number };
  years: (EdgeSummary & { year: number })[];
}

export interface EdgeBetReport extends EdgePeriods {
  rule: number;
  /** 判断した時点から確定までの、オッズの変化の比率。spread は馬ごとのばらつき (対数の標準偏差)。 */
  moved: { picks: number | null; all: number; spread: number };
}

export interface EdgeCalibration extends EdgeSummary {
  low: number;
  high: number;
  /** 期待値の平均。 */
  expected: number;
}

export interface EdgeMethod extends EdgeSummary {
  method: 'favorite' | 'top_pick' | 'flat' | 'first' | 'value';
}

export interface EdgeBand extends EdgeSummary {
  low: number;
  high: number;
  runners: number;
}

export type SimulationBet = EdgeBet | EdgeComboBet;

/** 検証結果を画面で集計するためのデータ。列の意味は backend/src/ai/edge/simulation.py。 */
export interface SimulationData {
  rules: Partial<Record<SimulationBet, number>>;
  min_level: number;
  /** 採用中の基準額 (円)。 */
  bank: number;
  /** 選べる基準額の上限 (円)。 */
  max_bank: number;
  /** `rows` の `share` は、基準額に対する割合にこの値を掛けた整数。 */
  share_unit: number;
  days: string[];
  races_per_day: number[];
  /** 1 レース 1 文字の区分の番号 (36 進)。分類できなければ `-`。 */
  race_dims: Record<
    'course' | 'class' | 'surface' | 'distance' | 'going' | 'field',
    { labels: string[]; codes: string }
  >;
  bet_dims: { odds: string[]; rank: string[] };
  rows: {
    bet: SimulationBet;
    /** 単勝オッズと人気の区分の番号。連系には無い。 */
    odds?: string;
    rank?: string;
    /** レースの番号。前の行からの差。 */
    race: number[];
    /** 100 円あたりの払戻 (10 円単位)。 */
    pay: number[];
    /** 期待値 (0.01 単位、切り捨て)。 */
    level: number[];
    /** 基準額に対する購入額の割合。 */
    share: number[];
  }[];
}

export interface EdgeReport {
  first_year: number;
  last_date: string;
  races: number;
  trained_at: string;
  trained_races: number;
  /** AI の予測に使用する項目の数。 */
  features: number;
  rules: Record<EdgeBet, number>;
  bets: Record<EdgeBet, EdgeBetReport>;
  methods: Record<EdgeBet, EdgeMethod[]>;
  bands: Record<EdgeBet, EdgeBand[]>;
  calibration: Record<EdgeBet, EdgeCalibration[]>;
  /** 成績を分けて示す期間の、最初の年。 */
  later_from: number;
  recent_from: number;
  /** 連系の成績。検証の開始年は、単勝・複勝と違う。 */
  combos?: { first_year: number; bets: Record<EdgeComboBet, EdgePeriods> };
  /** 購入額の決め方。基準額 (円)、1 点の上限の割合、単位 (円)。 */
  staking: { bank: number; cap: number; unit: number };
  /** 購入候補を選んだオッズは、発走の約何分前の値か。 */
  minutes: number;
}
