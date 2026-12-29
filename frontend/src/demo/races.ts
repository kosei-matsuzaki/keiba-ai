/**
 * デモの開催日のレース、出馬表、AI の予測、払戻、過去走を作る。
 *
 * 値はすべて乱数から作った架空のもの。データベースは読まない。オッズは支持率から、
 * AI の予測は支持率をずらして作り、期待値と購入額は画面と同じ式 (docs/ai-model.md) で求める。
 */
import { wakuOf } from '@/lib/waku';
import type {
  EdgeCombo,
  EdgeRace,
  EdgeRunner,
  EntrySummary,
  HorsePastRun,
  PayoutEntry,
  RaceDetail,
  RaceSummary,
} from '@/types/api';

import { DEMO_NOW } from './clock';
import { HEADS, JOCKEYS, SPECIAL_NAMES, TAILS } from './names';
import { randomOf, type Random } from './random';

export const DEMO_DAY = '2026-12-27';

/** 購入額の決め方。docs/ai-model.md の「購入条件と購入額」と同じ。 */
const BANK = 10_000;
const CAP = 0.05;
const UNIT = 100;
/** 期待値の下限。 */
export const RULE = 1;

/** 発表されたオッズを取得した時刻。発走前のレースは、この時点の予測を示す。 */
const ODDS_AT = '2026-12-27T13:30:00+09:00';
/** 着順の乱数の種。デモの開催日の結果が、極端な負けにならない種を選んである。 */
const RESULT_SALT = 'result-9';
const MAIN_SEED = 'main-1';

interface Spec {
  raceId: string;
  date: string;
  course: string;
  name: string;
  raceClass: string;
  surface: '芝' | 'ダ';
  distance: number;
  runners: number;
  /** 発走時刻 (HH:MM)。 */
  post: string;
  /** 2 歳戦か。 */
  young: boolean;
  /** 乱数の種。省略すると race_id。 */
  seed?: string;
}

const COURSE_CODE: Record<string, string> = {
  札幌: '01', 函館: '02', 福島: '03', 新潟: '04', 東京: '05', 中山: '06', 中京: '07', 京都: '08', 阪神: '09', 小倉: '10',
};
export const COURSES = Object.keys(COURSE_CODE);

/** race_id は 年 + 競馬場 + 回 + 日 + R。 */
export const raceIdOf = (date: string, course: string, kai: number, day: number, no: number) =>
  `${date.slice(0, 4)}${COURSE_CODE[course]}${String(kai).padStart(2, '0')}${String(day).padStart(2, '0')}${String(no).padStart(2, '0')}`;

type Row = [no: number, name: string, raceClass: string, surface: '芝' | 'ダ', distance: number, runners: number, post: string];

/** 12/27 の中山と阪神。レース名と重賞はすべて架空。 */
const PROGRAM: Record<string, Row[]> = {
  中山: [
    [1, '2歳未勝利', '未勝利', 'ダ', 1200, 16, '10:00'],
    [2, '2歳未勝利', '未勝利', '芝', 2000, 14, '10:30'],
    [3, '2歳新馬', '新馬', 'ダ', 1800, 13, '11:00'],
    [4, '3歳以上1勝クラス', '1勝クラス', 'ダ', 1200, 16, '11:30'],
    [5, '2歳新馬', '新馬', '芝', 1600, 12, '12:20'],
    [6, '3歳以上1勝クラス', '1勝クラス', 'ダ', 1800, 15, '12:50'],
    [7, '3歳以上1勝クラス', '1勝クラス', '芝', 2000, 13, '13:20'],
    [8, '3歳以上2勝クラス', '2勝クラス', 'ダ', 1200, 16, '13:55'],
    [9, '綿雪特別(2勝)', '2勝クラス', '芝', 2200, 11, '14:30'],
    [10, '朝凪ステークス(3勝)', '3勝クラス', 'ダ', 1800, 16, '15:05'],
    [11, '星灯ステークス(GIII)', 'G3', '芝', 1600, 16, '15:45'],
    [12, '3歳以上2勝クラス', '2勝クラス', 'ダ', 1200, 16, '16:25'],
  ],
  阪神: [
    [1, '2歳未勝利', '未勝利', 'ダ', 1400, 16, '09:50'],
    [2, '2歳未勝利', '未勝利', '芝', 1600, 15, '10:20'],
    [3, '2歳未勝利', '未勝利', 'ダ', 1800, 14, '10:50'],
    [4, '2歳新馬', '新馬', '芝', 1800, 11, '11:20'],
    [5, '3歳以上1勝クラス', '1勝クラス', 'ダ', 1400, 16, '12:10'],
    [6, '3歳以上1勝クラス', '1勝クラス', '芝', 2200, 12, '12:40'],
    [7, '3歳以上1勝クラス', '1勝クラス', 'ダ', 1800, 16, '13:10'],
    [8, '3歳以上2勝クラス', '2勝クラス', '芝', 1400, 14, '13:40'],
    [9, '夕映特別(2勝)', '2勝クラス', 'ダ', 2000, 13, '14:15'],
    [10, '花筏ステークス(3勝)', '3勝クラス', '芝', 1200, 18, '14:50'],
    [11, '霜華ステークス(L)', 'Listed', 'ダ', 1400, 16, '15:30'],
    [12, '3歳以上1勝クラス', '1勝クラス', '芝', 1600, 16, '16:05'],
  ],
};

