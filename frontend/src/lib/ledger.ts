import { NONE, type Filters, type Table } from '@/lib/analysis';
import { raceNumber, splitGrade } from '@/lib/races';
import { jstDateTime } from '@/lib/raceTime';
import type { BetRecordOut } from '@/types/api';

/** 購入記録の分類。 */
export type LedgerDim =
  | 'bet' | 'year' | 'month' | 'course' | 'class' | 'surface' | 'distance' | 'going' | 'source';

export const LEDGER_DIMS: { key: LedgerDim; label: string }[] = [
  { key: 'bet', label: '券種' },
  { key: 'year', label: '年' },
  { key: 'month', label: '月' },
  { key: 'course', label: '競馬場' },
  { key: 'class', label: 'クラス' },
  { key: 'surface', label: '芝・ダート' },
  { key: 'distance', label: '距離' },
  { key: 'going', label: '馬場状態' },
  { key: 'source', label: '購入元' },
];

/** 券種を並べる順。 */
export const BET_TYPES = ['単勝', '複勝', '枠連', '馬連', 'ワイド', '馬単', '三連複', '三連単'];

const COURSES = ['札幌', '函館', '福島', '新潟', '東京', '中山', '中京', '京都', '阪神', '小倉'];
// 距離とクラスの区分は、シミュレーション (backend/src/ai/edge/simulation.py) と同じにする
const DISTANCES: [number, string][] = [
  [1300, '1300m以下'], [1600, '1400〜1600m'], [2000, '1700〜2000m'], [Infinity, '2100m以上'],
];
const OPEN = new Set(['OP', 'Listed', '重賞']);
const FULL_NAME: Record<string, string> = { ダ: 'ダート', 障: '障害', 稍: '稍重', 不: '不良' };
const full = (x: string | null | undefined) => (x ? (FULL_NAME[x] ?? x) : null);

/** 区分を並べる順。ここに無い分類は、値の順に並べる。 */
const ORDER: Partial<Record<LedgerDim, string[]>> = {
  bet: BET_TYPES,
  course: COURSES,
  class: ['新馬', '未勝利', '1勝クラス', '2勝クラス', '3勝クラス', 'オープン・L', 'G3', 'G2', 'G1', '障害'],
  surface: ['芝', 'ダート', '障害'],
  distance: DISTANCES.map(([, label]) => label),
  going: ['良', '稍重', '重', '不良'],
  source: ['購入候補', '自分の判断'],
};

/** レースの情報が無い記録は、レース ID の 5〜6 桁目の競馬場コードから補う。 */
export const courseOf = (b: BetRecordOut) =>
  b.race?.course ?? COURSES[Number(b.race_id.slice(4, 6)) - 1] ?? '';

/** 開催日。レースの情報が無ければ、記録した日 (日本時間) とする。 */
export function dayOf(b: BetRecordOut): string {
  if (b.race) return b.race.date;
  return jstDateTime(b.created_at).slice(0, 10);
}

function valueOf(b: BetRecordOut, dim: LedgerDim): string | null {
  const jump = b.race?.surface.startsWith('障') ?? false;
  const day = dayOf(b);
  switch (dim) {
    case 'bet':
      return b.bet_type;
    case 'year':
      return `${day.slice(0, 4)}年`;
    case 'month':
      return `${day.slice(0, 4)}年${Number(day.slice(5, 7))}月`;
    case 'course':
      return courseOf(b) || null;
    case 'class':
      if (jump) return '障害';
      return b.race?.race_class ? (OPEN.has(b.race.race_class) ? 'オープン・L' : b.race.race_class) : null;
    case 'surface':
      return full(b.race?.surface);
    case 'distance':
      return b.race ? DISTANCES.find(([max]) => (b.race?.distance ?? 0) <= max)![1] : null;
    case 'going':
      return full(b.race?.track_condition);
    case 'source':
      return b.source === 'recommendation' ? '購入候補' : '自分の判断';
  }
}

export interface Ledger {
  /** 結果が確定した記録だけの集計用の表。 */
  table: Table<LedgerDim>;
  labels: Record<LedgerDim, string[]>;
  items: { bet: BetRecordOut; codes: Record<LedgerDim, number> }[];
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** 記録を分類する。区分は、記録に 1 点でも現れるものだけにする。 */
export function buildLedger(bets: BetRecordOut[]): Ledger {
  const labels = {} as Record<LedgerDim, string[]>;
  for (const { key } of LEDGER_DIMS) {
    const order = ORDER[key] ?? [];
    const rank = (x: string) => (order.includes(x) ? order.indexOf(x) : order.length);
    const found = [...new Set(bets.map((b) => valueOf(b, key)))].filter((x): x is string => x !== null);
    // 「2026年9月」と「2026年12月」は、文字のままでは 12 月が先になる
    labels[key] = found.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, 'ja', { numeric: true }));
  }
  const items = bets.map((bet) => ({
    bet,
    codes: Object.fromEntries(
      LEDGER_DIMS.map(({ key }) => {
        const code = labels[key].indexOf(valueOf(bet, key) ?? '');
        return [key, code < 0 ? NONE : code];
      })
    ) as Record<LedgerDim, number>,
  }));

  const settled = items.filter(({ bet }) => bet.settled_at !== null);
  const races = [...new Map(settled.map(({ bet }) => [bet.race_id, dayOf(bet)]))]
    .sort(([a, x], [b, y]) => compare(x, y) || compare(a, b));
  const days = [...new Set(races.map(([, day]) => day))];
  const raceNo = new Map(races.map(([id], i) => [id, i]));
  return {
    items,
    labels,
    table: {
      days,
      dayOf: races.map(([, day]) => days.indexOf(day)),
      labels,
      rows: [
        {
          race: settled.map(({ bet }) => raceNo.get(bet.race_id)!),
          stake: settled.map(({ bet }) => bet.stake),
          paid: settled.map(({ bet }) => bet.payout ?? 0),
          codes: Object.fromEntries(
            LEDGER_DIMS.map(({ key }) => [key, Uint8Array.from(settled, (x) => x.codes[key])])
          ) as Record<LedgerDim, Uint8Array>,
        },
      ],
    },
  };
}

