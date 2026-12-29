import { describe, expect, it } from 'vitest';

import { niceTicks } from '../lib/analysis';
import { decodeSimulation, simulate, type Query } from '../lib/simulation';
import { simulationData } from './edgeFixture';

const sim = decodeSimulation(simulationData);
const run = (q: Partial<Query> = {}, by: Parameters<typeof simulate>[2] = 'course') =>
  simulate(sim, { bank: null, level: null, filters: {}, ...q }, by);

describe('simulate', () => {
  it('券種ごとの採用中の基準で選び、点数・払戻・収支を集計する', () => {
    const { total } = run({ filters: { bet: [1] } });
    // 複勝は期待値 1.05 以上の 3 点 (1.02 の 1 点を除く)。払戻は 2.4 倍と 0 と 1.5 倍
    expect(total).toMatchObject({ bets: 3, hits: 2, profit: 90 });
    expect(total.roi).toBeCloseTo(1.3);
    expect(total.average).toBeCloseTo(1.95);
  });

  it('期待値の下限を変えると、すべての券種に同じ値を当てる', () => {
    expect(run({ level: 100, filters: { bet: [1] } }).total.bets).toBe(4);
    expect(run({ level: 121 }).total.bets).toBe(1); // 単勝の 1.30 のみ
  });

  it('基準額と割合から、100 円単位の購入額を求める', () => {
    // 三連複は 100 円の不的中と、300 円の 20 倍
    const { total } = run({ filters: { bet: [4] } });
    expect(total).toMatchObject({ bets: 2, stake: 400, paid: 6000 });
    expect(total.average).toBeCloseTo(20);
    // 基準額を 3 倍にすると、0 円だった 1 点が加わる。200 円、900 円、100 円
    expect(run({ bank: 30_000, filters: { bet: [4] } }).total).toMatchObject({ bets: 3, stake: 1200, paid: 18_000 });
    expect(run({ bank: 5000, filters: { bet: [4] } }).total).toMatchObject({ bets: 1, stake: 100 });
    // 単勝オッズの分類は無いため、絞り込むと除く
    expect(run({ filters: { bet: [4], odds: [0, 1] } }).total.bets).toBe(0);
  });

  it('内訳は、その分類自身の絞り込みを除いて計算する', () => {
    const r = run({ filters: { bet: [1], course: [1] } });
    expect(r.total.bets).toBe(1);
    expect(r.groups.map((g) => g.bets)).toEqual([2, 1]);
  });

  it('同じ分類の中はいずれか、分類の間はすべてに当てはまるものを残す', () => {
    expect(run({ filters: { bet: [1], course: [0, 1] } }).total.bets).toBe(3);
    expect(run({ filters: { bet: [1], course: [0], class: [1] } }).total.bets).toBe(0);
  });

  it('分類できないレースは、絞り込むと除き、内訳にも含めない', () => {
    const bet = [0, 1];
    expect(run({ filters: { bet } }, 'going').groups.reduce((n, g) => n + g.bets, 0)).toBe(3);
    expect(run({ filters: { bet, going: [0] } }).total.bets).toBe(3);
    expect(run({ filters: { bet } }).total.bets).toBe(4);
  });

  it('的中が少ないうちは区間を出さない', () => {
    const { total } = run({ filters: { bet: [1] } });
    expect(total.hits).toBe(2);
    expect(total.ci).toBeNull();
  });

  it('月ごとの累計と、最大の下落・連続不的中を求める', () => {
    const r = run({ filters: { bet: [1] } });
    // 1 日目に +140 円、2 日目に −100 円、3 日目に +50 円
    expect(r.series).toEqual([
      { at: '2024-12', profit: 40, delta: 40 },
      { at: '2025-01', profit: 90, delta: 50 },
    ]);
    expect(r.total.drawdown).toBe(100);
    expect(r.total.streak).toBe(1);
  });

  it('年で絞り込むと、その年の月のみを返す', () => {
    const r = run({ filters: { bet: [1], year: [1] } });
    expect(r.series).toEqual([{ at: '2025-01', profit: 50, delta: 50 }]);
  });

  it('1 点も無ければ、値を空にする', () => {
    expect(run({ level: 150 }).total).toMatchObject({ bets: 0, roi: null, ci: null, hitRate: null, profit: 0 });
  });
});

describe('niceTicks', () => {
  it('0 を含み、両端の値が収まる', () => {
    for (const values of [[0], [763], [-4690, 120], [76_370, 12], [-30, -10]]) {
      const t = niceTicks(values);
      expect(t).toContain(0);
      expect(t[0]).toBeLessThanOrEqual(Math.min(...values));
      expect(t[t.length - 1]).toBeGreaterThanOrEqual(Math.max(...values));
      expect(t.length).toBeLessThanOrEqual(7);
    }
  });
});
