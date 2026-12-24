import { useQuery } from '@tanstack/react-query';
import { fetchPredictions } from '@/lib/api';

/**
 * AI 予想 (予想スコア + 確率) を取得する。
 *
 * 推論はモデルをロードして実行する重い処理のため、画面を開いた瞬間には自動実行
 * せず、`enabled` でボタンを押すまで待てるようにしている (RaceDetail では
 * 「AI 予想を実行」ボタンを押すまで false)。
 */
export function usePredictions(raceId: string, enabled = true) {
  return useQuery({
    queryKey: ['predictions', raceId],
    queryFn: () => fetchPredictions(raceId),
    enabled: enabled && Boolean(raceId),
    retry: false,
  });
}
