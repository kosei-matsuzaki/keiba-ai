import { betK, expandCombos, formatCombo, isOrdered } from '@/lib/betCombos';
import type { Candidate } from '@/lib/edge';
import { decompose, numbersOf } from '@/lib/formation';
import type { BetRecordOut, BetType, RaceSummary } from '@/types/api';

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

/** 1 点の最低額。金額はこの倍数にそろえる。 */
export const UNIT = 100;

/** 記録する馬券の一覧の 1 項目。 */
interface Item {
  id: number;
  type: SlipType;
  selection: Selection;
  stake: number;
}

/** 1 レース分の、まだ記録していない馬券。 */
export interface Draft {
  race: RaceSummary;
  /** 一覧に追加した馬券。 */
  items: Item[];
  /** 選んでいる途中で、まだ一覧に追加していない馬。 */
  pending: Slip;
}

export const emptyDraft = (race: RaceSummary): Draft => ({ race, items: [], pending: {} });

export const keyOf = (type: string, combo: string) => `${type} ${combo}`;

const isSingle = (type: SlipType) => betK(type) === 1;

const withItem = (d: Draft, type: SlipType, selection: Selection, stake: number): Draft => ({
  ...d,
  items: [...d.items, { id: Math.max(0, ...d.items.map((x) => x.id)) + 1, type, selection, stake }],
});

/** 選んでいる馬を一覧に追加し、続けて別の馬を選べるようにする。 */
export function addPending(d: Draft, types: SlipType[], stake: number): Draft {
  return types.reduce((now, type) => {
    if (combosOf(now.pending, type).length === 0) return now;
    const selection = selectionOf(now.pending, type);
    const added = withItem(now, type, selection, stake);
    return { ...added, pending: { ...now.pending, [type]: { method: selection.method, picked: {} } } };
  }, d);
}

export const replaceItem = (d: Draft, id: number, selection: Selection, stake: number): Draft => ({
  ...d,
  items: d.items.map((x) => (x.id === id ? { ...x, selection, stake } : x)),
});

export const removeItem = (d: Draft, id: number): Draft => ({ ...d, items: d.items.filter((x) => x.id !== id) });

const formationOf = (columns: number[][]): Selection => ({ method: 'formation', picked: { formation: columns } });

/** 購入候補を一覧に追加した状態にする。金額は推奨の購入額にする。 */
export const draftWith = (race: RaceSummary, candidates: Candidate[]): Draft =>
  candidates.reduce(
    (d, { type, combo, stake }) => withItem(d, type, formationOf(numbersOf(combo).map((n) => [n])), stake),
    emptyDraft(race)
  );

/** 一覧の 1 項目を、買い目に展開したもの。 */
export interface Line {
  id: number;
  type: SlipType;
  selection: Selection;
  combos: string[];
  stake: number;
  /** 選んだ馬。買い目が 1 点なら買い目。 */
  text: string;
}

/** 選んだ馬を、買い方の形で示す。 */
function textOf(type: SlipType, { method, picked }: Selection, combos: string[]): string {
  if (combos.length === 1) return combos[0];
  const columns = (picked[method] ?? []).map((c) => [...c].sort((a, b) => a - b).join(','));
  if (method === 'box') return `ボックス ${columns[0]}`;
  if (method === 'nagashi') return `軸 ${columns[0]} 相手 ${columns[1]}`;
  return columns.join(isOrdered(type) ? ' → ' : ' - ');
}

/** 記録する馬券の一覧。券種の順に並べる。 */
export const linesOf = (d: Draft): Line[] =>
  SLIP_TYPES.flatMap((type) =>
    d.items
      .filter((x) => x.type === type)
      .map((x) => {
        const combos = combosOf({ [type]: x.selection }, type);
        return { ...x, combos, text: textOf(type, x.selection, combos) };
      })
  );

export const pointsOf = (lines: Line[]) => lines.reduce((n, l) => n + l.combos.length, 0);
export const totalOf = (lines: Line[]) => lines.reduce((n, l) => n + l.combos.length * l.stake, 0);

type Saved = Pick<BetRecordOut, 'id' | 'bet_type' | 'combo' | 'stake'>;
const comboOf = ({ bet_type, combo }: Saved) => formatCombo(numbersOf(combo), bet_type as BetType);

/** 同じ金額の買い目を、買い方ごとの馬の選択に戻す。 */
function selectionsOf(type: SlipType, combos: string[]): Selection[] {
  if (isSingle(type)) return [formationOf([combos.map(Number)])];
  const found = (decompose(type, combos) ?? []).map((rows): Selection => {
    const columns = rows.map((r) => r.horses);
    if (rows[0].label === 'ボックス') return { method: 'box', picked: { box: columns } };
    if (rows[0].label === '軸' && type === '三連複') return { method: 'nagashi', picked: { nagashi: columns } };
    return formationOf(columns);
  });
  const made = found.flatMap((s) => combosOf({ [type]: s }, type));
  return made.length === combos.length && combos.every((c) => made.includes(c))
    ? found
    : combos.map((c) => formationOf(numbersOf(c).map((n) => [n])));
}

/** 記録済みの馬券を、選び直せる形に戻す。 */
export function draftOf(race: RaceSummary, bets: Saved[]): Draft {
  let draft = emptyDraft(race);
  for (const type of SLIP_TYPES) {
    // 同じ買い目を 2 回購入していれば、2 回目からは別の項目にする
    const seen = new Map<string, number>();
    const layers = new Map<string, { stake: number; combos: string[] }>();
    for (const b of bets) {
      if (b.bet_type !== type) continue;
      const combo = comboOf(b);
      const nth = (seen.get(combo) ?? 0) + 1;
      seen.set(combo, nth);
      const layer = `${b.stake} ${nth}`;
      layers.set(layer, { stake: b.stake, combos: [...(layers.get(layer)?.combos ?? []), combo] });
    }
    for (const { stake, combos } of layers.values()) {
      for (const selection of selectionsOf(type, combos)) draft = withItem(draft, type, selection, stake);
    }
  }
  return draft;
}

/** 記録済みの馬券と、編集した後の馬券との差。金額を変えた買い目は、消して登録し直す。 */
export function changesOf(bets: Saved[], lines: Line[]) {
  // 枠連は選び直せないため、そのまま残す
  const left = bets.filter((b) => (SLIP_TYPES as readonly string[]).includes(b.bet_type));
  const added = lines
    .flatMap(({ type, combos, stake }) => combos.map((combo) => ({ type, combo, stake })))
    .filter(({ type, combo, stake }) => {
      const i = left.findIndex((b) => b.bet_type === type && comboOf(b) === combo && b.stake === stake);
      if (i >= 0) left.splice(i, 1);
      return i < 0;
    });
  return { removed: left.map((b) => b.id), added };
}