/** 絞り込みに当てはまる記録。結果待ちの記録も含む。 */
export function matching(ledger: Ledger, filters: Filters<LedgerDim>): BetRecordOut[] {
  const tests = Object.entries(filters).filter(([, codes]) => codes?.length) as [LedgerDim, number[]][];
  return ledger.items
    .filter(({ codes }) => tests.every(([dim, ok]) => ok.includes(codes[dim])))
    .map(({ bet }) => bet);
}

export interface Sum {
  points: number;
  stake: number;
  paid: number;
  /** 結果待ちの点数。 */
  pending: number;
  /** 確定した分の収支。確定した馬券が無ければ null。 */
  profit: number | null;
}

export function sumOf(bets: BetRecordOut[]): Sum {
  const settled = bets.filter((b) => b.settled_at !== null);
  const total = (xs: BetRecordOut[], of: (b: BetRecordOut) => number) => xs.reduce((s, b) => s + of(b), 0);
  const paid = total(settled, (b) => b.payout ?? 0);
  return {
    points: bets.length,
    stake: total(bets, (b) => b.stake),
    paid,
    pending: bets.length - settled.length,
    profit: settled.length ? paid - total(settled, (b) => b.stake) : null,
  };
}

export interface RaceBets {
  raceId: string;
  date: string;
  /** 「中山8R」の形。 */
  label: string;
  name: string;
  /** 出走頭数。分からなければ、枠の色が決まらない。 */
  runners: number | null;
  sum: Sum;
  types: { type: string; bets: BetRecordOut[] }[];
}

function groupBy<T>(xs: T[], key: (x: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const x of xs) {
    const list = map.get(key(x));
    if (list) list.push(x);
    else map.set(key(x), [x]);
  }
  return map;
}

/** 買い目を馬番の順に並べるための値。 */
const comboKey = (combo: string) =>
  (combo.match(/\d+/g) ?? []).map((n) => n.padStart(2, '0')).join('');

/** レースごとにまとめ、競馬場とレース番号の順に並べる。 */
export function groupByRace(bets: BetRecordOut[]): RaceBets[] {
  return [...groupBy(bets, (b) => b.race_id)]
    .sort(([a], [b]) => compare(a, b))
    .map(([raceId, list]) => ({
      raceId,
      date: dayOf(list[0]),
      label: `${courseOf(list[0])}${raceNumber(raceId) ?? ''}R`,
      name: splitGrade(list[0].race?.name ?? '', '').label,
      runners: list[0].race?.n_runners ?? null,
      sum: sumOf(list),
      types: [...groupBy(list, (b) => b.bet_type)]
        .sort(([a], [b]) => BET_TYPES.indexOf(a) - BET_TYPES.indexOf(b))
        .map(([type, of]) => ({
          type,
          bets: of.sort((a, b) => compare(comboKey(a.combo), comboKey(b.combo)) || a.id - b.id),
        })),
    }));
}

/** 開催日ごとにまとめ、新しい日から並べる。 */
export function groupByDay(bets: BetRecordOut[]) {
  return [...groupBy(bets, dayOf)]
    .sort(([a], [b]) => compare(b, a))
    .map(([date, list]) => ({ date, sum: sumOf(list), races: groupByRace(list) }));
}

const quoted = (x: string | number | null) => {
  const text = String(x ?? '');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** 表計算ソフトで開ける CSV。Excel が文字コードを判別できるように BOM を付ける。 */
export function toCsv(bets: BetRecordOut[]): string {
  const head = ['開催日', '競馬場', 'R', 'レース名', '券種', '買い目', '購入額', '払戻', '収支', '購入元', '記録日時'];
  const rows = groupByDay(bets).flatMap(({ date, races }) =>
    races.flatMap((race) =>
      race.types.flatMap(({ bets: of }) =>
        of.map((b) => [
          date, courseOf(b), raceNumber(b.race_id), b.race?.name ?? '', b.bet_type, b.combo, b.stake,
          b.settled_at ? (b.payout ?? 0) : '', b.settled_at ? (b.payout ?? 0) - b.stake : '',
          valueOf(b, 'source'), jstDateTime(b.created_at),
        ])
      )
    )
  );
  return `\uFEFF${[head, ...rows].map((r) => r.map(quoted).join(',')).join('\r\n')}\r\n`;
}
