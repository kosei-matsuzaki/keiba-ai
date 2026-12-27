import { useQuery } from '@tanstack/react-query';
import { fetchDataCoverage, fetchRacesCalendar, isNotFoundError } from '@/lib/api';
import type { CalendarResponse } from '@/types/api';

/** 公開用の画面は、送っていない月に 404 を返すので、空の月にそろえる。 */
async function racesCalendar(from: string, to: string): Promise<CalendarResponse> {
  try {
    return await fetchRacesCalendar(from, to);
  } catch (err) {
    if (isNotFoundError(err)) return { days: [] };
    throw err;
  }
}

/**
 * 指定期間の日別取込状況。カレンダーの 1 か月表示に使用する。
 *
 * 月単位でキャッシュされるため、月を行き来しても再取得は発生しない。
 */
export function useRacesCalendar(from: string, to: string) {
  return useQuery({
    queryKey: ['races', 'calendar', from, to],
    queryFn: () => racesCalendar(from, to),
    staleTime: 5 * 60 * 1000,
  });
}

/** 取込済みデータ全体の状況 (期間・レース数・結果の有無)。 */
export function useDataCoverage() {
  return useQuery({
    queryKey: ['races', 'coverage'],
    queryFn: fetchDataCoverage,
    staleTime: 5 * 60 * 1000,
  });
}
