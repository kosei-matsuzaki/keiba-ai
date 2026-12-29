import { describe, expect, it } from 'vitest';

import { expandCombos } from '../lib/betCombos';
import { formationsOf } from '../lib/formation';
import type { BetType } from '../types/api';

const formation = (betType: BetType, columns: number[][]) => expandCombos({ betType, method: 'formation', columns });
const box = (betType: BetType, horses: number[]) => expandCombos({ betType, method: 'box', box: horses });
/** 「1着 2,3 / 2着 2,3」の形にする。 */
const text = (type: string, combos: string[]) =>
  formationsOf(type, combos)?.map((f) => f.map((r) => `${r.label} ${r.horses.join(',')}`).join(' / ')) ?? null;

describe('formationsOf', () => {
  it('着順のある券種は、着順ごとの馬にまとめる', () => {
    const combos = formation('三連単', [[2, 3], [2, 3], [1, 4, 5, 6, 7, 8, 9, 10]]);
    expect(combos).toHaveLength(16);
    expect(text('三連単', combos)).toEqual(['1着 2,3 / 2着 2,3 / 3着 1,4,5,6,7,8,9,10']);
    expect(text('馬単', formation('馬単', [[5], [1, 2, 3, 4]]))).toEqual(['1着 5 / 2着 1,2,3,4']);
    expect(text('三連単', box('三連単', [1, 4, 7]))).toEqual(['ボックス 1,4,7']);
  });

  it('着順の無い券種は、ボックス、軸ながし、フォーメーションにまとめる', () => {
    expect(text('三連複', box('三連複', [2, 5, 9, 11]))).toEqual(['ボックス 2,5,9,11']);
    expect(text('馬連', formation('馬連', [[6], [1, 2, 8, 9]]))).toEqual(['軸 6 / 相手 1,2,8,9']);
    expect(text('三連複', formation('三連複', [[4], [1, 7], [1, 2, 3, 7]]))).toEqual([
      '1頭目 4 / 2頭目 1,7 / 3頭目 1,2,3,7',
    ]);
    expect(text('三連複', formation('三連複', [[1, 2], [1, 2, 3, 4], [1, 2, 3, 4, 5, 6, 7]]))).toEqual([
      '1頭目 1,2 / 2頭目 1,2,3,4 / 3頭目 1,2,3,4,5,6,7',
    ]);
    expect(text('ワイド', formation('ワイド', [[1, 2], [3, 4, 5]]))).toEqual(['1頭目 1,2 / 2頭目 3,4,5']);
  });

  it('着順を決めない軸ながしは、マルチとしてまとめる', () => {
    const multi = (betType: BetType, axes: number[], opponents: number[]) =>
      expandCombos({ betType, method: 'nagashi', multi: true, axes, opponents });
    expect(text('三連単', multi('三連単', [3], [1, 5, 7]))).toEqual(['マルチ 3 / 相手 1,5,7']);
    expect(text('三連単', multi('三連単', [3, 4], [1]))).toEqual(['ボックス 1,3,4']);
    expect(text('三連単', multi('三連単', [3, 4], [1, 5]))).toEqual(['マルチ 3,4 / 相手 1,5']);
    expect(text('馬単', multi('馬単', [3], [1, 5]))).toEqual(['マルチ 3 / 相手 1,5']);
  });

  it('まとまらない買い目は、分けるか、そのまま並べる', () => {
    const two = [...formation('三連単', [[1], [2], [3, 4, 5]]), ...formation('三連単', [[6], [7], [8, 9, 10]])];
    expect(text('三連単', two)).toEqual(['1着 1 / 2着 2 / 3着 3,4,5', '1着 6 / 2着 7 / 3着 8,9,10']);
    expect(text('馬連', ['1-2', '3-4', '5-6', '7-8'])).toBeNull();
    expect(text('馬連', ['1-2', '1-3', '1-4'])).toBeNull();
    expect(text('単勝', ['1', '2', '3', '4'])).toBeNull();
    // 同じ買い目を 2 回購入した場合は、まとめると点数が合わない
    expect(text('馬連', ['1-2', '1-2', '1-3', '1-4'])).toBeNull();
  });

  it('まとめた表記を展開すると、元の買い目に戻る', () => {
    // 結果が毎回同じになる乱数
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    let folded = 0;
    for (let i = 0; i < 400; i++) {
      const type = (['馬連', '馬単', '三連複', '三連単'] as const)[i % 4];
      const columns = Array.from({ length: i % 4 < 2 ? 2 : 3 }, () =>
        [1, 2, 3, 4, 5, 6, 7].filter(() => random() < 0.45)
      );
      // 3 回に 1 回は、いくつかの買い目を外す
      const combos = formation(type, columns).filter(() => i % 3 > 0 || random() < 0.8);
      const found = formationsOf(type, combos);
      if (!found) continue;
      folded++;
      const back = found.flatMap((rows) => {
        const horses = rows.map((r) => r.horses);
        if (rows[0].label === 'ボックス') return box(type, horses[0]);
        if (rows[0].label === '軸') {
          return expandCombos({ betType: type, method: 'nagashi', axes: horses[0], opponents: horses[1] });
        }
        if (rows[0].label === 'マルチ') {
          return expandCombos({ betType: type, method: 'nagashi', multi: true, axes: horses[0], opponents: horses[1] });
        }
        return formation(type, horses);
      });
      expect([...back].sort()).toEqual([...combos].sort());
    }
    expect(folded).toBeGreaterThan(100);
  });
});
