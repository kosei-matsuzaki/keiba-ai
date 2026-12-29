import { formatCombo } from '@/lib/betCombos';
import { formatOdds } from '@/lib/formatters';
import type { EdgeBet, EdgeComboBet, EdgeRace, EdgeRunner } from '@/types/api';

export const BET_LABEL = { win: '単勝', place: '複勝' } as const satisfies Record<EdgeBet, string>;
/** 連系。表示する順。 */
export const COMBO_LABEL = {
  quinella: '馬連', exacta: '馬単', wide: 'ワイド', trio: '三連複', trifecta: '三連単',
} as const satisfies Record<EdgeComboBet, string>;
export const COMBO_ORDER = Object.keys(COMBO_LABEL) as EdgeComboBet[];

/** 購入額の項目が無い、以前の形のデータに使う 1 点の金額。 */
const FLAT = 100;

/** 券種ごとに違う項目名を 1 つの形にそろえる。 */
export function viewOf(r: EdgeRunner, bet: EdgeBet) {
  return bet === 'win'
    ? { ai: r.p_win, market: r.market_win, odds: r.win_odds, ev: r.ev_win, pick: r.pick_win, stake: r.stake_win ?? FLAT, paid: r.return_win }
    : { ai: r.p_top3, market: r.market_top3, odds: r.place_payout, ev: r.ev_place, pick: r.pick_place, stake: r.stake_place ?? FLAT, paid: r.return_place };
}

/** 表示する順。 */
export const BET_ORDER = ['win', 'place'] as const satisfies readonly EdgeBet[];

const points = (x: number) => Math.round(x * 1000);

/**
 * 市場の予測から AI の予測までの差の内訳。単位は 0.1 ポイント。
 * 示さない要因は「その他」にまとめ、合計を差に一致させる。
 */
export function factorsOf(r: EdgeRunner, bet: EdgeBet) {
  const { ai, market } = viewOf(r, bet);
  const total = points(ai) - points(market);
  const shown = (r.factors?.[bet] ?? [])
    .map((f) => ({ label: f.label, value: points(f.effect) }))
    .filter((f) => f.value !== 0);
  const rest = total - shown.reduce((sum, f) => sum + f.value, 0);
  return { total, items: rest === 0 ? shown : [...shown, { label: 'その他', value: rest }] };
}

/** 単勝と複勝の要因を 1 つの表にまとめる。示さなかった要因は null。影響の大きい順に並べ、「その他」は最後に置く。 */
export function factorTable(r: EdgeRunner) {
  const of = { win: factorsOf(r, 'win').items, place: factorsOf(r, 'place').items };
  const labels = [...new Set(BET_ORDER.flatMap((bet) => of[bet].map((f) => f.label)))];
  const size = (f: { label: string; win: number | null; place: number | null }) =>
    f.label === 'その他' ? -1 : Math.max(Math.abs(f.win ?? 0), Math.abs(f.place ?? 0));
  const value = (bet: EdgeBet, label: string) => of[bet].find((f) => f.label === label)?.value ?? null;
  return labels
    .map((label) => ({ label, win: value('win', label), place: value('place', label) }))
    .sort((a, b) => size(b) - size(a));
}

/** 複勝のオッズ。発表は「下限〜上限」の幅で行われる。 */
export const placeRange = (r: { place_low: number; place_high: number }) =>
  `${formatOdds(r.place_low)}〜${formatOdds(r.place_high)}`;

/** 判断する時点。これより前の購入候補は暫定で、オッズの変動により入れ替わる。 */
export const DECIDE_MINUTES = 6;

/** 発走 6 分前のオッズで確定した候補でなければ、その理由。 */
export function oddsNote(race: EdgeRace): string | null {
  if (race.odds === 'fixed') return null;
  return race.runners.some((r) => r.return_win != null)
    ? '発走前のオッズの記録がないため、最後に取得したオッズで計算'
    : `暫定（発走 ${DECIDE_MINUTES} 分前に確定）`;
}

