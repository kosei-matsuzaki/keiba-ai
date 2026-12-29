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

export type Stakes = Partial<Record<SlipType, number>>;
/** 1 点の最低額。金額はこの倍数にそろえる。 */
export const UNIT = 100;

/** 連系の買い目のまとまり。1 つの券種で「1-2」と「3-4」のように、いくつも持てる。 */
interface Group {
  id: number;
  type: SlipType;
  selection: Selection;
  stake: number;
}

/** 1 レース分の、まだ記録していない馬券。 */
export interface Draft {
  race: RaceSummary;
  /** 単勝と複勝で選んだ馬。 */
  singles: Slip;
  /** 単勝と複勝のうち、ほかの馬と違う金額にした馬の金額。買い目 (`keyOf`) ごとに持つ。 */
  amounts: Record<string, number>;
  /** 連系の買い目。 */
  groups: Group[];
  /** 券種ごとの、いま選んでいる買い目。無ければ、次に選んだ馬から新しい買い目を作る。 */
  active: Partial<Record<SlipType, number>>;
  /** 券種ごとの、次に選ぶ買い目の 1 点の金額。 */
  stakes: Stakes;
}

export const emptyDraft = (race: RaceSummary, stakes: Stakes = {}): Draft => ({
  race, singles: {}, amounts: {}, groups: [], active: {}, stakes,
});

export const keyOf = (type: string, combo: string) => `${type} ${combo}`;

const isSingle = (type: SlipType) => betK(type) === 1;
const combosIn = ({ type, selection }: Group) => combosOf({ [type]: selection }, type);

const without = <T>(of: Record<string, T>, key: string) =>
  Object.fromEntries(Object.entries(of).filter(([k]) => k !== key));

/** 馬の一覧で選んでいる内容。連系は、いま選んでいる買い目だけを示す。 */
export function slipOf(d: Draft): Slip {
  const slip = { ...d.singles };
  for (const type of SLIP_TYPES) {
    if (isSingle(type)) continue;
    const of = d.groups.filter((g) => g.type === type);
    const now = of.find((g) => g.id === d.active[type]);
    // 新しい買い目は、直前と同じ買い方から始める
    if (now) slip[type] = now.selection;
    else if (of.length > 0) slip[type] = { method: of[of.length - 1].selection.method, picked: {} };
  }
  return slip;
}

/** 馬の一覧での選択を変える。 */
export function withSlip(d: Draft, change: (now: Slip) => Slip): Draft {
  const before = slipOf(d);
  const after = change(before);
  return SLIP_TYPES.reduce((now, type) => {
    const selection = after[type];
    if (!selection || selection === before[type]) return now;
    if (isSingle(type)) return { ...now, singles: { ...now.singles, [type]: selection } };
    if (now.groups.some((g) => g.id === now.active[type])) {
      return { ...now, groups: now.groups.map((g) => (g.id === now.active[type] ? { ...g, selection } : g)) };
    }
    const added = withGroup(now, type, selection, now.stakes[type] ?? UNIT);
    return { ...added, active: { ...added.active, [type]: added.groups[added.groups.length - 1].id } };
  }, d);
}

const withGroup = (d: Draft, type: SlipType, selection: Selection, stake: number): Draft => ({
  ...d,
  groups: [...d.groups, { id: Math.max(0, ...d.groups.map((g) => g.id)) + 1, type, selection, stake }],
});

/** 選ぶ買い目を切り替える。`id` を渡さなければ、新しい買い目を選び始める。 */
export function activate(d: Draft, type: SlipType, id?: number): Draft {
  // 選びかけのまま離れた買い目は、一覧に出ないため残さない
  const groups = d.groups.filter((g) => g.type !== type || g.id === id || combosIn(g).length > 0);
  return { ...d, groups, active: { ...d.active, [type]: id } };
}

/** 選んだ状態から始める買い目。連系は、券種ごとに最初の買い目を一覧に示す。 */
function startWith(d: Draft): Draft {
  const active: Draft['active'] = {};
  for (const g of d.groups) active[g.type] ??= g.id;
  return { ...d, active };
}

