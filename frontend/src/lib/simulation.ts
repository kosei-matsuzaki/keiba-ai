import { aggregate, NONE, type Filters, type Result, type Rows, type Table } from '@/lib/analysis';
import { BET_LABEL, COMBO_LABEL } from '@/lib/edge';
import type { SimulationBet, SimulationData } from '@/types/api';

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
  /** 基準額 (円)。null なら採用中の金額。 */
  bank: number | null;
  /** 期待値の下限 (0.01 単位の整数)。null なら券種ごとの採用中の基準。 */
  level: number | null;
  filters: Filters<Dim>;
}

export interface Simulation extends Omit<Table<Dim>, 'rows'> {
  rows: (Pick<Rows<Dim>, 'race' | 'codes' | 'level'> & {
    bet: SimulationBet;
    /** 基準額に対する購入額の割合 (`shareUnit` 倍した整数)。 */
    share: ArrayLike<number>;
    /** 払戻の倍率。 */
    pay: ArrayLike<number>;
  })[];
  rules: SimulationData['rules'];
  minLevel: number;
  bank: number;
  maxBank: number;
  shareUnit: number;
}

/** 購入額の単位 (円)。 */
const UNIT = 100;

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
    const none = new Uint8Array(race.length).fill(NONE);
    const codes = {
      odds: r.odds ? decode(r.odds) : none,
      rank: r.rank ? decode(r.rank) : none,
    } as Record<Dim, Uint8Array>;
    codes.bet = new Uint8Array(race.length).fill(BETS.indexOf(r.bet));
    for (const [dim, of] of Object.entries(byRace)) codes[dim as Dim] = Uint8Array.from(race, (x) => of[x]);
    return {
      bet: r.bet, race, codes, level: r.level, share: r.share, pay: Float64Array.from(r.pay, (x) => x / 10),
    };
  });
  return {
    days: data.days, dayOf, labels, rows, rules: data.rules, minLevel: data.min_level,
    bank: data.bank, maxBank: data.max_bank, shareUnit: data.share_unit,
  };
}

export function simulate(sim: Simulation, { bank, level, filters }: Query, by: Dim): Result {
  // 購入額 = 基準額 × 割合を、100 円単位に四捨五入した金額
  const scale = (bank ?? sim.bank) / UNIT;
  const rows = sim.rows.map(({ bet, race, codes, level: levels, share, pay }) => {
    const stake = Uint32Array.from(share, (s) => Math.floor((scale * s) / sim.shareUnit + 0.5) * UNIT);
    return {
      race, codes, stake, level: levels,
      paid: Float64Array.from(stake, (yen, i) => yen * pay[i]),
      floor: level ?? Math.round((sim.rules[bet] ?? 0) * 100),
    };
  });
  return aggregate({ ...sim, rows }, filters, by, 'month');
}
