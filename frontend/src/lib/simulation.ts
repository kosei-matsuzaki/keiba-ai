import type { SimulationBet, SimulationData, SimulationMethod } from '@/types/api';

/** 絞り込みと内訳に使う分類。 */
export type Dim =
  | 'year' | 'bet' | 'course' | 'class' | 'surface' | 'distance'
  | 'going' | 'field' | 'rank' | 'odds' | 'month';

export const DIM_LABEL: Record<Dim, string> = {
  year: '年', bet: '券種', course: '競馬場', class: 'クラス', surface: '芝・ダート', distance: '距離',
  going: '馬場状態', field: '頭数', rank: '単勝人気', odds: 'オッズ', month: '月',
};
export const BETS: SimulationBet[] = ['place', 'win', 'trio'];
export const BET_NAME: Record<SimulationBet, string> = { place: '複勝', win: '単勝', trio: '三連複' };

/** 的中がこれより少ない区分は、回収率が偶然に左右されるため参考値として扱う。 */
export const FEW_HITS = 20;
/** 的中がこれより少ないと、払戻のばらつきを見積もれないため区間を出さない。 */
const MIN_HITS_FOR_CI = 5;

export interface Query {
  method: SimulationMethod;
  /** 期待値の下限 (0.01 単位の整数)。null なら券種ごとの採用中の基準。 */
  level: number | null;
  /** 分類ごとに選んだ区分の番号。空ならすべて。 */
  filters: Partial<Record<Dim, number[]>>;
}

interface Rows {
  method: SimulationMethod;
  bet: SimulationBet;
  race: Uint32Array;
  /** 100 円あたりの払戻 (100 円単位)。 */
  pay: Float32Array;
  level: number[] | null;
  codes: Record<Dim, Uint8Array>;
}

export interface Simulation {
  days: string[];
  dayOf: Uint16Array;
  labels: Record<Dim, string[]>;
  rows: Rows[];
  rules: SimulationData['rules'];
  minLevel: number;
}

const NONE = 255;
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
      method: r.method, bet: r.bet, race, codes, level: r.level ?? null,
      pay: Float32Array.from(r.pay, (x) => x / 10),
    };
  });
  return { days: data.days, dayOf, labels, rows, rules: data.rules, minLevel: data.min_level };
}

export interface Stat {
  bets: number;
  hits: number;
  /** 回収率。1 点も無ければ null。 */
  roi: number | null;
  /** 回収率の 95% 区間。的中が 5 点に満たないか、開催日が 1 日だけなら null。 */
  ci: [number, number] | null;
  hitRate: number | null;
  /** 1 点 100 円で購入した場合の収支 (円)。 */
  profit: number;
}

export interface Result {
  total: Stat & {
    /** 累計収支が、それまでの最高額から最も下がった額 (円)。 */
    drawdown: number;
    /** 不的中が続いた最長の点数。 */
    streak: number;
    /** 的中 1 点あたりの払戻倍率。 */
    average: number | null;
  };
  /** 開催のあった月ごとの、月末までの累計収支 (円)。 */
  series: { month: string; profit: number }[];
  /** `by` の区分ごとの成績。`by` 自身の絞り込みは適用しない。 */
  groups: Stat[];
}

/** 開催日ごとの点数と払戻から成績を求める。同じ日のレースは独立ではないため、区間は日単位で計算する。 */
function statOf(bets: Float64Array, paid: Float64Array, hits: number): Stat {
  let n = 0;
  let sum = 0;
  let days = 0;
  for (let d = 0; d < bets.length; d++) {
    n += bets[d];
    sum += paid[d];
    if (bets[d]) days++;
  }
  if (!n) return { bets: 0, hits: 0, roi: null, ci: null, hitRate: null, profit: 0 };
  const roi = sum / n;
  let squares = 0;
  for (let d = 0; d < bets.length; d++) squares += (paid[d] - roi * bets[d]) ** 2;
  const half = days > 1 && hits >= MIN_HITS_FOR_CI ? (1.96 * Math.sqrt((squares * days) / (days - 1))) / n : null;
  return {
    bets: n,
    hits,
    roi,
    ci: half === null ? null : [Math.max(0, roi - half), roi + half],
    hitRate: hits / n,
    profit: Math.round((sum - n) * 100),
  };
}

