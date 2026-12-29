import { describe, expect, it } from 'vitest';

import {
  activate, changesOf, clearLine, columnsOf, combosOf, draftOf, draftWith, emptyDraft, hintOf, linesOf, methodsOf, slipOf, splitLine,
  withColumn, withMethod, withSlip, withStake, type Draft, type Slip, type SlipType,
} from '../lib/betSlip';
import { betOf, raceOf } from './betFixture';

const pick = (type: SlipType, columns: number[][], slip: Slip = {}) =>
  columns.reduce((s, horses, i) => withColumn(s, type, i, horses), slip);

const race = raceOf(1, '10:00');
const columnsFor = (type: SlipType) => columnsOf(type, 'formation');
const rows = (d: Draft) => linesOf(d).map((l) => [l.type, l.text, l.stake]);

describe('記録する馬券の選択', () => {
  it('単勝と複勝は、選んだ馬の数だけ買い目になる', () => {
    expect(combosOf(pick('複勝', [[3, 10]]), '複勝')).toEqual(['3', '10']);
  });

  it('フォーメーションは、同じ馬の重複と、順番だけが違う組を除く', () => {
    expect(combosOf(pick('馬連', [[1, 2], [1, 2, 3]]), '馬連').sort()).toEqual(['1-2', '1-3', '2-3']);
    expect(combosOf(pick('馬単', [[1, 2], [1, 2]]), '馬単')).toHaveLength(2);
  });

  it('三連複の軸ながしは、軸 2 頭と相手 1 頭ずつの組になる', () => {
    const slip = pick('三連複', [[1, 2], [3, 4, 5]], withMethod({}, '三連複', 'nagashi'));
    expect(combosOf(slip, '三連複').sort()).toEqual(['1-2-3', '1-2-4', '1-2-5']);
  });

  it('買い方を変えて戻すと、前に選んだ馬が残っている', () => {
    const slip = pick('馬連', [[1], [2, 3]]);
    const box = withMethod(slip, '馬連', 'box');
    expect(combosOf(box, '馬連')).toEqual([]);
    expect(combosOf(withMethod(box, '馬連', 'formation'), '馬連')).toHaveLength(2);
  });

  it('買い目ができるまで、次に選ぶものを案内する', () => {
    expect(hintOf({}, '馬連')).toBeNull();
    expect(hintOf(pick('馬連', [[1]]), '馬連')).toBe('2頭目の馬を選ぶと、買い目ができます。');
    expect(hintOf(pick('馬連', [[1], [2]]), '馬連')).toBeNull();
    expect(hintOf(pick('三連複', [[1, 2]], withMethod({}, '三連複', 'box')), '三連複')).toMatch(/^3頭以上/);
  });

  it('購入候補は 1 点ずつの行にし、ほかの買い目と別の金額にする', () => {
    const draft = draftWith(race, [
      { type: '馬連', combo: '1-2', ev: 1.1, stake: 300 },
      { type: '単勝', combo: '4', ev: 1.2, stake: 200 },
    ]);
    expect(rows(draft)).toEqual([['単勝', '4', 200], ['馬連', '1-2', 300]]);
    const more = withSlip(activate(draft, '馬連'), (now) => pick('馬連', [[1], [3, 6]], now));
    expect(rows(more)).toEqual([['単勝', '4', 200], ['馬連', '1-2', 300], ['馬連', '1 - 3,6', 100]]);
    expect(rows(clearLine(more, linesOf(more)[1]))).toEqual([['単勝', '4', 200], ['馬連', '1 - 3,6', 100]]);
  });

  it('同じ券種で、離れた買い目を別々に選び、金額も分けられる', () => {
    let draft = withSlip(emptyDraft(race), (now) => pick('馬連', [[1], [2]], now));
    draft = withStake(draft, linesOf(draft)[0], 500);
    draft = activate(draft, '馬連');
    expect(combosOf(slipOf(draft), '馬連')).toEqual([]);
    draft = withSlip(draft, (now) => pick('馬連', [[3], [4]], now));
    // 金額は直前の買い目から引き継ぎ、変えても前の買い目には影響しない
    draft = withStake(draft, linesOf(draft)[1], 200);
    expect(rows(draft)).toEqual([['馬連', '1-2', 500], ['馬連', '3-4', 200]]);
    // 前の買い目に戻って選び直しても、並び順は変わらない
    draft = activate(draft, '馬連', linesOf(draft)[0].group);
    draft = withSlip(draft, (now) => withColumn(now, '馬連', 1, [5]));
    expect(rows(draft)).toEqual([['馬連', '1-5', 500], ['馬連', '3-4', 200]]);
  });

  it('単勝の金額は、馬ごとに分けて決められる', () => {
    const draft = withSlip(emptyDraft(race), (now) => pick('単勝', [[1, 3]], now));
    expect(rows(draft)).toEqual([['単勝', '1、3', 100]]);
    const each = splitLine(draft, linesOf(draft)[0]);
    expect(rows(withStake(each, linesOf(each)[0], 500))).toEqual([['単勝', '1', 500], ['単勝', '3', 100]]);
  });

  it('軸ながしを選べるのは三連複だけとする', () => {
    expect(methodsOf('単勝')).toEqual(['formation']);
    expect(methodsOf('三連単')).not.toContain('nagashi');
    expect(methodsOf('三連複')).toContain('nagashi');
  });
});

