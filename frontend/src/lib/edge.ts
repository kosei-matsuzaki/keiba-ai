import { formatCombo } from '@/lib/betCombos';
import { formatOdds } from '@/lib/formatters';
import { clockOf } from '@/lib/raceTime';
import type { EdgeBet, EdgeRace, EdgeRunner } from '@/types/api';

export const BET_LABEL: Record<EdgeBet, string> = { win: '単勝', place: '複勝' };

/** 券種ごとに違う項目名を 1 つの形にそろえる。 */
export function viewOf(r: EdgeRunner, bet: EdgeBet) {
  return bet === 'win'
    ? { ai: r.p_win, market: r.market_win, odds: r.win_odds, ev: r.ev_win, pick: r.pick_win, paid: r.return_win }
    : { ai: r.p_top3, market: r.market_top3, odds: r.place_payout, ev: r.ev_place, pick: r.pick_place, paid: r.return_place };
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

/** 複勝のオッズ。発表は「下限〜上限」の幅で行われる。 */
export const placeRange = (r: { place_low: number; place_high: number }) =>
  `${formatOdds(r.place_low)}〜${formatOdds(r.place_high)}`;

/** 直近の `span` 年に区切った回収率。`years` は 1 年ごとの成績。 */
export function recentRoi(years: { year: number; bets: number; roi: number }[], span: number) {
  const recent = years.slice(-span);
  const bets = recent.reduce((sum, y) => sum + y.bets, 0);
  return { from: recent[0]?.year, roi: bets ? recent.reduce((sum, y) => sum + y.roi * y.bets, 0) / bets : null };
}

/** 前進検証を始めた年。これより前のレースには、結果を学習する前の予想が無い。 */
const FIRST_VALIDATED_YEAR = '2018';

/** 結果を学習済みのモデルによる予想か。成績が実際より良く見えるので、画面で断る。 */
export function knowsResult(race: EdgeRace): boolean {
  return race.source === 'model' && race.race_id.slice(0, 4) < FIRST_VALIDATED_YEAR;
}

export const KNOWS_RESULT_NOTE =
  '2017 年以前のレースは、結果を学習済みのモデルで予想しています。成績は実際より良く表示されるため、参考にできません。';

/** 判断する時点。これより前の購入候補は暫定で、オッズの変動により入れ替わる。 */
export const DECIDE_MINUTES = 6;

/** 計算に使用したオッズの説明。 */
export function oddsNote(race: EdgeRace): string {
  const at = clockOf(race.odds_at ?? null);
  if (race.odds === 'fixed') {
    const when = `発走の約 ${race.minutes_before ?? DECIDE_MINUTES} 分前`;
    return race.source === 'walkforward'
      ? `${when}に発表された単勝・複勝のオッズで計算しています。購入候補も、このオッズで選んだものです。`
      : `${when}${at ? `（${at}）` : ''}に発表されたオッズで計算しています。発走 ${DECIDE_MINUTES} 分前以降のオッズの変動は、購入候補に反映しません。`;
  }
  if (race.odds === 'confirmed') {
    return '発走前のオッズの記録が無いため、確定オッズで計算しています。発走前に選べた購入候補とは異なります。';
  }
  return race.runners.some((r) => r.return_win != null)
    ? '発走前のオッズの記録が無いため、最後に取得したオッズで計算しています。発走前に選べた購入候補とは異なります。'
    : `${at ? `${at} 時点` : '発走前'}のオッズで計算した暫定の結果です。購入候補は、発走 ${DECIDE_MINUTES} 分前のオッズで確定します。`;
}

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

/**
 * 解説の例に使う馬。1 頭が複数の役割に当てはまるときは、先の役割だけを残す。
 * `share` は単勝オッズを割合に直しただけの値 (市場の予測に換算する前)。
 */
export function exampleRunners(runners: EdgeRunner[]) {
  if (!runners.length) return [];
  const best = (score: (r: EdgeRunner) => number) =>
    runners.reduce((a, b) => (score(b) > score(a) ? b : a));
  const total = runners.reduce((sum, r) => sum + 1 / r.win_odds, 0);
  const roles = [
    { role: '期待値が最も高い', runner: best((r) => r.ev_win) },
    { role: 'AI の本命', runner: best((r) => r.p_win) },
    { role: '1番人気', runner: best((r) => -r.win_odds) },
  ];
  return roles
    .filter((x, i) => roles.findIndex((y) => y.runner === x.runner) === i)
    .map((x) => ({ ...x, share: 1 / x.runner.win_odds / total }));
}

/** 購入の記録と突き合わせられる形にした、1 レースの購入候補。 */
export interface Candidate {
  type: '単勝' | '複勝' | '三連複';
  combo: string;
  ev: number;
}

/** 発走前に選べた購入候補。単勝、複勝、三連複の順。 */
export function candidatesOf(race: EdgeRace | undefined): Candidate[] {
  if (!race || race.odds === 'confirmed') return [];
  return [
    ...picksOf([race]).map((p) => ({
      type: BET_LABEL[p.bet] as '単勝' | '複勝',
      combo: String(p.runner.post_position),
      ev: p.ev,
    })),
    ...(race.trio ?? []).map((t) => ({ type: '三連複' as const, combo: formatCombo(t.numbers, '三連複'), ev: t.ev })),
  ];
}