/** 中山・阪神とも 5 回 8 日。 */
const TODAY: Spec[] = Object.entries(PROGRAM).flatMap(([course, rows]) =>
  rows.map(([no, name, raceClass, surface, distance, runners, post]) => ({
    raceId: raceIdOf(DEMO_DAY, course, 5, 8, no),
    date: DEMO_DAY,
    course,
    name,
    raceClass,
    surface,
    distance,
    runners,
    post,
    young: name.startsWith('2歳'),
    // レースの画面の例にする重賞は、単勝・複勝・連系の候補がそろう種を選んである
    seed: course === '中山' && no === 11 ? MAIN_SEED : undefined,
  }))
);

/** モデルの画面の「計算の例」が開くレース (src/components/EdgeExplainer.tsx の EXAMPLE)。 */
const EXAMPLE: Spec = {
  raceId: '202609050407',
  date: '2026-12-13',
  course: '阪神',
  name: '3歳以上1勝クラス',
  raceClass: '1勝クラス',
  surface: 'ダ',
  distance: 1800,
  runners: 15,
  post: '13:10',
  young: false,
};

const FACTORS = ['過去の成績', '騎手・厩舎', '調教', '血統', '適性', '馬の状態', '脚質・展開', 'オッズの推移', '売上', '評価の履歴'];

const round1 = (x: number) => Math.round(x * 10) / 10;
const round10 = (x: number) => Math.max(100, Math.round(x / 10) * 10);
const timeOfSpec = (s: Spec) => Date.parse(`${s.date}T${s.post}:00+09:00`);

/** 購入額。基準額 ×（期待値 − 1）÷（倍率 − 1）を 100 円単位に四捨五入し、上限を 500 円とする。 */
export function stakeOf(ev: number, price: number): number {
  if (ev < RULE || price <= 1) return 0;
  const share = Math.min(CAP, (ev - 1) / (price - 1));
  return Math.round((BANK * share) / UNIT) * UNIT;
}

/** 支持率から、Plackett-Luce で着順を引いたときの 3 着以内の確率。 */
function top3Of(weights: number[], random: Random, trials = 3000): number[] {
  const hits = new Array(weights.length).fill(0);
  for (let t = 0; t < trials; t += 1) {
    const left = weights.map((w, i) => ({ w, i }));
    for (let k = 0; k < 3 && left.length; k += 1) {
      const total = left.reduce((s, x) => s + x.w, 0);
      let at = random.next() * total;
      const j = left.findIndex((x) => (at -= x.w) <= 0);
      const [won] = left.splice(j < 0 ? left.length - 1 : j, 1);
      hits[won.i] += 1;
    }
  }
  return hits.map((h) => h / trials);
}

/** 重みに比例する確率で、着順を 1 着から並べる。 */
function orderOf(weights: number[], random: Random): number[] {
  const left = weights.map((w, i) => ({ w, i }));
  const order: number[] = [];
  while (left.length) {
    const total = left.reduce((s, x) => s + x.w, 0);
    let at = random.next() * total;
    const j = left.findIndex((x) => (at -= x.w) <= 0);
    order.push(left.splice(j < 0 ? left.length - 1 : j, 1)[0].i);
  }
  return order;
}

