import { useQuery } from '@tanstack/react-query';
import { fetchRaceDetail } from '@/lib/api';
import { LIVE } from '@/lib/live';

export function useRaceDetail(raceId: string, live = false) {
  return useQuery({
    queryKey: ['races', raceId],
    queryFn: () => fetchRaceDetail(raceId),
    enabled: Boolean(raceId),
    retry: false,
    ...(live && LIVE),
  });
}
