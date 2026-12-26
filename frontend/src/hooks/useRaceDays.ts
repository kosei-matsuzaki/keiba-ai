import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';

import { useNow } from '@/hooks/useNow';
import { useDataCoverage } from '@/hooks/useRacesCalendar';
import { fetchUpcomingRaces } from '@/lib/api';
import { jstDate } from '@/lib/raceTime';

/** 今日から 7 日先までの開催日と、初めに開く日 (次の開催日、無ければ最後に取り込んだ開催日)。 */
export function useRaceDays() {
  const today = jstDate(useNow());
  const upcoming = useQuery({
    queryKey: ['races', 'upcoming'],
    queryFn: () => fetchUpcomingRaces(7),
    refetchOnWindowFocus: true,
  });
  const coverage = useDataCoverage();
  // 公開用の応答は PC が送った時点のものなので、過ぎた日をここで除く
  const days = useMemo(
    () => [...new Set((upcoming.data?.races ?? []).map((r) => r.date))].filter((d) => d >= today).sort(),
    [upcoming.data, today]
  );
  const initial = days[0] ?? (upcoming.isPending ? null : (coverage.data?.last_date ?? null));
  return {
    today,
    days,
    initial,
    isPending: initial === null && (upcoming.isPending || coverage.isPending),
    isError: upcoming.isError && coverage.isError,
  };
}
