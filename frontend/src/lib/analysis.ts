/** 条件ごとの成績の集計。シミュレーションと収支の画面で共通に使う。金額の単位はすべて円。 */

/** 的中がこれより少ない区分は、回収率が偶然に左右されるため参考値として扱う。 */
export const FEW_HITS = 20;
/** 的中がこれより少ないと、払戻のばらつきを見積もれないため区間を出さない。 */
const MIN_HITS_FOR_CI = 5;
/** 分類できない行の番号。 */
export const NONE = 255;
/** 購入額の列が無い場合の、1 点の金額。 */
const UNIT = 100;

/** 分類ごとに選んだ区分の番号。空ならすべて。 */
export type Filters<D extends string> = Partial<Record<D, number[]>>;

/** 1 行が 1 点の馬券の表。 */
export interface Rows<D extends string> {
  /** レースの番号。 */
  race: ArrayLike<number>;
  /** 購入額。null ならすべて 100 円。0 円の行は除く。 */
  stake: ArrayLike<number> | null;
  paid: ArrayLike<number>;
  codes: Record<D, Uint8Array>;
  /** `floor` 未満の行を除く。 */
  level?: ArrayLike<number> | null;
  floor?: number;
}

export interface Table<D extends string> {
  /** 開催日。古い順。 */
  days: string[];
  /** レースの番号 → 開催日の番号。レースは古い順に並べる。 */
  dayOf: ArrayLike<number>;
  labels: Record<D, string[]>;
  rows: Rows<D>[];
}

export interface Stat {
  bets: number;
  hits: number;
  stake: number;
  paid: number;
  profit: number;
  /** 回収率。1 点も無ければ null。 */
  roi: number | null;
  /** 回収率の 95% 区間。的中が 5 点に満たないか、開催日が 1 日だけなら null。 */
  ci: [number, number] | null;
  hitRate: number | null;
}

export interface Point {
  /** 期間の表示名 (「2026年12月まで」「12/26 (土)」のもとになる `YYYY-MM` か `YYYY-MM-DD`)。 */
  at: string;
  /** その期間の終わりまでの累計収支。 */
  profit: number;
  /** その期間だけの収支。 */
  delta: number;
}

export interface Result {
  total: Stat & {
    /** 累計収支が、それまでの最高額から最も下がった額。 */
    drawdown: number;
    /** 不的中が続いた最長の点数。 */
    streak: number;
    /** 的中した馬券の平均の払戻倍率。 */
    average: number | null;
  };
  series: Point[];
  /** `by` の区分ごとの成績。`by` 自身の絞り込みは適用しない。 */
  groups: Stat[];
}

class Tally {
  bets = 0;
  hits = 0;
  stake: Float64Array;
  paid: Float64Array;
  constructor(days: number) {
    this.stake = new Float64Array(days);
    this.paid = new Float64Array(days);
  }
  add(day: number, stake: number, paid: number) {
    this.bets++;
    if (paid > 0) this.hits++;
    this.stake[day] += stake;
    this.paid[day] += paid;
  }
  /** 同じ日のレースは独立ではないため、区間は日単位のばらつきから計算する。 */
  stat(): Stat {
    const { bets, hits } = this;
    const sum = (xs: Float64Array) => xs.reduce((a, b) => a + b, 0);
    const stake = sum(this.stake);
    const paid = sum(this.paid);
    if (!stake) return { bets, hits, stake, paid, profit: 0, roi: null, ci: null, hitRate: null };
    const roi = paid / stake;
    let days = 0;
    let squares = 0;
    this.stake.forEach((s, d) => {
      if (s) days++;
      squares += (this.paid[d] - roi * s) ** 2;
    });
    const half =
      days > 1 && hits >= MIN_HITS_FOR_CI ? (1.96 * Math.sqrt((squares * days) / (days - 1))) / stake : null;
    return {
      bets,
      hits,
      stake,
      paid: Math.round(paid),
      profit: Math.round(paid - stake),
      roi,
      ci: half === null ? null : [Math.max(0, roi - half), roi + half],
      hitRate: hits / bets,
    };
  }
}

