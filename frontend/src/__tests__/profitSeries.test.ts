import { describe, it, expect } from 'vitest';

import { visibleProfitPoints } from '../lib/profitSeries';
import type { BetTimeseriesPoint } from '../types/api';

function pt(date: string, bets: number, cumulative_profit: number): BetTimeseriesPoint {
  return { date, invested: 0, payout: 0, profit: 0, cumulative_profit, bets };
}

describe('visibleProfitPoints', () => {
  it('購入のない日を除外する', () => {
    // 競馬は土日開催のため、API が 0 で埋めた点をそのまま描画すると 8 割以上が横ばいの
    // 平日になり、線が階段状になって読み取れない (実データで 12ヶ月 372 点中、買った日は 53 点)。
    const points = [
      pt('2024-06-01', 3, 2000),
      pt('2024-06-02', 0, 2000),
      pt('2024-06-03', 0, 2000),
      pt('2024-06-08', 2, 0),
    ];
    expect(visibleProfitPoints(points).map((p) => p.date)).toEqual([
      '2024-06-01',
      '2024-06-08',
    ]);
  });

  it('累計損益はそのまま引き継ぐ (除外した日の分を再加算しない)', () => {
    // 除外するのは点のみで、値は API が計算した累計をそのまま使用する。
    const points = [pt('2024-06-01', 3, 2000), pt('2024-06-02', 0, 2000), pt('2024-06-08', 2, -500)];
    expect(visibleProfitPoints(points).map((p) => p.cumulative_profit)).toEqual([2000, -500]);
  });

  it('1 日も買っていなければ空にする (呼び出し側が記録を促す文言を表示する)', () => {
    expect(visibleProfitPoints([pt('2024-06-01', 0, 0), pt('2024-06-02', 0, 0)])).toEqual([]);
  });
});
