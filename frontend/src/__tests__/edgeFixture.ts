import type { EdgeRunner } from '../types/api';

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
