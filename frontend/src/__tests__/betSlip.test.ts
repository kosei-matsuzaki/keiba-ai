import { describe, expect, it } from 'vitest';

import { changesOf, clearLine, combosOf, draftOf, emptyDraft, hasCandidate, hintOf, linesOf, toggleCandidate, methodsOf, selectionOf, withColumn, withMethod, withStake, type Slip, type SlipType } from '../lib/betSlip';
import { betOf, raceOf } from './betFixture';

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

describe('記録済みの馬券の編集', () => {
  const race = raceOf(1, '10:00');
  const saved = (bet_type: string, combos: string[], stake = 100) => combos.map((combo) => betOf({ bet_type, combo, stake }));

  it('買い方の形に戻し、何も変えなければ差が無い', () => {
    const trio = pick('三連複', [[1, 2], [3, 4, 5, 6]], withMethod({}, '三連複', 'nagashi'));
    const bets = [
      ...saved('三連複', combosOf(trio, '三連複').map((c) => c.replace(/-/g, ' - '))),
      ...saved('三連単', combosOf(pick('三連単', [[1], [2, 3], [2, 3, 4]]), '三連単'), 200),
      ...saved('馬連', ['1-2', '3-4']),
      ...saved('馬連', ['5-6'], 700),
      ...saved('単勝', ['4', '9']),
      ...saved('単勝', ['7'], 500),
    ];
    const draft = draftOf(race, bets);
    expect(selectionOf(draft.slip, '三連複').method).toBe('nagashi');
    expect(linesOf(draft).filter((l) => l.type === '三連単').map((l) => [l.combos.length, l.stake, l.own])).toEqual([[4, 200, false]]);
    expect(linesOf(draft).filter((l) => l.type === '単勝').map((l) => [l.combos.join(), l.stake])).toEqual([['7', 500], ['4,9', 100]]);
    expect(changesOf(bets, linesOf(draft))).toEqual({ removed: [], added: [] });
  });

  it('外した買い目と金額を変えた買い目だけを差にし、枠連は残す', () => {
    const bets = [...saved('複勝', ['3', '5']), ...saved('馬連', ['1-2'], 300), ...saved('枠連', ['1-1'])];
    const draft = draftOf(race, bets);
    const pair = linesOf(draft).find((l) => l.type === '馬連')!;
    const next = { ...withStake(draft, pair, 500), slip: { ...draft.slip, ...pick('複勝', [[3]]) } };
    expect(changesOf(bets, linesOf(next))).toEqual({
      removed: [bets[1].id, bets[2].id],
      added: [{ type: '馬連', combo: '1-2', stake: 500 }],
    });
  });
});