/** 差を要因に分ける。残りは画面が「その他」にまとめる。 */
function factorsOf(diff: number, random: Random) {
  const labels = random.shuffle(FACTORS).slice(0, random.int(4, 6));
  const shares = [0.42, 0.26, 0.18, -0.12, 0.09, -0.06];
  return labels.map((label, i) => ({ label, effect: diff * shares[i] * random.between(0.8, 1.2) }));
}

interface Horse {
  id: string;
  name: string;
  /** 能力。過去走の着順にも使う。 */
  ability: number;
  age: number;
  sex: string;
  /** 出走するレースのクラス。過去走のクラスをここから逆にたどる。 */
  raceClass: string;
}

const horses = new Map<string, Horse>();
const usedNames = new Set<string>();

/**
 * 1 レース分の馬名。同じレースの中では、前半の語も後半の語も重ねない
 * (「イソシギ〜」が 3 頭並ぶと、作った名前だと分かってしまう)。ほかのレースの馬とも重ねない。
 */
function namesOf(n: number, random: Random): string[] {
  const heads = random.shuffle(HEADS);
  const tails = random.shuffle(TAILS);
  const usedTails = new Set<string>();
  const out: string[] = [];
  for (const head of heads) {
    if (out.length === n) break;
    const tail = tails.find((t) => !usedTails.has(t) && (head + t).length <= 9 && !usedNames.has(head + t));
    if (!tail) continue;
    usedTails.add(tail);
    usedNames.add(head + tail);
    out.push(head + tail);
  }
  return out;
}

const horseIdOf = (spec: Spec, no: number) => `demo-${spec.raceId}-${String(no).padStart(2, '0')}`;

export interface DemoRace {
  summary: RaceSummary;
  detail: RaceDetail;
  edge: EdgeRace;
}

