import { describe, expect, it } from 'vitest';

import {
  addPending, changesOf, columnsOf, combosOf, draftOf, draftWith, emptyDraft, hintOf, isAxis, linesOf, nagashiFor, pickedOf,
  removeItem, replaceItem, selectionOf, toggleHorse, waysOf, withColumn, withMethod, type Draft, type Slip, type SlipMethod,
  type SlipType,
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

  it.each<[SlipType, SlipMethod, number[][], string, string[]]>([
    ['馬連', 'axis1', [[5], [1, 2]], '軸 5 相手 1,2', ['1-5', '2-5']],
    ['馬単', 'first', [[5], [1, 2]], '1着 5 相手 1,2', ['5→1', '5→2']],
    ['馬単', 'second', [[5], [1, 2]], '2着 5 相手 1,2', ['1→5', '2→5']],
    ['馬単', 'multi1', [[5], [1, 2]], 'マルチ 軸 5 相手 1,2', ['1→5', '2→5', '5→1', '5→2']],
    ['三連複', 'axis1', [[5], [1, 2, 3]], '軸 5 相手 1,2,3', ['1-2-5', '1-3-5', '2-3-5']],
    ['三連複', 'axis2', [[1, 2], [3, 4]], '軸 1,2 相手 3,4', ['1-2-3', '1-2-4']],
    ['三連単', 'third', [[5], [1, 2]], '3着 5 相手 1,2', ['1→2→5', '2→1→5']],
    ['三連単', 'firstThird', [[5], [6], [1, 2]], '1着 5 3着 6 相手 1,2', ['5→1→6', '5→2→6']],
    ['三連単', 'multi2', [[5, 6], [1]], 'マルチ 軸 5,6 相手 1', ['1→5→6', '1→6→5', '5→1→6', '5→6→1', '6→1→5', '6→5→1']],
  ])('%s のながし (%s)', (type, method, columns, text, combos) => {
    const slip = pick(type, columns, withMethod({}, type, method));
    expect(combosOf(slip, type).sort()).toEqual(combos);
    expect(rows(addPending({ ...emptyDraft(race), pending: slip }, [type], 100))).toEqual([[type, text, 100]]);
  });

  it('ながしは、軸の頭数を守り、軸の馬を相手から除く', () => {
    let slip = withMethod({}, '三連単', 'firstSecond');
    const tap = (column: number, no: number) => (slip = toggleHorse(slip, '三連単', column, no));
    tap(0, 1);
    tap(0, 2); // 1 頭しか選べないので入れ替わる
    tap(1, 3);
    for (const n of [2, 4, 5]) tap(2, n);
    expect(pickedOf(slip, '三連単').slice(0, 2)).toEqual([[2], [3]]);
    expect([2, 3, 4].map((n) => isAxis(slip, '三連単', 2, n))).toEqual([true, true, false]);
    expect(combosOf(slip, '三連単')).toEqual(['2→3→4', '2→3→5']);
    tap(1, 2); // 同じ馬を 2 つの着順には置けない
    expect(pickedOf(slip, '三連単').slice(0, 2)).toEqual([[], [2]]);
    // 種類を変えても、軸と相手は残る
    slip = withMethod(slip, '三連単', 'multi1');
    expect(pickedOf(slip, '三連単')).toEqual([[2], [2, 4, 5]]);
    expect(combosOf(slip, '三連単')).toHaveLength(6);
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
    const two = withMethod({}, '三連複', 'axis2');
    expect(hintOf(pick('三連複', [[1]], two), '三連複')).toBe('軸を2頭選ぶと、買い目ができます。');
    expect(hintOf(pick('三連複', [[1, 2]], two), '三連複')).toBe('相手を1頭以上選ぶと、買い目ができます。');
  });

  it('選んだ馬を一覧に追加すると、選択を空にして、続けて別の馬を選べる', () => {
    let draft = { ...draftWith(race, [{ type: '馬連', combo: '1-2', ev: 1.1, stake: 300 }]), pending: pick('馬連', [[3], [4, 5]]) };
    draft = addPending(draft, ['馬連'], 200);
    expect(rows(draft)).toEqual([['馬連', '1-2', 300], ['馬連', '3 - 4,5', 200]]);
    expect(combosOf(draft.pending, '馬連')).toEqual([]);
    // 買い目ができていなければ、何も追加しない
    expect(addPending({ ...draft, pending: pick('馬連', [[3]]) }, ['馬連'], 200).items).toHaveLength(2);
  });

  it('単勝と複勝は、まとめて選んでも別の項目にする', () => {
    const draft = addPending({ ...emptyDraft(race), pending: pick('複勝', [[1, 3]], pick('単勝', [[1]])) }, ['単勝', '複勝'], 500);
    expect(rows(draft)).toEqual([['単勝', '1', 500], ['複勝', '1,3', 500]]);
  });

  it('続けて追加するときは、直前と同じ買い方から始める', () => {
    const draft = addPending({ ...emptyDraft(race), pending: pick('馬連', [[1, 2, 3]], withMethod({}, '馬連', 'box')) }, ['馬連'], 100);
    expect(rows(draft)).toEqual([['馬連', 'ボックス 1,2,3', 100]]);
    expect(selectionOf(draft.pending, '馬連').method).toBe('box');
  });

  it('項目を変更しても並び順は変わらず、ほかの項目に影響しない', () => {
    const draft = draftWith(race, [
      { type: '馬連', combo: '1-2', ev: 1.1, stake: 300 },
      { type: '馬連', combo: '3-4', ev: 1.1, stake: 300 },
    ]);
    const [first] = linesOf(draft);
    const next = replaceItem(draft, first.id, selectionOf(pick('馬連', [[1], [5]]), '馬連'), 500);
    expect(rows(next)).toEqual([['馬連', '1-5', 500], ['馬連', '3-4', 300]]);
    expect(rows(removeItem(next, first.id))).toEqual([['馬連', '3-4', 300]]);
  });

  it('券種ごとに、選べる買い方が決まっている', () => {
    expect(waysOf('単勝')).toEqual(['formation']);
    expect(waysOf('ワイド')).toEqual(['formation', 'nagashi', 'box']);
    expect(nagashiFor('三連複').map((x) => x.label)).toEqual(['軸1頭', '軸2頭']);
    expect(nagashiFor('馬単').map((x) => x.label)).toEqual(['1着', '2着', '軸1頭マルチ']);
    expect(nagashiFor('三連単')).toHaveLength(8);
  });
});

