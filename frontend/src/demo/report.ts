/**
 * デモのモデルの画面。前進検証の成績と、シミュレーション用のデータ。
 *
 * 成績の表 (購入方法ごとの回収率、期待値と回収率、オッズの変動、連系) は、docs/ai-model.md に
 * 公開している集計値に合わせる。画面と文書で数字が食い違わないようにするためで、
 * レースごとの値は含まない。シミュレーションの 1 点ずつの行は、乱数から作った架空のもの。
 */
import type { EdgeBand, EdgeBetReport, EdgeCalibration, EdgePeriods, EdgeReport, SimulationBet, SimulationData } from '@/types/api';

import { COURSES } from './races';
import { randomOf } from './random';

type Summary = { bets: number; roi: number; ci: [number, number]; hit: number; average?: number };

const summary = ({ bets, roi, ci, hit, average = 150 }: Summary) => ({
  bets,
  stake: bets * average,
  roi,
  ci,
  hit_rate: hit,
});

/** 期間ごとの成績。docs/ai-model.md の「期間ごとの成績」。 */
function periods(chosen: Summary, later: Summary, recent: Summary): EdgePeriods {
  return {
    chosen: { ...summary(chosen), days: 1_870 },
    later: { ...summary(later), days: 950 },
    recent: { ...summary(recent), days: 420 },
    years: [],
  };
}

const win: EdgeBetReport = {
  rule: 1,
  ...periods(
    { bets: 21_775, roi: 1.126, ci: [1.075, 1.18], hit: 0.113, average: 141 },
    { bets: 8_354, roi: 1.115, ci: [1.048, 1.188], hit: 0.11, average: 141 },
    { bets: 3_255, roi: 1.08, ci: [0.98, 1.186], hit: 0.108, average: 141 }
  ),
  moved: { picks: 0.97, all: 1.105, spread: 0.22 },
};

const place: EdgeBetReport = {
  rule: 1,
  ...periods(
    { bets: 16_864, roi: 1.135, ci: [1.093, 1.176], hit: 0.224, average: 195 },
    { bets: 4_073, roi: 1.054, ci: [0.984, 1.129], hit: 0.22, average: 195 },
    { bets: 1_483, roi: 1.019, ci: [0.909, 1.135], hit: 0.218, average: 195 }
  ),
  moved: { picks: 0.966, all: 1.083, spread: 0.2 },
};

const method = (m: EdgeReport['methods']['win'][number]['method'], s: Summary) => ({ method: m, ...summary(s) });

/** 期待値の区分ごとの見込みと実際。docs/ai-model.md の「期待値と実際の回収率」。 */
function calibration(rows: [low: number, high: number, bets: number, expected: number, roi: number][]): EdgeCalibration[] {
  return rows.map(([low, high, bets, expected, roi]) => {
    const half = 1.6 / Math.sqrt(bets / 40);
    return { low, high, expected, ...summary({ bets, roi, ci: [roi - half * roi, roi + half * roi], hit: 0.1 }) };
  });
}

/** 単勝オッズの帯ごとの購入候補。点数と回収率は架空。 */
function bands(rows: [low: number, high: number, runners: number, bets: number, roi: number | null][]): EdgeBand[] {
  return rows.map(([low, high, runners, bets, roi]) => ({
    low,
    high,
    runners,
    bets,
    stake: bets * 150,
    roi,
    ci: roi == null ? null : [roi * 0.9, roi * 1.1],
    hit_rate: null,
  }));
}

