import type { EdgeBet, EdgeRace, EdgeRunner } from '@/types/api';

export const BET_LABEL: Record<EdgeBet, string> = { win: '単勝', place: '複勝' };

/** 券種ごとに違う項目名を 1 つの形にそろえる。 */
export function viewOf(r: EdgeRunner, bet: EdgeBet) {
  return bet === 'win'
    ? { ai: r.p_win, market: r.market_win, odds: r.win_odds, ev: r.ev_win, pick: r.pick_win, paid: r.return_win }
    : { ai: r.p_top3, market: r.market_top3, odds: r.place_payout, ev: r.ev_place, pick: r.pick_place, paid: r.return_place };
}

/** 前進検証を始めた年。これより前のレースには、結果を学習する前の予想が無い。 */
const FIRST_VALIDATED_YEAR = '2018';

/** 結果を学習済みのモデルによる予想か。成績が実際より良く見えるので、画面で断る。 */
export function knowsResult(race: EdgeRace): boolean {
  return race.source === 'model' && race.race_id.slice(0, 4) < FIRST_VALIDATED_YEAR;
}

export const KNOWS_RESULT_NOTE =
  '2017 年以前のレースは、結果を学習済みのモデルで予想しています。成績は実際より良く表示されるため、参考にできません。';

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
}

/** 購入候補を期待値の高い順に並べる。 */
export function picksOf(races: EdgeRace[]): Pick[] {
  return races
    .flatMap((race) =>
      race.runners.flatMap((runner) =>
        (['place', 'win'] as const).flatMap((bet) => {
          const { pick, ...v } = viewOf(runner, bet);
          return pick
            ? [{ raceId: race.race_id, runner, runners: race.runners.length, bet, ...v }]
            : [];
        })
      )
    )
    .sort((a, b) => b.ev - a.ev);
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