const single = (d: Draft, type: SlipType, combo: string, stake: number): Draft => ({
  ...d,
  singles: toggleHorse(d.singles, type, 0, Number(combo)),
  amounts: { ...d.amounts, [keyOf(type, combo)]: stake },
});

const formationOf = (columns: number[][]): Selection => ({ method: 'formation', picked: { formation: columns } });

/** 購入候補を選んだ状態にする。金額は推奨の購入額にする。 */
export const draftWith = (race: RaceSummary, candidates: Candidate[]): Draft =>
  startWith(
    candidates.reduce(
      (d, { type, combo, stake }) =>
        isSingle(type) ? single(d, type, combo, stake) : withGroup(d, type, formationOf(numbersOf(combo).map((n) => [n])), stake),
      emptyDraft(race)
    )
  );

/** 記録する馬券の 1 行。 */
export interface Line {
  type: SlipType;
  combos: string[];
  stake: number;
  /** 選んだ馬。買い目が 1 点なら買い目。 */
  text: string;
  /** 連系の買い目。 */
  group?: number;
  /** 金額をほかの馬と別にした、単勝か複勝の 1 頭。 */
  own?: boolean;
}

/** 選んだ馬を、買い方の形で示す。 */
function textOf(type: SlipType, { method, picked }: Selection, combos: string[]): string {
  if (combos.length === 1) return combos[0];
  const columns = (picked[method] ?? []).map((c) => [...c].sort((a, b) => a - b).join(','));
  if (method === 'box') return `ボックス ${columns[0]}`;
  if (method === 'nagashi') return `軸 ${columns[0]} 相手 ${columns[1]}`;
  return columns.join(isOrdered(type) ? ' → ' : ' - ');
}

/** 記録する馬券。単勝と複勝は同じ金額の馬を、連系は買い目のまとまりを 1 行にする。 */
export function linesOf(d: Draft): Line[] {
  return SLIP_TYPES.flatMap((type): Line[] => {
    if (!isSingle(type)) {
      return d.groups.flatMap((g) => {
        const combos = g.type === type ? combosIn(g) : [];
        return combos.length > 0
          ? [{ type, combos, stake: g.stake, text: textOf(type, g.selection, combos), group: g.id }]
          : [];
      });
    }
    const all = combosOf(d.singles, type);
    const rest = all.filter((c) => !(keyOf(type, c) in d.amounts));
    return [
      ...all
        .filter((c) => !rest.includes(c))
        .map((c) => ({ type, combos: [c], stake: d.amounts[keyOf(type, c)], text: c, own: true })),
      ...(rest.length > 0 ? [{ type, combos: rest, stake: d.stakes[type] ?? UNIT, text: rest.join('、') }] : []),
    ];
  });
}

/** 行の買い目をまとめて外す。 */
export function clearLine(d: Draft, { type, combos, group, own }: Line): Draft {
  if (group != null) return { ...d, groups: d.groups.filter((g) => g.id !== group) };
  const left = pickedOf(d.singles, type)[0].filter((no) => !combos.includes(String(no)));
  return {
    ...d,
    amounts: own ? without(d.amounts, keyOf(type, combos[0])) : d.amounts,
    singles: withColumn(d.singles, type, 0, left),
  };
}

export function withStake(d: Draft, { type, combos, group, own }: Line, value: number): Draft {
  if (own) return { ...d, amounts: { ...d.amounts, [keyOf(type, combos[0])]: value } };
  const groups = d.groups.map((g) => (g.id === group ? { ...g, stake: value } : g));
  return { ...d, groups, stakes: { ...d.stakes, [type]: value } };
}

/** 単勝と複勝の金額を、馬ごとに決められるようにする。 */
export const splitLine = (d: Draft, { type, combos, stake }: Line): Draft => ({
  ...d,
  amounts: { ...d.amounts, ...Object.fromEntries(combos.map((c) => [keyOf(type, c), stake])) },
});

export const pointsOf = (lines: Line[]) => lines.reduce((n, l) => n + l.combos.length, 0);
export const totalOf = (lines: Line[]) => lines.reduce((n, l) => n + l.combos.length * l.stake, 0);

