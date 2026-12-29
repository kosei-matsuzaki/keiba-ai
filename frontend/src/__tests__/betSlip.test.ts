import { describe, expect, it } from 'vitest';

import { clearLine, combosOf, emptyDraft, hasCandidate, hintOf, linesOf, toggleCandidate, methodsOf, withColumn, withMethod, withStake, type Slip, type SlipType } from '../lib/betSlip';
import { raceOf } from './betFixture';

const pick = (type: SlipType, columns: number[][], slip: Slip = {}) =>
  columns.reduce((s, horses, i) => withColumn(s, type, i, horses), slip);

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

  it('購入候補は 1 点ずつの行にし、消しても、ほかの買い目を残す', () => {
    const [a, b] = [
      { type: '馬連' as const, combo: '1-2', ev: 1.1, stake: 300 },
      { type: '馬連' as const, combo: '4-5', ev: 1.2, stake: 200 },
    ];
    const draft = [a, b].reduce(toggleCandidate, { ...emptyDraft(raceOf(1, '10:00')), slip: pick('馬連', [[1], [3, 6]]) });
    expect(linesOf(draft).map((l) => [l.combos.join(), l.stake])).toEqual([['1-2', 300], ['4-5', 200], ['1-3,1-6', 100]]);
    const [first, , rest] = linesOf(draft);
    expect(linesOf(withStake(draft, first, 500))[0].stake).toBe(500);
    expect(linesOf(clearLine(draft, rest)).map((l) => l.combos.join())).toEqual(['1-2', '4-5']);
    const left = clearLine(draft, first);
    expect(linesOf(left).map((l) => l.combos.join())).toEqual(['4-5', '1-3,1-6']);
    expect(hasCandidate(left, a)).toBe(false);
  });

  it('軸ながしを選べるのは三連複だけとする', () => {
    expect(methodsOf('単勝')).toEqual(['formation']);
    expect(methodsOf('三連単')).not.toContain('nagashi');
    expect(methodsOf('三連複')).toContain('nagashi');
  });
});
