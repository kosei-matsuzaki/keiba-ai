import { useQuery } from '@tanstack/react-query';

import { useIsOwner } from '@/hooks/useHealth';
import { fetchBets } from '@/lib/api';

/** 購入記録の全件。絞り込みと集計は画面で行う。 */
export function useBetList() {
  return useQuery({
    queryKey: ['bets'],
    queryFn: fetchBets,
    enabled: useIsOwner(),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
}
