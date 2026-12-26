import type { BetRecordOut, RaceDetail, RaceSummary } from '../types/api';

export const RACE_DAY = '2026-12-26';

/** 中山の n レース目。 */
export const raceOf = (no: number, post: string | null, date = RACE_DAY): RaceSummary => ({
  race_id: `2026060508${String(no).padStart(2, '0')}`,
  date,
  course: '中山',
  surface: '芝',
  distance: 2500,
  race_class: null,
  n_runners: 16,
  name: `${no}番目のレース`,
  post_time: post && `${date}T${post}:00+09:00`,
});

export const detailOf = (race: RaceSummary, horses = 4) =>
  ({
    ...race,
    entries: Array.from({ length: horses }, (_, i) => ({
      post_position: i + 1,
      horse_name: `馬${i + 1}`,
      odds_win: 2.5 + i,
    })),
  }) as unknown as RaceDetail;

let id = 0;
/** 中山11R の複勝 5 番、結果待ち。`paid` を渡すと確定した記録になる。 */
export function betOf({ paid, ...over }: Partial<BetRecordOut> & { paid?: number } = {}): BetRecordOut {
  const stake = over.stake ?? 100;
  return {
    id: ++id,
    created_at: '2026-12-26T07:00:00Z',
    race_id: '202606050811',
    bet_type: '複勝',
    combo: '5',
    stake,
    source: 'manual',
    recommendation_id: null,
    settled_at: paid === undefined ? null : '2026-12-26T07:30:00Z',
    payout: paid ?? null,
    profit: paid === undefined ? null : paid - stake,
    notes: null,
    race: {
      date: RACE_DAY,
      course: '中山',
      name: 'テストステークス(GIII)',
      race_class: 'G3',
      surface: '芝',
      distance: 1600,
      track_condition: '良',
      n_runners: 16,
      post_time: null,
    },
    ...over,
  };
}