function buildRace(spec: Spec): DemoRace {
  const random = randomOf(spec.seed ?? spec.raceId);
  const n = spec.runners;
  const finished = timeOfSpec(spec) + 10 * 60_000 <= DEMO_NOW;
  const names = namesOf(n, randomOf(`${spec.raceId}-names`));
  const riders = randomOf(`${spec.raceId}-riders`).shuffle(JOCKEYS);
  const started = timeOfSpec(spec) <= DEMO_NOW;

  // 市場の支持率と単勝オッズ (控除率 20%)
  const ability = Array.from({ length: n }, () => random.normal());
  const raw = ability.map((z) => Math.exp(1.1 * z));
  const rawSum = raw.reduce((a, b) => a + b, 0);
  const winOdds = raw.map((w) => Math.min(299.9, Math.max(1.3, round1((0.8 * rawSum) / w))));
  const inv = winOdds.map((o) => 1 / o);
  const invSum = inv.reduce((a, b) => a + b, 0);
  const marketWin = inv.map((x) => x / invSum);
  const marketTop3 = top3Of(marketWin, random);

  // AI は市場の予測をずらす。2〜3 頭を大きく上に見る
  const boosted = new Set(random.shuffle([...Array(n).keys()]).slice(0, random.int(2, 3)));
  const lift = marketWin.map((_, i) => Math.exp(0.1 * random.normal() + (boosted.has(i) ? random.between(0.2, 0.38) : -0.04)));
  const aiRaw = marketWin.map((m, i) => m * lift[i]);
  const aiSum = aiRaw.reduce((a, b) => a + b, 0);
  const pWin = aiRaw.map((x) => x / aiSum);
  const top3Raw = marketTop3.map((m, i) => Math.min(0.95, m * Math.pow(lift[i], 0.9)));
  const top3Sum = top3Raw.reduce((a, b) => a + b, 0);
  const pTop3 = top3Raw.map((x) => Math.min(0.97, (3 * x) / top3Sum));

  // 複勝の払戻の見込みは、市場の予測で期待値が 0.78 前後になる額。発表は、その前後の幅で示す
  const placeMid = marketTop3.map((m) => Math.max(1.1, 0.78 / Math.max(m, 0.02)));
  const placeLow = placeMid.map((x) => Math.max(1.1, round1(x * 0.8)));
  const placeHigh = placeMid.map((x, i) => Math.max(placeLow[i] + 0.1, round1(x * random.between(1.35, 1.65))));
  const placePayout = placeLow.map((low, i) => Math.round((low + 0.3 * (placeHigh[i] - low)) * 100) / 100);

  // 結果。着順は AI の予測の強さで引く。乱数は結果だけ別にして、オッズを変えずに引き直せるようにする
  const outcome = randomOf(`${spec.raceId}-${RESULT_SALT}`);
  const order = finished ? orderOf(pWin, outcome) : [];
  const finish = new Array<number | null>(n).fill(null);
  order.forEach((i, k) => (finish[i] = k + 1));
  const finalWin = winOdds.map((o) => Math.max(1.1, round1(o * Math.exp(0.08 * random.normal()))));
  const finalPlaceLow = placeLow.map((x) => Math.max(1.0, round1(x * Math.exp(0.06 * random.normal()))));
  const finalPlaceHigh = finalPlaceLow.map((x, i) => Math.max(x, round1(x * (placeHigh[i] / placeLow[i]))));
  const placePaid = finalPlaceLow.map((low, i) => round10((low + random.between(0, 0.35) * (finalPlaceHigh[i] - low)) * 100));

  const runners: EdgeRunner[] = Array.from({ length: n }, (_, i) => {
    const evWin = pWin[i] * winOdds[i];
    const evPlace = pTop3[i] * placePayout[i];
    const stakeWin = stakeOf(evWin, winOdds[i]);
    const stakePlace = stakeOf(evPlace, placePayout[i]);
    const place = finish[i] != null && finish[i]! <= 3;
    return {
      post_position: i + 1,
      horse_name: names[i],
      finish_position: finish[i],
      return_win: finished ? (finish[i] === 1 ? Math.round(finalWin[i] * 100) : 0) : null,
      return_place: finished ? (place ? placePaid[i] : 0) : null,
      win_odds: winOdds[i],
      place_low: placeLow[i],
      place_high: placeHigh[i],
      market_win: marketWin[i],
      market_top3: marketTop3[i],
      p_win: pWin[i],
      p_top3: pTop3[i],
      place_payout: placePayout[i],
      ev_win: evWin,
      ev_place: evPlace,
      pick_win: stakeWin >= UNIT,
      pick_place: stakePlace >= UNIT,
      stake_win: stakeWin,
      stake_place: stakePlace,
      factors: {
        win: factorsOf(pWin[i] - marketWin[i], random),
        place: factorsOf(pTop3[i] - marketTop3[i], random),
      },
    };
  });

  const payouts = finished ? payoutsOf(order, finalWin, placePaid, n, random) : [];
  const combos = combosOf(runners, payouts, finished);

  const popularityOf = (odds: number[]) => odds.map((o) => odds.filter((x) => x < o).length + 1);
  const shownOdds = finished ? finalWin : winOdds;
  const popularity = popularityOf(shownOdds);
  const weather = spec.course === '中山' ? '晴' : '曇';
  const going = spec.course === '阪神' && spec.surface === 'ダ' ? '稍' : '良';

  const entries: EntrySummary[] = runners.map((r, i) => {
    const id = horseIdOf(spec, i + 1);
    const jr = randomOf(`${id}-profile`);
    const horse: Horse = {
      id,
      name: names[i],
      ability: ability[i],
      age: spec.young ? 2 : jr.pick([3, 3, 4, 4, 5, 6]),
      sex: jr.pick(spec.young ? ['牡', '牡', '牝'] : ['牡', '牡', '牡', '牝', '牝', 'セ']),
      raceClass: spec.raceClass,
    };
    horses.set(id, horse);
    return {
      horse_id: id,
      horse_name: horse.name,
      post_position: i + 1,
      jockey_id: null,
      jockey_name: riders[i],
      trainer_id: null,
      age: horse.age,
      sex: horse.sex,
      horse_weight: 2 * jr.int(214, 262),
      horse_weight_diff: 2 * jr.int(-5, 6),
      odds_win: shownOdds[i],
      odds_place: finished ? [finalPlaceLow[i], finalPlaceHigh[i]] : null,
      popularity: popularity[i],
      finish_position: r.finish_position,
    };
  });

  const summary: RaceSummary = {
    race_id: spec.raceId,
    date: spec.date,
    course: spec.course,
    surface: spec.surface,
    distance: spec.distance,
    race_class: spec.raceClass,
    n_runners: n,
    name: spec.name,
    post_time: `${spec.date}T${spec.post}:00+09:00`,
  };
  const winPay = payouts.find((p) => p.bet_type === '単勝');
  return {
    summary,
    detail: {
      ...summary,
      weather,
      track_condition: going,
      entries,
      payout_win: winPay?.amount ?? null,
      payout_place: null,
      payouts,
    },
    edge: {
      race_id: spec.raceId,
      source: 'model',
      odds: started ? 'fixed' : 'live',
      odds_at: started ? null : ODDS_AT,
      minutes_before: started ? 6 : null,
      runners,
      combos,
    },
  };
}

