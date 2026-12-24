import { useQuery } from '@tanstack/react-query';

import { fetchHealth } from '@/lib/api';
import { isRemote } from '@/lib/remote';

/** 公開用の画面だけが返す、ログイン中の役割と、PC から更新された時刻。 */
export function useHealth() {
  return useQuery({
    queryKey: ['health'],
    queryFn: fetchHealth,
    enabled: isRemote,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

/** 購入の記録と収支を扱えるか。公開用では、管理者のパスワードで入ったときだけ扱える。 */
export function useIsOwner(): boolean {
  const { data } = useHealth();
  return !isRemote || data?.role === 'admin';
}
