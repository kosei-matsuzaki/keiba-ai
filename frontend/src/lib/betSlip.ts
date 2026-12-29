import { betK, expandCombos, isOrdered } from '@/lib/betCombos';
import type { Candidate } from '@/lib/edge';
import type { BetType, RaceSummary } from '@/types/api';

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

/** 1 頭を選ぶ、または外す。 */
export function toggleHorse(slip: Slip, type: SlipType, column: number, no: number): Slip {
  const now = pickedOf(slip, type)[column];
  return withColumn(slip, type, column, now.includes(no) ? now.filter((n) => n !== no) : [...now, no]);
}

export type Stakes = Partial<Record<SlipType, number>>;
/** 1 点の最低額。金額はこの倍数にそろえる。 */
export const UNIT = 100;

/** 1 レース分の、まだ記録していない馬券。 */
export interface Draft {
  race: RaceSummary;
  slip: Slip;
  /** 券種ごとの、連系の購入候補。1 組ずつ選ぶもので、列の選択では表せない。 */
  combos: Partial<Record<SlipType, string[]>>;
  /** 券種ごとの、1 点の金額。 */
  stakes: Stakes;
  /** 購入候補から選んだ買い目の金額。候補ごとに違うため、買い目 (`keyOf`) ごとに持つ。 */
  amounts: Record<string, number>;
}

export const emptyDraft = (race: RaceSummary, stakes: Stakes = {}): Draft => ({ race, slip: {}, combos: {}, stakes, amounts: {} });

export const keyOf = (type: string, combo: string) => `${type} ${combo}`;

const isSingle = (type: SlipType) => betK(type) === 1;

export const hasCandidate = (d: Draft, { type, combo }: Pick<Candidate, 'type' | 'combo'>) =>
  isSingle(type) ? pickedOf(d.slip, type)[0].includes(Number(combo)) : (d.combos[type]?.includes(combo) ?? false);

const without = <T>(of: Record<string, T>, key: string) =>
  Object.fromEntries(Object.entries(of).filter(([k]) => k !== key));

/** 購入候補を選ぶ、または外す。選ぶと、金額は推奨の購入額になる。 */
export function toggleCandidate(d: Draft, c: Candidate): Draft {
  const key = keyOf(c.type, c.combo);
  const on = hasCandidate(d, c);
  const amounts = on ? without(d.amounts, key) : { ...d.amounts, [key]: c.stake };
  if (isSingle(c.type)) return { ...d, amounts, slip: toggleHorse(d.slip, c.type, 0, Number(c.combo)) };
  const now = d.combos[c.type] ?? [];
  return { ...d, amounts, combos: { ...d.combos, [c.type]: on ? now.filter((x) => x !== c.combo) : [...now, c.combo] } };
}

/** 記録する馬券の 1 行。`own` は、購入候補から選んで金額を個別に持つ 1 点。 */
export interface Line {
  type: SlipType;
  combos: string[];
  stake: number;
  own: boolean;
}

/** 行の買い目をまとめて外す。 */
export function clearLine(d: Draft, { type, combos, own }: Line): Draft {
  const amounts = own ? without(d.amounts, keyOf(type, combos[0])) : d.amounts;
  if (isSingle(type)) {
    const left = pickedOf(d.slip, type)[0].filter((no) => !combos.includes(String(no)));
    return { ...d, amounts, slip: withColumn(d.slip, type, 0, left) };
  }
  return {
    ...d,
    amounts,
    slip: own ? d.slip : { ...d.slip, [type]: undefined },
    combos: { ...d.combos, [type]: d.combos[type]?.filter((c) => !combos.includes(c)) },
  };
}

export const withStake = (d: Draft, { type, combos, own }: Line, value: number): Draft =>
  own
    ? { ...d, amounts: { ...d.amounts, [keyOf(type, combos[0])]: value } }
    : { ...d, stakes: { ...d.stakes, [type]: value } };

/** 記録する馬券。購入候補から選んだ買い目は 1 点ずつ、残りは券種ごとに 1 行にする。 */
export function linesOf(d: Draft): Line[] {
  return SLIP_TYPES.flatMap((type) => {
    const all = [...new Set([...combosOf(d.slip, type), ...(d.combos[type] ?? [])])];
    const own = all.filter((c) => keyOf(type, c) in d.amounts);
    const rest = all.filter((c) => !own.includes(c));
    return [
      ...own.map((c) => ({ type, combos: [c], stake: d.amounts[keyOf(type, c)], own: true })),
      ...(rest.length > 0 ? [{ type, combos: rest, stake: d.stakes[type] ?? UNIT, own: false }] : []),
    ];
  });
}

export const pointsOf = (lines: Line[]) => lines.reduce((n, l) => n + l.combos.length, 0);
export const totalOf = (lines: Line[]) => lines.reduce((n, l) => n + l.combos.length * l.stake, 0);