describe('記録済みの馬券の編集', () => {
  const saved = (bet_type: string, combos: string[], stake = 100) => combos.map((combo) => betOf({ bet_type, combo, stake }));

  it('買い方の形に戻し、何も変えなければ差が無い', () => {
    const trio = pick('三連複', [[1, 2], [3, 4, 5, 6]], withMethod({}, '三連複', 'nagashi'));
    const bets = [
      ...saved('三連複', combosOf(trio, '三連複').map((c) => c.replace(/-/g, ' - '))),
      ...saved('三連単', combosOf(pick('三連単', [[1], [2, 3], [2, 3, 4]]), '三連単'), 200),
      ...saved('馬連', ['1-2', '3-4']),
      ...saved('馬連', ['5-6'], 700),
      // 同じ買い目を 2 回購入した記録
      ...saved('馬連', ['1-2']),
      ...saved('複勝', ['8', '8']),
      ...saved('単勝', ['4', '9']),
      ...saved('単勝', ['7'], 500),
    ];
    const draft = draftOf(race, bets);
    expect(rows(draft)).toEqual([
      ['単勝', '4', 100], ['単勝', '9', 100], ['単勝', '7', 500], ['複勝', '8', 200],
      ['馬連', '1-2', 100], ['馬連', '3-4', 100], ['馬連', '5-6', 700], ['馬連', '1-2', 100],
      ['三連複', '軸 1,2 相手 3,4,5,6', 100], ['三連単', '1 → 2,3 → 2,3,4', 200],
    ]);
    // 開いたときは、最初の買い目を馬の一覧に示す
    expect(combosOf(slipOf(draft), '馬連')).toEqual(['1-2']);
    expect(changesOf(bets, linesOf(draft))).toEqual({ removed: [], added: [] });
  });

  it('外した買い目と金額を変えた買い目だけを差にし、枠連は残す', () => {
    const bets = [...saved('複勝', ['3', '5']), ...saved('馬連', ['1-2'], 300), ...saved('枠連', ['1-1'])];
    const draft = draftOf(race, bets);
    const pair = linesOf(draft).find((l) => l.type === '馬連')!;
    const next = withSlip(withStake(draft, pair, 500), (now) => withColumn(now, '複勝', 0, [3]));
    expect(changesOf(bets, linesOf(next))).toEqual({
      removed: [bets[1].id, bets[2].id],
      added: [{ type: '馬連', combo: '1-2', stake: 500 }],
    });
  });

  it('どんな買い目の組でも、開いただけでは変わらない', () => {
    // 結果が毎回同じになる乱数
    let seed = 11;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let i = 0; i < 200; i++) {
      const type = (['馬連', '馬単', '三連複', '三連単'] as const)[i % 4];
      const all = combosOf(pick(type, columnsFor(type).map(() => [1, 2, 3, 4, 5])), type);
      const bets = all.filter(() => random() < 0.4).flatMap((c) => saved(type, [c], random() < 0.7 ? 100 : 300));
      expect(changesOf(bets, linesOf(draftOf(race, bets)))).toEqual({ removed: [], added: [] });
    }
  });
});
