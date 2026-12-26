import { describe, expect, it } from 'vitest';

import { aggregate } from '../lib/analysis';
import { buildLedger, dayOf, groupByDay, groupByRace, matching, sumOf, toCsv } from '../lib/ledger';
import { betOf } from './betFixture';

const race = betOf().race!;
const bets = [
  betOf({ bet_type: '複勝', combo: '10', paid: 150 }),
  betOf({ bet_type: '単勝', combo: '5', stake: 200, paid: 0, source: 'recommendation' }),
  betOf({ bet_type: '複勝', combo: '5', paid: 0 }),
  betOf({
    race_id: '202605040901', bet_type: '三連複', combo: '1-2-3', paid: 0,
    race: { ...race, date: '2026-09-05', course: '東京', surface: 'ダ', distance: 2100, race_class: 'Listed', track_condition: '不' },
  }),
  betOf({ race_id: '202606050812', bet_type: '単勝', combo: '1' }),
];

describe('buildLedger', () => {
  const ledger = buildLedger(bets);

  it('区分は記録にあるものだけを、決まった順に並べる', () => {
    expect(ledger.labels.bet).toEqual(['単勝', '複勝', '三連複']);
    expect(ledger.labels.month).toEqual(['2026年9月', '2026年12月']);
    expect(ledger.labels.course).toEqual(['東京', '中山']);
    expect(ledger.labels.class).toEqual(['オープン・L', 'G3']);
    expect(ledger.labels.surface).toEqual(['芝', 'ダート']);
    expect(ledger.labels.distance).toEqual(['1400〜1600m', '2100m以上']);
    expect(ledger.labels.going).toEqual(['良', '不良']);
    expect(ledger.labels.source).toEqual(['購入候補', '自分の判断']);
  });

  it('確定した記録だけを、実際の購入額で集計する', () => {
    const { total, series, groups } = aggregate(ledger.table, {}, 'bet', 'day');
    expect(total).toMatchObject({ bets: 4, hits: 1, stake: 500, paid: 150, profit: -350 });
    expect(total.roi).toBeCloseTo(0.3);
    expect(series).toEqual([
      { at: '2026-09-05', profit: -100, delta: -100 },
      { at: '2026-12-26', profit: -350, delta: -250 },
    ]);
    expect(groups.map((g) => g.bets)).toEqual([1, 2, 1]);
  });

  it('絞り込んだ明細には、結果待ちの記録も含める', () => {
    const win = matching(ledger, { bet: [0] });
    expect(win.map((b) => b.race_id)).toEqual(['202606050811', '202606050812']);
    expect(sumOf(win)).toEqual({ points: 2, stake: 300, paid: 0, pending: 1, profit: -200 });
  });

  it('レースの情報が無い記録は、レース ID と記録した日 (日本時間) で補う', () => {
    const bare = betOf({ race: null, created_at: '2026-12-26T16:00:00Z' });
    expect(dayOf(bare)).toBe('2026-12-27');
    const { labels } = buildLedger([bare]);
    expect(labels.course).toEqual(['中山']);
    expect(labels.class).toEqual([]);
  });
});

describe('groupByRace', () => {
  it('1 レースの馬券を券種ごとにまとめ、買い目は馬番の順に並べる', () => {
    const [first, second] = groupByRace(bets.slice(0, 3).concat(bets[4]));
    expect([first.label, first.name, second.label]).toEqual(['中山11R', 'テストステークス', '中山12R']);
    expect(first.types.map((t) => [t.type, t.bets.map((b) => b.combo)])).toEqual([
      ['単勝', ['5']],
      ['複勝', ['5', '10']],
    ]);
    expect(first.sum).toMatchObject({ points: 3, stake: 400, profit: -250 });
    expect(second.sum.profit).toBeNull();
  });
});

describe('toCsv', () => {
  it('新しい日から並べ、結果待ちの払戻は空にし、カンマを含む値を引用符で囲む', () => {
    const named = betOf({ paid: 0, race: { ...race, date: '2025-01-05', name: 'A,B' } });
    const lines = toCsv([named, bets[4]]).split('\r\n');
    expect(lines[0].startsWith('\uFEFF開催日,競馬場,R')).toBe(true);
    expect(lines[1]).toMatch(/^2026-12-26,中山,12,.*,単勝,1,100,,,自分の判断,/);
    // 記録日時は UTC で保存されているため、日本時間に直す
    expect(lines[2]).toMatch(/^2025-01-05,中山,11,"A,B",複勝,5,100,0,-100,.*,2026-12-26 16:00$/);
    expect(groupByDay([named, bets[4]]).map((d) => d.date)).toEqual(['2026-12-26', '2025-01-05']);
  });
});
