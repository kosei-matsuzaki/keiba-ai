/**
 * デモの購入記録。9 月から今日までの開催日に、購入候補と自分の判断で買った馬券を並べる。
 *
 * 当たりの確率は「倍率の逆数 × 係数」で決め、係数で回収率のおおよその水準を決める。
 * 今日の分は、レースの画面の購入候補と同じ馬券にして、画面どうしの辻褄を合わせる。
 */
import { candidatesOf, picksOf, comboPicksOf, BET_LABEL } from '@/lib/edge';
import type { BetRace, BetRecordOut, BetType } from '@/types/api';

import { coursesOn, meetingDays } from './calendar';
import { SPECIAL_NAMES } from './names';
import { randomOf, type Random } from './random';
import { raceIdOf, todayRaces, type DemoRace } from './races';

/** 券種ごとの、倍率の幅 (対数で一様に引く)。 */
const PRICE: Partial<Record<BetType, [number, number]>> = {
  単勝: [2.5, 20],
  複勝: [1.3, 4],
  ワイド: [3, 25],
  馬連: [6, 50],
  三連複: [12, 120],
};
/** 回収率の水準。購入候補は 1 を上回り、自分の判断は下回るようにする。 */
const SKILL = { recommendation: 1.1, manual: 0.86 };

/** 乱数の種。収支の推移が、回収率の水準から大きく外れない種を選んである。 */
const BET_SALT = 'bets-5';

let id = 0;

function record(
  race: { race_id: string; race: BetRace },
  bet_type: BetType,
  combo: string,
  stake: number,
  source: 'recommendation' | 'manual',
  payout: number | null
): BetRecordOut {
  id += 1;
  const settled = payout !== null;
  const post = race.race.post_time ?? `${race.race.date}T15:00:00+09:00`;
  // 発走の 20 分前に記録し、発走の 15 分後に確定したことにする
  const created = new Date(Date.parse(post) - 20 * 60_000).toISOString();
  return {
    id,
    created_at: created,
    race_id: race.race_id,
    bet_type,
    combo,
    stake,
    source,
    recommendation_id: null,
    settled_at: settled ? new Date(Date.parse(post) + 15 * 60_000).toISOString() : null,
    payout,
    profit: settled ? payout - stake : null,
    notes: null,
    race: race.race,
  };
}

const CLASS_OF = ['未勝利', '未勝利', '1勝クラス', '1勝クラス', '1勝クラス', '2勝クラス', '2勝クラス', '3勝クラス'];

function pastRace(date: string, course: string, no: number, random: Random) {
  const special = no >= 9;
  const raceClass = no === 11 ? random.pick(['OP', 'G3', '3勝クラス']) : special ? random.pick(['2勝クラス', '3勝クラス']) : random.pick(CLASS_OF);
  const name =
    no === 11 && raceClass === 'G3'
      ? '翡翠カップ(GIII)'
      : special
        ? `${random.pick(SPECIAL_NAMES)}(${raceClass.replace('クラス', '')})`
        : raceClass === '未勝利'
          ? '2歳未勝利'
          : `3歳以上${raceClass}`;
  const surface = random.next() < 0.55 ? '芝' : 'ダ';
  const minutes = 10 * 60 + (no - 1) * 32 + (no >= 5 ? 45 : 0);
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return {
    // 回と日の欄に月と日を入れ、開催日をまたいでも ID が重ならないようにする
    race_id: raceIdOf(date, course, Number(date.slice(5, 7)), Number(date.slice(8, 10)), no),
    race: {
      date,
      course,
      name,
      race_class: raceClass,
      surface,
      distance: random.pick(surface === '芝' ? [1200, 1600, 1800, 2000, 2400] : [1200, 1400, 1800, 1900]),
      track_condition: random.pick(['良', '良', '良', '稍', '重']),
      n_runners: random.int(10, 18),
      post_time: `${date}T${hh}:${mm}:00+09:00`,
    } satisfies BetRace,
  };
}

/** 1 点の結果。払戻の合計 (円)。 */
function outcome(type: BetType, stake: number, source: keyof typeof SKILL, random: Random): number {
  const [low, high] = PRICE[type]!;
  const price = Math.exp(random.between(Math.log(low), Math.log(high)));
  const hit = random.next() < (SKILL[source] * random.between(0.85, 1.15)) / price;
  return hit ? Math.round((stake * price) / 10) * 10 : 0;
}