export function simulate(sim: Simulation, { method, level, filters }: Query, by: Dim): Result {
  const nDays = sim.days.length;
  const nGroups = sim.labels[by].length;
  const bets = Array.from({ length: nGroups }, () => new Float64Array(nDays));
  const paid = Array.from({ length: nGroups }, () => new Float64Array(nDays));
  const hits = new Array<number>(nGroups).fill(0);
  const all = { bets: new Float64Array(nDays), paid: new Float64Array(nDays), hits: 0 };
  const raceBets = new Uint16Array(sim.dayOf.length);
  const raceHit = new Uint8Array(sim.dayOf.length);

  const wanted = (dim: Dim) => {
    const chosen = filters[dim];
    if (!chosen?.length) return null;
    const ok = new Uint8Array(256);
    for (const c of chosen) ok[c] = 1;
    return ok;
  };
  const checks = (Object.keys(filters) as Dim[])
    .filter((dim) => dim !== by)
    .flatMap((dim) => {
      const ok = wanted(dim);
      return ok ? [{ dim, ok }] : [];
    });
  const own = wanted(by);

  for (const rows of sim.rows) {
    if (rows.method !== method) continue;
    const rule = sim.rules[rows.bet];
    const floor = level ?? (rule === undefined ? 0 : Math.round(rule * 100));
    const group = rows.codes[by];
    const tests = checks.map(({ dim, ok }) => ({ codes: rows.codes[dim], ok }));
    rows: for (let i = 0; i < rows.race.length; i++) {
      if (rows.level && rows.level[i] < floor) continue;
      for (const t of tests) if (!t.ok[t.codes[i]]) continue rows;
      const g = group[i];
      const race = rows.race[i];
      const day = sim.dayOf[race];
      const pay = rows.pay[i];
      if (g !== NONE) {
        bets[g][day]++;
        paid[g][day] += pay;
        if (pay > 0) hits[g]++;
      }
      if (own && !own[g]) continue;
      all.bets[day]++;
      all.paid[day] += pay;
      raceBets[race]++;
      if (pay > 0) {
        all.hits++;
        raceHit[race] = 1;
      }
    }
  }

  const shown = filters.year?.length ? new Set(filters.year.map((y) => sim.labels.year[y].slice(0, 4))) : null;
  const series: Result['series'] = [];
  let profit = 0;
  let peak = 0;
  let drawdown = 0;
  sim.days.forEach((date, d) => {
    profit += (all.paid[d] - all.bets[d]) * 100;
    peak = Math.max(peak, profit);
    drawdown = Math.max(drawdown, peak - profit);
    if (shown && !shown.has(date.slice(0, 4))) return;
    const month = date.slice(0, 7);
    const last = series[series.length - 1];
    if (last?.month === month) last.profit = Math.round(profit);
    else series.push({ month, profit: Math.round(profit) });
  });
  let streak = 0;
  let run = 0;
  for (let r = 0; r < raceBets.length; r++) {
    run = raceHit[r] ? 0 : run + raceBets[r];
    streak = Math.max(streak, run);
  }
  const total = statOf(all.bets, all.paid, all.hits);
  return {
    total: {
      ...total,
      drawdown: Math.round(drawdown),
      streak,
      average: total.hits ? ((total.roi ?? 0) * total.bets) / total.hits : null,
    },
    series,
    groups: bets.map((b, g) => statOf(b, paid[g], hits[g])),
  };
}

/** 目盛り。0 を必ず含み、切りのよい間隔で 4 本前後にする。 */
export function niceTicks(values: number[]): number[] {
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  const rough = Math.max(hi - lo, 1) / 4;
  const unit = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * unit >= rough) ?? 10) * unit;
  const first = Math.floor(lo / step);
  const last = Math.ceil(hi / step);
  return Array.from({ length: Math.max(last - first, 1) + 1 }, (_, i) => (first + i) * step);
}
