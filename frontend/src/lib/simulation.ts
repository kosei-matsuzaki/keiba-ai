import { aggregate, NONE, type Filters, type Result, type Rows, type Table } from '@/lib/analysis';
import { BET_LABEL, COMBO_LABEL } from '@/lib/edge';
import type { SimulationBet, SimulationData, SimulationMethod } from '@/types/api';

/** 絞り込みと内訳に使う分類。 */
export type Dim =
  | 'year' | 'bet' | 'course' | 'class' | 'surface' | 'distance'
  | 'going' | 'field' | 'rank' | 'odds' | 'month';

export const DIM_LABEL: Record<Dim, string> = {
  year: '年', bet: '券種', course: '競馬場', class: 'クラス', surface: '芝・ダート', distance: '距離',
  going: '馬場状態', field: '頭数', rank: '単勝人気', odds: '単勝オッズ', month: '月',
};
export const BET_NAME: Record<SimulationBet, string> = { ...BET_LABEL, ...COMBO_LABEL };
/** 表示する順。先頭の `SINGLES` 個が単勝と複勝で、残りは連系 (試験中)。 */
export const BETS = Object.keys(BET_NAME) as SimulationBet[];
export const SINGLES = 2;
/** 単勝と複勝だけにある分類。 */
export const SINGLE_DIMS: Dim[] = ['rank', 'odds'];

export interface Query {
  method: SimulationMethod;
  /** 期待値の下限 (0.01 単位の整数)。null なら券種ごとの採用中の基準。 */
  level: number | null;
  filters: Filters<Dim>;
}

export interface Simulation extends Table<Dim> {
  rows: (Rows<Dim> & { method: SimulationMethod; bet: SimulationBet })[];
  rules: SimulationData['rules'];
  minLevel: number;
  bank: number;
}

const decode = (codes: string) =>
  Uint8Array.from(codes, (c) => (c === '-' ? NONE : parseInt(c, 36)));

export function decodeSimulation(data: SimulationData): Simulation {
  const dayOf = new Uint16Array(data.races_per_day.reduce((a, b) => a + b, 0));
  let next = 0;
  data.races_per_day.forEach((n, day) => {
    dayOf.fill(day, next, next + n);
    next += n;
  });
  const years = [...new Set(data.days.map((d) => d.slice(0, 4)))];
  const byRace: Partial<Record<Dim, Uint8Array>> = {
    year: Uint8Array.from(dayOf, (d) => years.indexOf(data.days[d].slice(0, 4))),
    month: Uint8Array.from(dayOf, (d) => Number(data.days[d].slice(5, 7)) - 1),
  };
  const labels = {
    year: years.map((y) => `${y}年`),
    month: Array.from({ length: 12 }, (_, i) => `${i + 1}月`),
    bet: BETS.map((b) => BET_NAME[b]),
    odds: data.bet_dims.odds,
    rank: data.bet_dims.rank,
  } as Record<Dim, string[]>;
  for (const [dim, { labels: names, codes }] of Object.entries(data.race_dims)) {
    byRace[dim as Dim] = decode(codes);
    labels[dim as Dim] = names;
  }
  const rows = data.rows.map((r) => {
    const race = new Uint32Array(r.race.length);
    r.race.reduce((at, step, i) => (race[i] = at + step), 0);
    const codes = { odds: decode(r.odds), rank: decode(r.rank) } as Record<Dim, Uint8Array>;
    codes.bet = new Uint8Array(race.length).fill(BETS.indexOf(r.bet));
    for (const [dim, of] of Object.entries(byRace)) codes[dim as Dim] = Uint8Array.from(race, (x) => of[x]);
    return {
      method: r.method, bet: r.bet, race, codes,
      stake: r.stake ? Uint16Array.from(r.stake, (x) => x * 100) : null,
      level: r.level ?? null,
      paid: Float32Array.from(r.pay, (x, i) => x * 10 * (r.stake?.[i] ?? 1)),
    };
  });
  return { days: data.days, dayOf, labels, rows, rules: data.rules, minLevel: data.min_level, bank: data.bank };
}

export function simulate(sim: Simulation, { method, level, filters }: Query, by: Dim): Result {
  const rows = sim.rows
    .filter((r) => r.method === method)
    .map((r) => ({ ...r, floor: level ?? Math.round((sim.rules[r.bet] ?? 0) * 100) }));
  return aggregate({ ...sim, rows }, filters, by, 'month');
}
