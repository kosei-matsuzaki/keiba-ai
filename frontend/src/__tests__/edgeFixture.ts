import type { EdgeBetReport, EdgePeriods, EdgeReport, EdgeRunner, SimulationData } from '../types/api';

export function edgeRunner(over: Partial<EdgeRunner>): EdgeRunner {
  return {
    post_position: 1,
    horse_name: 'テスト馬',
    finish_position: null,
    return_win: null,
    return_place: null,
    win_odds: 5,
    place_low: 1.5,
    place_high: 2.1,
    market_win: 0.16,
    market_top3: 0.4,
    p_win: 0.17,
    p_top3: 0.45,
    place_payout: 1.8,
    ev_win: 0.85,
    ev_place: 0.81,
    pick_win: false,
    pick_place: false,
    factors: { win: [], place: [] },
    ...over,
  };
}

const summary = { bets: 100, stake: 20_000, roi: 1.1, ci: [1.02, 1.18] as [number, number], hit_rate: 0.25 };
const periods: EdgePeriods = {
  chosen: { ...summary, days: 50 },
  later: { ...summary, days: 50, roi: 1.05 },
  recent: { ...summary, days: 50, roi: 0.98 },
  years: [{ year: 2025, ...summary }],
};
const bet = (rule: number): EdgeBetReport => ({
  rule,
  ...periods,
  moved: { picks: 0.968, all: 1.004, spread: 0.12 },
});
const calibration = [
  { low: 0, high: 0.6, expected: 0.53, ...summary, bets: 5000, roi: 0.55 },
  { low: 1, high: 1.1, expected: 1.04, ...summary, bets: 300, roi: 1.02 },
  { low: 1.1, high: 100, expected: 1.2, ...summary, roi: 1.15 },
];
const methods: EdgeReport['methods']['win'] = [
  { method: 'top_pick', ...summary, roi: 0.86 },
  { method: 'value', ...summary },
];
const bands = [
  { low: 0, high: 5, runners: 1000, ...summary, bets: 12 },
  { low: 5, high: 100, runners: 2000, ...summary, bets: 0, roi: null, ci: null },
  { low: 100, high: 1000, runners: 500, ...summary },
];

export const edgeReport: EdgeReport = {
  first_year: 2025,
  last_date: '2025-12-28',
  races: 1000,
  trained_at: '20260101T000000',
  trained_races: 1000,
  features: 200,
  rules: { win: 1, place: 1 },
  methods: { win: methods, place: methods },
  bands: { win: bands, place: bands },
  bets: { win: bet(1), place: bet(1) },
  calibration: { win: calibration, place: calibration },
  minutes: 6,
  later_from: 2018,
  recent_from: 2023,
  combos: { first_year: 2012, bets: { quinella: periods, wide: periods, exacta: periods, trio: periods, trifecta: periods } },
  staking: { bank: 10_000, cap: 0.05, unit: 100 },
};

/** 3 日・3 レース。レース 0 と 1 が東京、2 が中山。レース 2 は馬場状態が分からない。 */
export const simulationData: SimulationData = {
  rules: { win: 1.1, place: 1.05, trio: 1 },
  min_level: 1,
  bank: 10_000,
  max_bank: 30_000,
  share_unit: 100_000,
  days: ['2024-12-01', '2024-12-08', '2025-01-05'],
  races_per_day: [1, 1, 1],
  race_dims: {
    course: { labels: ['東京', '中山'], codes: '001' },
    class: { labels: ['未勝利', 'G1'], codes: '001' },
    surface: { labels: ['芝'], codes: '000' },
    distance: { labels: ['1300m以下'], codes: '000' },
    going: { labels: ['良'], codes: '00-' },
    field: { labels: ['10頭以下'], codes: '000' },
  },
  bet_dims: { odds: ['5倍未満', '5〜10倍'], rank: ['1〜3番人気', '4〜6番人気'] },
  rows: [
    { bet: 'place', race: [0, 1, 0, 1], pay: [24, 0, 11, 15], level: [106, 105, 102, 110], share: [1000, 1000, 1000, 1000], odds: '1101', rank: '1101' },
    { bet: 'win', race: [0, 1], pay: [0, 80], level: [109, 130], share: [1000, 1000], odds: '11', rank: '11' },
    // 3 点目は、基準額が 1 万円なら 0 円、2 万円以上なら 100 円になる
    { bet: 'trio', race: [0, 2, 0], pay: [0, 200, 0], level: [101, 120, 103], share: [500, 2999, 499] },
  ],
};