export const demoReport: EdgeReport = {
  first_year: 2009,
  last_date: '2026-12-20',
  races: 62_182,
  trained_at: '20261221T031500',
  trained_races: 62_182,
  features: 186,
  rules: { win: 1, place: 1 },
  bets: { win, place },
  methods: {
    win: [
      method('favorite', { bets: 62_182, roi: 0.779, ci: [0.769, 0.788], hit: 0.33 }),
      method('top_pick', { bets: 62_182, roi: 0.802, ci: [0.792, 0.811], hit: 0.3 }),
      method('flat', { bets: 62_046, roi: 1.032, ci: [0.993, 1.072], hit: 0.09 }),
      method('value', { bets: 21_775, roi: 1.126, ci: [1.075, 1.18], hit: 0.113 }),
    ],
    place: [
      method('favorite', { bets: 62_182, roi: 0.837, ci: [0.832, 0.842], hit: 0.64 }),
      method('top_pick', { bets: 62_182, roi: 0.844, ci: [0.839, 0.849], hit: 0.6 }),
      method('flat', { bets: 25_548, roi: 1.085, ci: [1.049, 1.12], hit: 0.21 }),
      method('value', { bets: 16_864, roi: 1.135, ci: [1.093, 1.176], hit: 0.224 }),
    ],
  },
  calibration: {
    win: calibration([
      [0, 0.6, 188_010, 0.443, 0.419],
      [0.6, 0.7, 121_374, 0.657, 0.642],
      [0.7, 0.8, 213_387, 0.752, 0.734],
      [0.8, 0.9, 191_471, 0.846, 0.842],
      [0.9, 1, 100_015, 0.944, 0.938],
      [1, 1.1, 41_741, 1.042, 0.999],
      [1.1, 100, 20_305, 1.181, 1.099],
    ]),
    place: calibration([
      [0, 0.6, 121_572, 0.467, 0.403],
      [0.6, 0.7, 122_572, 0.658, 0.619],
      [0.7, 0.8, 262_072, 0.754, 0.746],
      [0.8, 0.9, 255_804, 0.845, 0.846],
      [0.9, 1, 88_735, 0.938, 0.947],
      [1, 1.1, 19_495, 1.038, 1.046],
      [1.1, 100, 6_053, 1.168, 1.209],
    ]),
  },
  bands: {
    win: bands([
      [0, 3, 61_204, 1_210, 1.04],
      [3, 5, 78_115, 2_640, 1.09],
      [5, 10, 142_380, 6_115, 1.12],
      [10, 20, 168_402, 6_830, 1.15],
      [20, 50, 211_966, 4_122, 1.13],
      [50, 1000, 214_236, 858, 1.21],
    ]),
    place: bands([
      [0, 3, 61_204, 3_980, 1.08],
      [3, 5, 78_115, 4_512, 1.12],
      [5, 10, 142_380, 5_206, 1.16],
      [10, 20, 168_402, 2_518, 1.17],
      [20, 50, 211_966, 578, 1.09],
      [50, 1000, 214_236, 70, null],
    ]),
  },
  later_from: 2018,
  recent_from: 2023,
  combos: {
    first_year: 2012,
    bets: {
      quinella: periods(
        { bets: 14_291, roi: 1.132, ci: [1.048, 1.215], hit: 0.069 },
        { bets: 7_790, roi: 1.092, ci: [0.986, 1.201], hit: 0.068 },
        { bets: 3_440, roi: 0.99, ci: [0.849, 1.137], hit: 0.066 }
      ),
      exacta: periods(
        { bets: 6_116, roi: 1.069, ci: [0.918, 1.223], hit: 0.049 },
        { bets: 3_325, roi: 1.089, ci: [0.909, 1.276], hit: 0.049 },
        { bets: 1_470, roi: 0.905, ci: [0.665, 1.173], hit: 0.047 }
      ),
      wide: periods(
        { bets: 37_128, roi: 1.087, ci: [1.042, 1.134], hit: 0.101 },
        { bets: 17_480, roi: 1.056, ci: [0.999, 1.113], hit: 0.1 },
        { bets: 7_730, roi: 0.931, ci: [0.858, 1.004], hit: 0.098 }
      ),
      trio: periods(
        { bets: 11_945, roi: 1.132, ci: [1.028, 1.235], hit: 0.058 },
        { bets: 5_795, roi: 1.148, ci: [1.02, 1.282], hit: 0.058 },
        { bets: 2_560, roi: 1.094, ci: [0.921, 1.276], hit: 0.057 }
      ),
      trifecta: periods(
        { bets: 1_183, roi: 1.066, ci: [0.683, 1.496], hit: 0.027 },
        { bets: 855, roi: 1.018, ci: [0.633, 1.472], hit: 0.027 },
        { bets: 380, roi: 1.098, ci: [0.411, 1.925], hit: 0.026 }
      ),
    },
  },
  staking: { bank: 10_000, cap: 0.05, unit: 100 },
  minutes: 6,
};

