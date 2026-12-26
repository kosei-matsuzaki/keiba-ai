import { betK, expandCombos, isOrdered } from '@/lib/betCombos';
import type { BetType } from '@/types/api';

/** 記録の画面で選んでいる馬と、その点数。 */

export type SlipMethod = 'formation' | 'box' | 'nagashi';

/** 枠連は、出馬表の枠番を取得していないため対象にしない。 */
export const SLIP_TYPES = ['単勝', '複勝', '馬連', 'ワイド', '馬単', '三連複', '三連単'] as const satisfies readonly BetType[];
export type SlipType = (typeof SLIP_TYPES)[number];

export interface Selection {
  method: SlipMethod;
  /** 方式ごとの、列ごとに選んだ馬番。方式を戻したときに選び直さずに済むよう、別々に持つ。 */
  picked: Partial<Record<SlipMethod, number[][]>>;
}
export type Slip = Partial<Record<SlipType, Selection>>;

export const METHOD_LABEL: Record<SlipMethod, string> = {
  formation: 'フォーメーション',
  box: 'ボックス',
  nagashi: '軸ながし',
};

/** ほかの券種のながしは、1 列目に軸を選ぶフォーメーションで表せる。 */
export function methodsOf(type: SlipType): SlipMethod[] {
  if (betK(type) === 1) return ['formation'];
  return type === '三連複' ? ['formation', 'nagashi', 'box'] : ['formation', 'box'];
}

export function columnsOf(type: SlipType, method: SlipMethod): string[] {
  if (betK(type) === 1) return [type];
  if (method === 'box') return ['選択'];
  if (method === 'nagashi') return ['軸', '相手'];
  return Array.from({ length: betK(type) }, (_, i) => (isOrdered(type) ? `${i + 1}着` : `${i + 1}頭目`));
}

export const selectionOf = (slip: Slip, type: SlipType): Selection =>
  slip[type] ?? { method: 'formation', picked: {} };

export function pickedOf(slip: Slip, type: SlipType): number[][] {
  const { method, picked } = selectionOf(slip, type);
  return picked[method] ?? columnsOf(type, method).map(() => []);
}

/** 1 つの列で選ぶ馬を置き換える。 */
export function withColumn(slip: Slip, type: SlipType, column: number, horses: number[]): Slip {
  const now = selectionOf(slip, type);
  const columns = pickedOf(slip, type).map((c, i) => (i === column ? horses : c));
  return { ...slip, [type]: { ...now, picked: { ...now.picked, [now.method]: columns } } };
}

export function withMethod(slip: Slip, type: SlipType, method: SlipMethod): Slip {
  return { ...slip, [type]: { ...selectionOf(slip, type), method } };
}

/** 選んだ馬から作られる買い目。列が埋まっていなければ空。 */
export function combosOf(slip: Slip, type: SlipType): string[] {
  const { method } = selectionOf(slip, type);
  const columns = pickedOf(slip, type);
  if (method === 'box') return expandCombos({ betType: type, method, box: columns[0] });
  if (method === 'nagashi') return expandCombos({ betType: type, method, axes: columns[0], opponents: columns[1] });
  return expandCombos({ betType: type, method, columns });
}

/** 選び始めたのに買い目ができないときの案内。 */
export function hintOf(slip: Slip, type: SlipType): string | null {
  const { method } = selectionOf(slip, type);
  const columns = pickedOf(slip, type);
  if (columns.every((c) => c.length === 0) || combosOf(slip, type).length > 0) return null;
  if (method === 'box') return `${betK(type)}頭以上選ぶと、買い目ができます。`;
  if (method === 'nagashi') return '軸は 1〜2 頭、相手は残りの頭数以上を選ぶと、買い目ができます。';
  const names = columnsOf(type, method).filter((_, i) => columns[i].length === 0);
  return names.length > 0
    ? `${names.join('と')}の馬を選ぶと、買い目ができます。`
    : '列ごとに違う馬を選ぶと、買い目ができます。';
}
