import { useQuery } from '@tanstack/react-query';
import { fetchRacesByDate, isNotFoundError } from '@/lib/api';
import { LIVE } from '@/lib/live';
import type { UpcomingRacesResponse } from '@/types/api';

/** その日のレース。公開用の画面は開催の無い日に 404 を返すので、空の一覧にそろえる。 */
export async function racesByDate(date: string): Promise<UpcomingRacesResponse> {
  try {
    return await fetchRacesByDate(date);
  } catch (err) {
    if (isNotFoundError(err)) return { races: [] };
    throw err;
  }
}

export function useRacesByDate(date: string, live = false) {
  return useQuery<UpcomingRacesResponse>({
    queryKey: ['races', 'by_date', date],
    queryFn: () => racesByDate(date),
    staleTime: 5 * 60_000,
    // Skip the query when date is empty (initial render before default is resolved)
    enabled: date.length > 0,
    ...(live && LIVE),
  });
}