/** 確定払戻。連系は単勝オッズの積からおおよその額を作る。 */
function payoutsOf(order: number[], odds: number[], placePaid: number[], n: number, random: Random): PayoutEntry[] {
  const [a, b, c] = order;
  const no = (i: number) => i + 1;
  const pair = (x: number, y: number) => [no(x), no(y)].sort((p, q) => p - q).join('-');
  const noise = () => Math.exp(0.25 * random.normal());
  const quinella = round10(odds[a] * odds[b] * 55 * noise());
  const wide = (x: number, y: number) => round10(Math.max(110, odds[x] * odds[y] * 16 * noise()));
  const trio = round10(Math.max(200, odds[a] * odds[b] * odds[c] * 12 * noise()));
  const frames = [wakuOf(no(a), n), wakuOf(no(b), n)].sort((p, q) => p - q);
  return [
    { bet_type: '単勝', combo: String(no(a)), amount: Math.round(odds[a] * 100), popularity: null },
    ...[a, b, c].map((i) => ({ bet_type: '複勝', combo: String(no(i)), amount: placePaid[i], popularity: null })),
    { bet_type: '枠連', combo: frames.join('-'), amount: round10(quinella * 0.85), popularity: null },
    { bet_type: '馬連', combo: pair(a, b), amount: quinella, popularity: null },
    { bet_type: '馬単', combo: `${no(a)}→${no(b)}`, amount: round10(quinella * random.between(1.5, 2.2)), popularity: null },
    { bet_type: 'ワイド', combo: pair(a, b), amount: wide(a, b), popularity: null },
    { bet_type: 'ワイド', combo: pair(a, c), amount: wide(a, c), popularity: null },
    { bet_type: 'ワイド', combo: pair(b, c), amount: wide(b, c), popularity: null },
    { bet_type: '三連複', combo: [no(a), no(b), no(c)].sort((p, q) => p - q).join('-'), amount: trio, popularity: null },
    { bet_type: '三連単', combo: `${no(a)}→${no(b)}→${no(c)}`, amount: round10(trio * random.between(4.5, 6.5)), popularity: null },
  ];
}

/** 連系の購入候補。複勝の期待値が高い馬どうしのワイドと三連複。 */
function combosOf(runners: EdgeRunner[], payouts: PayoutEntry[], finished: boolean): EdgeCombo[] {
  const good = [...runners].filter((r) => r.ev_place >= 0.92).sort((x, y) => y.ev_place - x.ev_place);
  const out: EdgeCombo[] = [];
  const paidOf = (type: string, combo: string) =>
    finished ? (payouts.find((p) => p.bet_type === type && p.combo === combo)?.amount ?? 0) : null;
  if (good.length >= 2) {
    const [x, y] = good;
    const numbers = [x.post_position, y.post_position].sort((p, q) => p - q);
    const price = round1(0.775 / Math.max(0.8 * x.market_top3 * y.market_top3, 0.004));
    const ev = Math.sqrt(x.ev_place * y.ev_place) * 1.08;
    const stake = stakeOf(ev, price);
    if (stake >= UNIT) out.push({ bet: 'wide', numbers, ev, price, stake, paid: paidOf('ワイド', numbers.join('-')) });
  }
  if (good.length >= 3) {
    const trio = good.slice(0, 3);
    const numbers = trio.map((r) => r.post_position).sort((p, q) => p - q);
    const price = round1(0.725 / Math.max(trio.reduce((s, r) => s * r.market_top3, 1) * 0.55, 0.0008));
    const ev = Math.cbrt(trio.reduce((s, r) => s * r.ev_place, 1)) * 1.1;
    const stake = stakeOf(ev, price);
    if (stake >= UNIT) out.push({ bet: 'trio', numbers, ev, price, stake, paid: paidOf('三連複', numbers.join('-')) });
  }
  return out;
}

let built: Map<string, DemoRace> | null = null;

/** デモで開けるレース。12/27 の 24 レースと、計算の例のレース。 */
export function demoRaces(): Map<string, DemoRace> {
  if (!built) built = new Map([...TODAY, EXAMPLE].map((s) => [s.raceId, buildRace(s)]));
  return built;
}