// ── シミュレーション ──────────────────────────────────────────────────────

const SHARE_UNIT = 100_000;
const CAP = 0.05;
const MAX_BANK = 30_000;

/** 1 レースあたりの点数の見込み、倍率の幅、回収率の水準。 */
const PLAN: Record<SimulationBet, { rate: number; price: [number, number]; roi: number; from: string }> = {
  win: { rate: 0.36, price: [2.2, 60], roi: 1.12, from: '2009' },
  place: { rate: 0.2, price: [1.2, 8], roi: 1.13, from: '2009' },
  quinella: { rate: 0.3, price: [6, 120], roi: 1.11, from: '2012' },
  exacta: { rate: 0.14, price: [12, 240], roi: 1.06, from: '2012' },
  wide: { rate: 0.6, price: [3, 40], roi: 1.07, from: '2012' },
  trio: { rate: 0.24, price: [15, 400], roi: 1.12, from: '2012' },
  trifecta: { rate: 0.04, price: [60, 2000], roi: 1.05, from: '2012' },
};

const LABELS = {
  course: COURSES,
  class: ['新馬', '未勝利', '1勝クラス', '2勝クラス', '3勝クラス', 'オープン・L', 'G3', 'G2', 'G1', '障害'],
  surface: ['芝', 'ダート', '障害'],
  distance: ['1300m以下', '1400〜1600m', '1700〜2000m', '2100m以上'],
  going: ['良', '稍重', '重', '不良'],
  field: ['10頭以下', '11〜14頭', '15頭以上'],
};
const ODDS_LABELS = ['3倍未満', '3〜5倍', '5〜10倍', '10〜20倍', '20〜50倍', '50倍以上'];
const RANK_LABELS = ['1〜3番人気', '4〜6番人気', '7〜9番人気', '10番人気以下'];
const ODDS_EDGES = [3, 5, 10, 20, 50, Infinity];
const CLASS_WEIGHT = [6, 30, 28, 16, 8, 6, 2, 1, 0.6, 2.4];

const b36 = (n: number) => n.toString(36);

function weighted(weights: number[], u: number): number {
  const total = weights.reduce((a, b) => a + b, 0);
  let at = u * total;
  for (let i = 0; i < weights.length; i += 1) if ((at -= weights[i]) <= 0) return i;
  return weights.length - 1;
}

let simulation: SimulationData | null = null;