/** 選んだ区分だけ 1 になる表。絞り込みが無ければ null。 */
function chosen(codes: number[] | undefined): Uint8Array | null {
  if (!codes?.length) return null;
  const ok = new Uint8Array(256);
  for (const c of codes) ok[c] = 1;
  return ok;
}

/**
 * 絞り込んだ馬券の成績と、`by` の区分ごとの成績を求める。
 *
 * 推移の単位が `day` のときは、購入の無い日を除く。年を絞り込むと、推移もその年だけにする。
 */
export function aggregate<D extends string>(
  table: Table<D>,
  filters: Filters<D>,
  by: D,
  unit: 'day' | 'month'
): Result {
  const nDays = table.days.length;
  const all = new Tally(nDays);
  const groups = table.labels[by].map(() => new Tally(nDays));
  const raceBets = new Uint16Array(table.dayOf.length);
  const raceHit = new Uint8Array(table.dayOf.length);
  let hitStake = 0;

  const checks = (Object.keys(filters) as D[])
    .filter((dim) => dim !== by)
    .flatMap((dim) => {
      const ok = chosen(filters[dim]);
      return ok ? [{ dim, ok }] : [];
    });
  const own = chosen(filters[by]);

  for (const rows of table.rows) {
    const group = rows.codes[by];
    const tests = checks.map(({ dim, ok }) => ({ codes: rows.codes[dim], ok }));
    rows: for (let i = 0; i < rows.race.length; i++) {
      if (rows.level && rows.level[i] < (rows.floor ?? 0)) continue;
      for (const t of tests) if (!t.ok[t.codes[i]]) continue rows;
      const stake = rows.stake ? rows.stake[i] : UNIT;
      if (!stake) continue;
      const race = rows.race[i];
      const day = table.dayOf[race];
      const paid = rows.paid[i];
      if (group[i] !== NONE) groups[group[i]].add(day, stake, paid);
      if (own && !own[group[i]]) continue;
      all.add(day, stake, paid);
      raceBets[race]++;
      if (paid > 0) {
        raceHit[race] = 1;
        hitStake += stake;
      }
    }
  }

  const years = (filters as Filters<string>).year;
  const names = (table.labels as Record<string, string[]>).year;
  const shown = years?.length ? new Set(years.map((y) => names[y].slice(0, 4))) : null;
  const series: Point[] = [];
  let profit = 0;
  let peak = 0;
  let drawdown = 0;
  table.days.forEach((date, d) => {
    const delta = all.paid[d] - all.stake[d];
    profit += delta;
    peak = Math.max(peak, profit);
    drawdown = Math.max(drawdown, peak - profit);
    if (shown && !shown.has(date.slice(0, 4))) return;
    if (unit === 'day' && !all.stake[d]) return;
    const at = unit === 'day' ? date : date.slice(0, 7);
    const last = series[series.length - 1];
    if (last?.at === at) {
      last.profit = Math.round(profit);
      last.delta = Math.round(last.delta + delta);
    } else {
      series.push({ at, profit: Math.round(profit), delta: Math.round(delta) });
    }
  });

  let streak = 0;
  let run = 0;
  raceBets.forEach((n, race) => {
    run = raceHit[race] ? 0 : run + n;
    streak = Math.max(streak, run);
  });
  const total = all.stat();
  return {
    total: {
      ...total,
      drawdown: Math.round(drawdown),
      streak,
      average: hitStake ? total.paid / hitStake : null,
    },
    series,
    groups: groups.map((g) => g.stat()),
  };
}

/** 区分を選んでいれば外し、選んでいなければ加える。 */
export function toggled<D extends string>(filters: Filters<D>, dim: D, code: number): Filters<D> {
  const now = filters[dim] ?? [];
  const next = now.includes(code) ? now.filter((c) => c !== code) : [...now, code];
  return { ...filters, [dim]: next };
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

/** 良い向きなら緑、悪い向きなら赤。どちらでもなければ色を付けない。 */
export const toneOf = (up: boolean | null) =>
  up === null ? '' : up ? 'text-success' : 'text-destructive';
