import { useQuery } from '@tanstack/react-query';

import { fetchEdgeDay, fetchEdgeRace, fetchEdgeReport, fetchEdgeSimulation } from '@/lib/api';
import { decodeSimulation } from '@/lib/simulation';
import { LIVE } from '@/lib/live';

/** 1 レースの Edge の予測。オッズが揃っていないレースは 404 になる。 */
export function useEdgeRace(raceId: string, live = false) {
  return useQuery({
    queryKey: ['edge', 'race', raceId],
    queryFn: () => fetchEdgeRace(raceId),
    enabled: Boolean(raceId),
    retry: false,
    ...(live && LIVE),
  });
}

/** その日の全レースの Edge の予測。計算できないレースは含まれない。 */
export function useEdgeDay(date: string, live = false) {
  return useQuery({
    queryKey: ['edge', 'day', date],
    queryFn: () => fetchEdgeDay(date),
    enabled: Boolean(date),
    retry: false,
    ...(live && LIVE),
  });
}

/** 前進検証の結果。 */
export function useEdgeReport() {
  return useQuery({
    queryKey: ['edge', 'report'],
    queryFn: fetchEdgeReport,
    staleTime: 60 * 60 * 1000,
    retry: false,
  });
}

/** シミュレーション用のデータ。再学習するまで変わらない。 */
export function useEdgeSimulation() {
  return useQuery({
    queryKey: ['edge', 'simulation'],
    queryFn: async () => decodeSimulation(await fetchEdgeSimulation()),
    staleTime: Infinity,
    retry: false,
  });
}
