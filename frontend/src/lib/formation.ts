import { combinations, expandCombos, formatCombo, isOrdered } from '@/lib/betCombos';
import type { BetType } from '@/types/api';

/** 買い目をまとめた表記の 1 行。「1着 2・3」「軸 5」など。「マルチ」は、着順を決めない軸を示す。 */
export interface FormationRow {
  label: string;
  horses: number[];
}
export type Formation = FormationRow[];

/** 頭数。枠連は同じ数字の組があり、馬番と同じようにはまとめられないため対象にしない。 */
const SIZE: Partial<Record<string, number>> = { 馬連: 2, ワイド: 2, 馬単: 2, 三連複: 3, 三連単: 3 };
/** これより少ない買い目は、1 点ずつ並べたほうが読みやすい。 */
const MIN_POINTS = 4;
/** まとめた 1 つが受け持つ点数の下限。平均がこれより少なければ、まとめても短くならない。 */
const MIN_EACH = 3;

export const numbersOf = (combo: string) => (combo.match(/\d+/g) ?? []).map(Number);
const unique = (xs: number[]) => [...new Set(xs)].sort((a, b) => a - b);
const same = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * 1 点ずつの買い目を、ボックス、軸ながし、フォーメーションにまとめる。
 *
 * 購入の記録は 1 点ずつ保存されているため、買い方は組み合わせから求める。まとめた表記を展開すると、
 * 必ず元の買い目と一致する。まとめても短くならなければ null を返す。
 */
export function formationsOf(type: string, combos: string[]): Formation[] | null {
  if (combos.length < MIN_POINTS) return null;
  const found = decompose(type, combos);
  return found && found.length * MIN_EACH <= combos.length ? found : null;
}

/** 点数に関わらず、買い目を買い方に分ける。1 つにまとまらなければ、複数に分かれる。 */
export function decompose(type: string, combos: string[]): Formation[] | null {
  const k = SIZE[type];
  const rows = combos.map(numbersOf);
  if (!k || rows.length === 0 || rows.some((r) => r.length !== k)) return null;
  const bet = type as BetType;
  if (new Set(rows.map((r) => formatCombo(r, bet))).size !== rows.length) return null;
  return isOrdered(bet) ? ordered(rows, bet, k) : unordered(rows, bet, k);
}

/** 列ごとに馬を選ぶフォーメーションが、ちょうど rows の買い目になるか。 */
function matches(columns: number[][], rows: number[][], bet: BetType): boolean {
  const made = expandCombos({ betType: bet, method: 'formation', columns });
  if (made.length !== rows.length) return false;
  const want = new Set(rows.map((r) => formatCombo(r, bet)));
  return made.every((c) => want.has(c));
}

/** 着順のある券種。まとまらなければ、1 着の馬、2 着の馬の順に分ける。 */
function ordered(rows: number[][], bet: BetType, k: number, depth = 0): Formation[] {
  const columns = Array.from({ length: k }, (_, i) => unique(rows.map((r) => r[i])));
  if (matches(columns, rows, bet)) {
    return columns.every((c) => same(c, columns[0]))
      ? [[{ label: 'ボックス', horses: columns[0] }]]
      : [columns.map((horses, i) => ({ label: `${i + 1}着`, horses }))];
  }
  const all = unique(rows.flat());
  const axes = all.filter((n) => rows.every((r) => r.includes(n)));
  const rest = all.filter((n) => !axes.includes(n));
  // 選んだ馬のすべての並びがあるか。どの買い目も異なるので、点数で確かめられる
  const points = combinations(rest, k - axes.length).length * (k === 2 ? 2 : 6);
  if (depth === 0 && axes.length > 0 && axes.length < k && points === rows.length) {
    return [[{ label: 'マルチ', horses: axes }, { label: '相手', horses: rest }]];
  }
  return unique(rows.map((r) => r[depth])).flatMap((n) =>
    ordered(rows.filter((r) => r[depth] === n), bet, k, depth + 1)
  );
}

/** 着順の無い券種。まとまらなければ、最も多く含まれる馬を軸とする組と、残りの組に分ける。 */
function unordered(rows: number[][], bet: BetType, k: number): Formation[] {
  const all = unique(rows.flat());
  const count = new Map(all.map((n) => [n, rows.filter((r) => r.includes(n)).length]));
  const axes = all.filter((n) => count.get(n) === rows.length);
  const rest = all.filter((n) => !axes.includes(n));
  const need = k - axes.length;
  // すべて元の買い目に含まれる馬の組なので、点数が等しければ中身も等しい
  if (need > 0 && combinations(rest, need).length === rows.length) {
    return axes.length
      ? [[{ label: '軸', horses: axes }, { label: '相手', horses: rest }]]
      : [[{ label: 'ボックス', horses: rest }]];
  }
  for (const columns of splits(rows, axes, rest, need)) {
    if (matches(columns, rows, bet)) {
      return [columns.map((horses, i) => ({ label: `${i + 1}頭目`, horses }))];
    }
  }
  const most = rest.reduce((a, b) => (count.get(b)! > count.get(a)! ? b : a));
  return [
    ...unordered(rows.filter((r) => r.includes(most)), bet, k),
    ...unordered(rows.filter((r) => !r.includes(most)), bet, k),
  ];
}

/** フォーメーションの列の候補。含まれる点数の多い馬ほど、前の列に置かれている。 */
function* splits(rows: number[][], axes: number[], rest: number[], need: number): Generator<number[][]> {
  const count = (n: number) => rows.filter((r) => r.includes(n)).length;
  const levels = [...new Set(rest.map(count))].sort((a, b) => b - a);
  const upTo = (level: number) => rest.filter((n) => count(n) >= level);
  const fixed = axes.map((n) => [n]);
  if (need === 0) {
    yield fixed;
  } else if (need === 2) {
    for (const level of levels) yield [...fixed, upTo(level), rest];
    // 1 頭目と 2 頭目に同じ馬がいない形
    const partners = rest.filter((n) => n !== rest[0] && rows.some((r) => r.includes(n) && r.includes(rest[0])));
    yield [...fixed, rest.filter((n) => !partners.includes(n)), partners];
  } else if (need === 3) {
    for (const a of levels) for (const b of levels) if (b <= a) yield [upTo(a), upTo(b), rest];
  }
}
