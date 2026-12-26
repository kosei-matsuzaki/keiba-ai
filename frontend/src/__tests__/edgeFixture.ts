import type { EdgeBetReport, EdgeReport, EdgeRunner, SimulationData } from '../types/api';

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

const summary = { bets: 100, roi: 1.1, ci: [1.02, 1.18] as [number, number], hit_rate: 0.25 };
const bet = (rule: number): EdgeBetReport => ({
  rule,
  chosen: { level: rule, ...summary },
  levels: [],
  years: [{ year: 2025, bets: 100, roi: 1.1 }],
  timing: [
    { minutes: 11, level: rule, ...summary, bets: 400, roi: 0.95 },
    { minutes: 6, level: rule, ...summary, bets: 200, roi: 1.02 },
    { minutes: 0, level: rule, ...summary },
  ],
  profit: [{ month: '2025-01', units: 3 }],
});
const variant = {
  races: 1000,
  bets: { win: bet(1.1), place: bet(1.05) },
  log_loss: { win_market: 1.92, win_model: 1.91, top3_market: 0.4, top3_model: 0.39 },
};
const methods: EdgeReport['methods']['win'] = [
  { method: 'top_pick', ...summary, roi: 0.86 },
  { method: 'win_place', ...summary },
];
const bands = [
  { low: 0, high: 5, runners: 1000, ...summary, bets: 12 },
  { low: 5, high: 60, runners: 2000, ...summary, bets: 0, roi: null, ci: null },
];

export const edgeReport: EdgeReport = {
  first_year: 2025,
  last_date: '2025-12-28',
  trained_at: '20260101T000000',
  trained_races: 1000,
  rules: { win: 1.1, place: 1.05 },
  methods: { win: methods, place: methods },
  bands: { win: bands, place: bands },
  main: 'win_place',
  minutes: 6,
  variants: { win_place: variant },
};

/** 3 日・3 レース。レース 0 と 1 が東京、2 が中山。レース 2 は馬場状態が分からない。 */
export const simulationData: SimulationData = {
  rules: { win: 1.1, place: 1.05 },
  min_level: 1,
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
    { method: 'edge', bet: 'place', race: [0, 1, 0, 1], pay: [24, 0, 11, 15], level: [106, 105, 102, 110], odds: '1101', rank: '1101' },
    { method: 'edge', bet: 'win', race: [0, 1], pay: [0, 80], level: [109, 130], odds: '11', rank: '11' },
    { method: 'favorite', bet: 'win', race: [0, 1, 1], pay: [18, 0, 0], odds: '000', rank: '000' },
  ],
};