describe('記録済みの馬券の編集', () => {
  const saved = (bet_type: string, combos: string[], stake = 100) => combos.map((combo) => betOf({ bet_type, combo, stake }));

  it('買い方の形に戻し、何も変えなければ差が無い', () => {
    const trio = pick('三連複', [[1, 2], [3, 4, 5, 6]], withMethod({}, '三連複', 'axis2'));
    const bets = [
      ...saved('三連複', combosOf(trio, '三連複').map((c) => c.replace(/-/g, ' - '))),
      ...saved('三連単', combosOf(pick('三連単', [[1], [2, 3], [2, 3, 4]]), '三連単'), 200),
      ...saved('三連単', combosOf(pick('三連単', [[7], [8, 9, 10]], withMethod({}, '三連単', 'multi1')), '三連単')),
      ...saved('馬単', ['5→1', '5→2', '5→3']),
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
      ['単勝', '4,9', 100], ['単勝', '7', 500], ['複勝', '8', 100], ['複勝', '8', 100],
      ['馬連', '1-2', 100], ['馬連', '3-4', 100], ['馬連', '5-6', 700], ['馬連', '1-2', 100],
      ['馬単', '1着 5 相手 1,2,3', 100], ['三連複', '軸 1,2 相手 3,4,5,6', 100],
      ['三連単', '1 → 2,3 → 2,3,4', 200], ['三連単', 'マルチ 軸 7 相手 8,9,10', 100],
    ]);
    expect(changesOf(bets, linesOf(draft))).toEqual({ removed: [], added: [] });
  });

  it('外した買い目と金額を変えた買い目だけを差にし、枠連は残す', () => {
    const bets = [...saved('複勝', ['3', '5']), ...saved('馬連', ['1-2'], 300), ...saved('枠連', ['1-1'])];
    const draft = draftOf(race, bets);
    const [place, pair] = linesOf(draft);
    const next = replaceItem(
      replaceItem(draft, pair.id, pair.selection, 500),
      place.id, selectionOf(pick('複勝', [[3]]), '複勝'), place.stake
    );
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
      const type = (['馬連', '馬単', '三連複', '三連単', '単勝'] as const)[i % 5];
      const all = combosOf(pick(type, columnsFor(type).map(() => [1, 2, 3, 4, 5])), type);
      const bets = all.filter(() => random() < 0.4).flatMap((c) => saved(type, [c], random() < 0.7 ? 100 : 300));
      expect(changesOf(bets, linesOf(draftOf(race, bets)))).toEqual({ removed: [], added: [] });
    }
  });
});