/** 前日までのオッズしかなく、購入候補をまだ選んでいないレースか (選ばない処理は ai/edge/service.py)。 */
export const isEve = (race: EdgeRace, date: string) =>
  race.odds === 'live' && race.odds_at != null && race.odds_at.slice(0, 10) < date;

export interface Pick {
  raceId: string;
  runner: EdgeRunner;
  /** このレースの頭数 (枠の色に使う)。 */
  runners: number;
  bet: EdgeBet;
  ai: number;
  market: number;
  odds: number;
  ev: number;
  /** 購入額 (円)。 */
  stake: number;
  /** 100 円あたりの払戻。 */
  paid: number | null;
  /** 判断する時点のオッズで固定した候補か。成績は、固定した候補だけで計算する。 */
  fixed: boolean;
}

/** 購入候補を、単勝、複勝の順に並べる。同じ券種の中は期待値の高い順。 */
export function picksOf(races: EdgeRace[]): Pick[] {
  return races
    .flatMap((race) =>
      race.runners.flatMap((runner) =>
        BET_ORDER.flatMap((bet) => {
          const { pick, ...v } = viewOf(runner, bet);
          return pick
            ? [{ raceId: race.race_id, runner, runners: race.runners.length, bet, fixed: race.odds === 'fixed', ...v }]
            : [];
        })
      )
    )
    .sort((a, b) => BET_ORDER.indexOf(a.bet) - BET_ORDER.indexOf(b.bet) || b.ev - a.ev);
}

const SCALES = [0.08, 0.12, 0.2, 0.28, 0.4, 0.48, 0.6, 0.8, 1];

/** 目盛りの右端。全馬の値が収まり、4 等分しても切りのよい割合を選ぶ。 */
export function scaleMax(values: number[]): number {
  const top = Math.max(0, ...values);
  return SCALES.find((s) => s >= top * 1.03) ?? 1;
}

/** 解説の例に使う馬。1 頭が複数の役割に当てはまるときは、先の役割だけを残す。 */
export function exampleRunners(runners: EdgeRunner[]) {
  if (!runners.length) return [];
  const best = (score: (r: EdgeRunner) => number) =>
    runners.reduce((a, b) => (score(b) > score(a) ? b : a));
  const roles = [
    { role: '期待値が最も高い', runner: best((r) => r.ev_win) },
    { role: 'AI の本命', runner: best((r) => r.p_win) },
    { role: '1番人気', runner: best((r) => -r.win_odds) },
  ];
  return roles.filter((x, i) => roles.findIndex((y) => y.runner === x.runner) === i);
}

/** 購入の記録と突き合わせられる形にした、1 レースの購入候補。 */
export interface Candidate {
  type: (typeof BET_LABEL)[EdgeBet] | (typeof COMBO_LABEL)[EdgeComboBet];
  combo: string;
  ev: number;
  /** 購入額 (円)。 */
  stake: number;
}

/** 連系の購入候補。 */
export const comboPicksOf = (race: EdgeRace) =>
  (race.combos ?? [])
    .map((c) => ({ ...c, type: COMBO_LABEL[c.bet], combo: formatCombo(c.numbers, COMBO_LABEL[c.bet]) }))
    .sort((a, b) => COMBO_ORDER.indexOf(a.bet) - COMBO_ORDER.indexOf(b.bet));
export type ComboPick = ReturnType<typeof comboPicksOf>[number];

/** 発走前に選べた購入候補。単勝、複勝、連系の順。 */
export function candidatesOf(race: EdgeRace | undefined): Candidate[] {
  if (!race) return [];
  return [
    ...picksOf([race]).map((p) => ({
      type: BET_LABEL[p.bet],
      combo: String(p.runner.post_position),
      ev: p.ev,
      stake: p.stake,
    })),
    ...comboPicksOf(race).map(({ type, combo, ev, stake }) => ({ type, combo, ev, stake })),
  ];
}