const numbersOf = (random: Random, n: number, k: number) =>
  random.shuffle([...Array(n).keys()].map((i) => i + 1)).slice(0, k).sort((a, b) => a - b).join('-');

function pastBets(): BetRecordOut[] {
  const out: BetRecordOut[] = [];
  for (const date of meetingDays('2026-09-05', '2026-12-26')) {
    const random = randomOf(`${BET_SALT}-${date}`);
    const courses = coursesOn(date);
    const nos = random.shuffle([...Array(12).keys()].map((i) => i + 1)).slice(0, random.int(4, 8)).sort((a, b) => a - b);
    for (const no of nos) {
      const race = pastRace(date, random.pick(courses), no, random);
      const n = race.race.n_runners;
      const horse = String(random.int(1, n));
      const singles: BetType[] = random.next() < 0.45 ? ['単勝', '複勝'] : [random.next() < 0.55 ? '単勝' : '複勝'];
      for (const type of singles) {
        const stake = 100 * random.int(1, 5);
        out.push(record(race, type, type === '複勝' && singles.length === 1 ? String(random.int(1, n)) : horse, stake, 'recommendation', outcome(type, stake, 'recommendation', random)));
      }
      if (random.next() < 0.3) {
        const stake = 100 * random.int(1, 3);
        out.push(record(race, 'ワイド', numbersOf(random, n, 2), stake, 'recommendation', outcome('ワイド', stake, 'recommendation', random)));
      }
      if (random.next() < 0.35) {
        const type = random.pick(['馬連', 'ワイド', '三連複'] as const);
        for (let k = random.int(1, 3); k > 0; k -= 1) {
          const stake = 100 * random.int(1, 3);
          out.push(record(race, type, numbersOf(random, n, type === '三連複' ? 3 : 2), stake, 'manual', outcome(type, stake, 'manual', random)));
        }
      }
    }
  }
  return out;
}

const raceOf = ({ summary, detail }: DemoRace) => ({
  race_id: summary.race_id,
  race: {
    date: summary.date,
    course: summary.course,
    name: summary.name,
    race_class: summary.race_class,
    surface: summary.surface,
    distance: summary.distance,
    track_condition: detail.track_condition,
    n_runners: summary.n_runners,
    post_time: summary.post_time ?? null,
  },
});

/** 今日の記録。確定したレースの購入候補と、次の数レースの購入候補 (結果待ち)。 */
function todayBets(): BetRecordOut[] {
  const out: BetRecordOut[] = [];
  const races = todayRaces().sort((a, b) => (a.summary.post_time ?? '').localeCompare(b.summary.post_time ?? ''));
  const done = races.filter((r) => r.edge.runners.some((x) => x.finish_position != null) && candidatesOf(r.edge).length > 0);
  for (const r of done.slice(-6)) {
    for (const p of picksOf([r.edge])) {
      out.push(record(raceOf(r), BET_LABEL[p.bet], String(p.runner.post_position), p.stake, 'recommendation', ((p.paid ?? 0) * p.stake) / 100));
    }
    for (const c of comboPicksOf(r.edge)) {
      out.push(record(raceOf(r), c.type, c.combo, c.stake, 'recommendation', ((c.paid ?? 0) * c.stake) / 100));
    }
  }
  // 次に発走する 2 レースのうち、購入候補のあるレース。重賞 (レースの画面の例) は記録しない
  const ahead = races.filter((r) => !r.edge.runners.some((x) => x.finish_position != null) && r.edge.odds === 'live');
  for (const r of ahead.slice(0, 3).filter((x) => x.summary.race_class !== 'G3' && candidatesOf(x.edge).length > 0).slice(0, 2)) {
    for (const c of candidatesOf(r.edge)) out.push(record(raceOf(r), c.type, c.combo, c.stake, 'recommendation', null));
  }
  return out;
}

let cached: BetRecordOut[] | null = null;

/** 新しい順。 */
export function demoBets(): BetRecordOut[] {
  if (!cached) {
    id = 0;
    cached = [...pastBets(), ...todayBets()].reverse();
  }
  return cached;
}
