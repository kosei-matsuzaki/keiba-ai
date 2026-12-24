import type { EdgeBetReport, EdgeReport, EdgeRunner } from '../types/api';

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
    reasons: [],
    ...over,
  };
}

const summary = { bets: 100, roi: 1.1, ci: [1.02, 1.18] as [number, number], hit_rate: 0.25 };
const bet = (rule: number): EdgeBetReport => ({
  rule,
  chosen: { level: rule, ...summary },
  levels: [],
  years: [{ year: 2025, bets: 100, roi: 1.1 }],
  drift: [{ sigma: 0, level: rule, ...summary }],
  profit: [{ month: '2025-01', units: 3 }],
});
const variant = {
  races: 1000,
  bets: { win: bet(1.1), place: bet(1.05) },
  log_loss: { win_market: 1.92, win_model: 1.91, top3_market: 0.4, top3_model: 0.39 },
};
const methods: EdgeReport['methods']['win'] = [
  { method: 'top_pick', ...summary, roi: 0.86 },
  { method: 'full', ...summary },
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
  variants: { full: variant, win_place: variant },
};
