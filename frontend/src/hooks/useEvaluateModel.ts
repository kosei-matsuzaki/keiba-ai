import { useMutation } from '@tanstack/react-query';
import { evaluateModel } from '@/lib/api';

/**
 * モデルを実運用の賭けルールで再計測する (backtest --persist 相当)。
 *
 * 5,000 レース規模では 10 分前後かかるため、返すのは job_id のみ。進捗は
 * JobProgressCard が polling する。
 */
export function useEvaluateModel() {
  return useMutation({
    mutationFn: (id: number) => evaluateModel(id),
  });
}