export const todayRaces = () => [...demoRaces().values()].filter((r) => r.summary.date === DEMO_DAY);

// ── 過去走 ────────────────────────────────────────────────────────────────

/** クラスの段。過去走は、勝つたびに 1 段下のクラスだったとして、今のクラスから逆にたどる。 */
const LADDER = ['新馬', '未勝利', '1勝クラス', '2勝クラス', '3勝クラス', 'OP'];
const OPEN = 5;

/** その馬の、この日より前の 5 走まで。能力が高いほど上位に来やすい。新馬戦の馬には無い。 */
export function pastRunsOf(horseId: string, before: string, limit = 5): HorsePastRun[] {
  demoRaces();
  const horse = horses.get(horseId);
  if (!horse || horse.raceClass === '新馬') return [];
  const random = randomOf(`${horseId}-history`);
  const young = horse.age === 2;
  const count = Math.min(limit, young ? random.int(1, 3) : random.int(4, 5));
  let level = Math.min(OPEN, Math.max(1, LADDER.indexOf(horse.raceClass) < 0 ? OPEN : LADDER.indexOf(horse.raceClass)));
  const runs: HorsePastRun[] = [];
  let date = Date.parse(`${before}T00:00:00+09:00`);
  for (let k = 0; k < count; k += 1) {
    date -= random.int(3, 9) * 7 * 86_400_000;
    const day = new Date(date + 9 * 3_600_000);
    // 開催は土日なので、日曜日にそろえる
    day.setUTCDate(day.getUTCDate() - day.getUTCDay());
    const iso = day.toISOString().slice(0, 10);
    const course = random.pick(COURSES);
    const surface = random.next() < 0.65 ? '芝' : 'ダ';
    const distance = random.pick([1200, 1400, 1600, 1800, 2000, 2200, 2400]);
    const n = random.int(10, 18);
    const strength = horse.ability + 0.7 * random.normal();
    let finish = Math.max(1, Math.min(n, Math.round(n / 2 - strength * 2.4 + random.normal() * 2)));
    // 未勝利の馬は、まだ勝っていない
    if (finish === 1 && level <= 1) finish = 2;
    // 勝ったレースは、今より 1 段下のクラス。2 歳の最初のレースは新馬戦
    if (finish === 1 && level > 1 && level < OPEN) level -= 1;
    const raceClass = young && k === count - 1 ? '新馬' : LADDER[level];
    const popularity = Math.max(1, Math.min(n, finish + random.int(-3, 3)));
    const odds = round1(Math.max(1.4, Math.exp(0.33 * popularity + random.normal() * 0.25)));
    const pace = surface === '芝' ? 59.2 : 62.6;
    const special = level >= 3 && random.next() < 0.45;
    const spring = iso.slice(5, 7) < '06';
    const prefix = horse.age === 2 || (horse.age === 3 && iso < '2026-01-01') ? '2歳' : horse.age === 3 && spring ? '3歳' : '3歳以上';
    const name =
      level === OPEN
        ? `${random.pick(SPECIAL_NAMES).replace('特別', '')}ステークス`
        : special
          ? random.pick(SPECIAL_NAMES)
          : `${prefix}${raceClass}`;
    const agariRank = Math.max(1, Math.min(n, finish + random.int(-2, 3)));
    const corners = Array.from({ length: distance >= 1800 ? 4 : 2 }, () => Math.max(1, Math.min(n, finish + random.int(-4, 4))));
    runs.push({
      race_id: raceIdOf(iso, course, random.int(1, 5), random.int(1, 8), random.int(5, 12)),
      date: iso,
      course,
      race_name: name,
      race_class: raceClass,
      surface,
      distance,
      track_condition: random.pick(['良', '良', '良', '稍', '重']),
      n_runners: n,
      post_position: random.int(1, n),
      finish_position: finish,
      odds_win: odds,
      popularity,
      jockey_name: random.pick(JOCKEYS),
      weight_carried: random.pick([54, 55, 56, 57, 58]),
      horse_weight: 2 * random.int(214, 262),
      finish_time: Math.round(((distance / 1000) * pace + finish * 0.12 + random.normal() * 0.6) * 10) / 10,
      agari_3f: Math.round((surface === '芝' ? 34.3 : 37.2) * 10 + agariRank * 1.6 + random.normal() * 3) / 10,
      agari_rank: agariRank,
      passing: corners.join('-'),
      margin: null,
    });
  }
  return runs;
}