type Saved = Pick<BetRecordOut, 'id' | 'bet_type' | 'combo' | 'stake'>;
const comboOf = ({ bet_type, combo }: Saved) => formatCombo(numbersOf(combo), bet_type as BetType);

/** 同じ金額の買い目を、買い方ごとの馬の選択に戻す。 */
function selectionsOf(type: SlipType, combos: string[]): Selection[] {
  const each = combos.map((c) => formationOf(numbersOf(c).map((n) => [n])));
  const found = (decompose(type, combos) ?? []).map((rows): Selection => {
    const columns = rows.map((r) => r.horses);
    if (rows[0].label === 'ボックス') return { method: 'box', picked: { box: columns } };
    if (rows[0].label === '軸' && type === '三連複') return { method: 'nagashi', picked: { nagashi: columns } };
    return formationOf(columns);
  });
  const made = found.flatMap((s) => combosOf({ [type]: s }, type));
  return made.length === combos.length && combos.every((c) => made.includes(c)) ? found : each;
}

/** 記録済みの馬券を、選び直せる形に戻す。 */
export function draftOf(race: RaceSummary, bets: Saved[]): Draft {
  let draft = emptyDraft(race);
  for (const type of SLIP_TYPES) {
    // 同じ買い目を 2 回購入していれば、2 回目からは別のまとまりにする
    const seen = new Map<string, number>();
    const layers = new Map<string, { stake: number; combos: string[] }>();
    for (const b of bets) {
      if (b.bet_type !== type) continue;
      const combo = comboOf(b);
      if (isSingle(type)) {
        const stake = (draft.amounts[keyOf(type, combo)] ?? 0) + b.stake;
        if (seen.has(combo)) draft.amounts[keyOf(type, combo)] = stake;
        else draft = single(draft, type, combo, stake);
        seen.set(combo, 1);
        continue;
      }
      const nth = (seen.get(combo) ?? 0) + 1;
      seen.set(combo, nth);
      const layer = `${b.stake} ${nth}`;
      layers.set(layer, { stake: b.stake, combos: [...(layers.get(layer)?.combos ?? []), combo] });
    }
    for (const { stake, combos } of layers.values()) {
      for (const selection of selectionsOf(type, combos)) draft = withGroup(draft, type, selection, stake);
    }
    // 単勝と複勝は、すべて同じ金額なら 1 行にまとめる
    const stakes = [...new Set([...seen.keys()].map((c) => draft.amounts[keyOf(type, c)]))];
    if (isSingle(type) && stakes.length === 1) {
      draft = { ...draft, amounts: [...seen.keys()].reduce((a, c) => without(a, keyOf(type, c)), draft.amounts), stakes: { ...draft.stakes, [type]: stakes[0] } };
    }
  }
  return startWith(draft);
}

/** 記録済みの馬券と、編集した後の馬券との差。金額を変えた買い目は、消して登録し直す。 */
export function changesOf(bets: Saved[], lines: Line[]) {
  const have: { ids: number[]; key: string; stake: number }[] = [];
  for (const b of bets) {
    // 枠連は選び直せないため、そのまま残す
    if (!(SLIP_TYPES as readonly string[]).includes(b.bet_type)) continue;
    const key = keyOf(b.bet_type, comboOf(b));
    // 単勝と複勝は、同じ馬の記録を合わせた金額で示している
    const known = isSingle(b.bet_type as SlipType) && have.find((h) => h.key === key);
    if (known) {
      known.ids.push(b.id);
      known.stake += b.stake;
    } else have.push({ ids: [b.id], key, stake: b.stake });
  }
  const added = lines
    .flatMap(({ type, combos, stake }) => combos.map((combo) => ({ type, combo, stake })))
    .filter(({ type, combo, stake }) => {
      const i = have.findIndex((h) => h.key === keyOf(type, combo) && h.stake === stake);
      if (i >= 0) have.splice(i, 1);
      return i < 0;
    });
  return { removed: have.flatMap((h) => h.ids), added };
}