/** 2009 年から先週までの開催日に、1 日 24〜36 レースを並べ、券種ごとに購入候補を引く。 */
export function demoSimulation(): SimulationData {
  if (simulation) return simulation;
  const random = randomOf('simulation');
  const days: string[] = [];
  const perDay: number[] = [];
  for (let t = Date.parse('2009-01-04T00:00:00Z'); t <= Date.parse('2026-12-20T00:00:00Z'); t += 86_400_000) {
    const d = new Date(t);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) continue;
    // 正月とお盆の休みを再現するほどの意味はないので、たまに休む日を入れるだけにする
    if (random.next() < 0.04) continue;
    days.push(d.toISOString().slice(0, 10));
    perDay.push(random.next() < 0.3 ? 36 : 24);
  }
  const raceCount = perDay.reduce((a, b) => a + b, 0);
  const raceDay: number[] = [];
  perDay.forEach((n, i) => {
    for (let k = 0; k < n; k += 1) raceDay.push(i);
  });

  const codes = { course: '', class: '', surface: '', distance: '', going: '', field: '' };
  for (let r = 0; r < raceCount; r += 1) {
    const month = Number(days[raceDay[r]].slice(5, 7));
    const summer = month >= 7 && month <= 8;
    const course = summer ? random.pick([0, 1, 3, 9, 6]) : random.pick([4, 5, 7, 8, 8, 5, 4, 7, 2, 6]);
    const cls = weighted(CLASS_WEIGHT, random.next());
    const jump = cls === 9;
    codes.course += b36(course);
    codes.class += b36(cls);
    codes.surface += jump ? '2' : random.next() < 0.52 ? '0' : '1';
    codes.distance += b36(jump ? 3 : weighted([3, 4, 3.5, 1.5], random.next()));
    codes.going += random.next() < 0.02 ? '-' : b36(weighted([70, 17, 9, 4], random.next()));
    codes.field += b36(weighted([2, 4, 5], random.next()));
  }

  const rows: SimulationData['rows'] = [];
  for (const bet of Object.keys(PLAN) as SimulationBet[]) {
    const plan = PLAN[bet];
    const single = bet === 'win' || bet === 'place';
    const picked: { race: number; level: number; price: number; share: number; odds?: number; rank?: number }[] = [];
    for (let r = 0; r < raceCount; r += 1) {
      if (days[raceDay[r]] < plan.from) continue;
      let count = 0;
      while (random.next() < plan.rate / (1 + plan.rate) && count < 4) count += 1;
      for (let k = 0; k < count; k += 1) {
        const price = Math.exp(random.between(Math.log(plan.price[0]), Math.log(plan.price[1])));
        const ev = 1 + Math.min(1.2, -Math.log(1 - random.next()) * 0.1);
        const share = Math.min(CAP, (ev - 1) / (price - 1));
        // 基準額を最大にしても 50 円に届かない点は、どの条件でも購入しない
        if (share * MAX_BANK < 50) continue;
        const winOdds = bet === 'place' ? price * random.between(2.2, 4) : price;
        const rank = Math.min(3, Math.floor(Math.log(winOdds) / Math.log(4.2)));
        picked.push({
          race: r,
          level: Math.floor(ev * 100),
          price,
          share: Math.round(share * SHARE_UNIT),
          odds: single ? ODDS_EDGES.findIndex((e) => winOdds < e) : undefined,
          rank: single ? Math.max(0, rank) : undefined,
        });
      }
    }
    // 購入額で重みを付けた期待値の平均が、水準の回収率になるように当たりの確率を合わせる
    const weight = picked.reduce((s, p) => s + p.share, 0);
    const mean = picked.reduce((s, p) => s + (p.share * p.level) / 100, 0) / weight;
    const scale = plan.roi / mean;
    const pay = picked.map((p) => (random.next() < Math.min(0.95, ((p.level / 100) * scale) / p.price) ? Math.round(p.price * 10) : 0));
    rows.push({
      bet,
      race: picked.map((p, i) => p.race - (i === 0 ? 0 : picked[i - 1].race)),
      pay,
      level: picked.map((p) => p.level),
      share: picked.map((p) => p.share),
      ...(single && {
        odds: picked.map((p) => b36(p.odds!)).join(''),
        rank: picked.map((p) => b36(p.rank!)).join(''),
      }),
    });
  }

  simulation = {
    rules: { win: 1, place: 1, quinella: 1, exacta: 1, wide: 1, trio: 1, trifecta: 1 },
    min_level: 1,
    bank: 10_000,
    max_bank: MAX_BANK,
    share_unit: SHARE_UNIT,
    days,
    races_per_day: perDay,
    race_dims: Object.fromEntries(
      Object.entries(LABELS).map(([dim, labels]) => [dim, { labels, codes: codes[dim as keyof typeof codes] }])
    ) as SimulationData['race_dims'],
    bet_dims: { odds: ODDS_LABELS, rank: RANK_LABELS },
    rows,
  };
  return simulation;
}
