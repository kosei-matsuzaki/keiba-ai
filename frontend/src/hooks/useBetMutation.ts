import { useMutation, useQueryClient } from '@tanstack/react-query';

import { formatErrorMessage } from '@/lib/api';
import { toast } from '@/lib/toast';

/**
 * 購入記録を変更する mutation の共通処理。
 *
 * 記録・まとめ記録・削除の 3 つは、成功トーストの文言以外が完全に同じだった
 * (retry なし / 終わったら `['bets']` を無効化 / 失敗したらエラーを整形して
 * トーストで表示)。失敗時の扱いや無効化するキーを変えるときは 3 つとも同時に
 * 変わるため、ここで一つにまとめる。
 *
 * `success` に関数を渡せるのは、まとめ記録のみが結果の件数を文言に含めるため。
 */
export function useBetMutation<TArgs, TResult>(
  mutationFn: (args: TArgs) => Promise<TResult>,
  success: string | ((result: TResult) => string)
) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    retry: false,
    onSuccess: (result: TResult) => {
      toast.success(typeof success === 'function' ? success(result) : success);
    },
    // 途中で失敗したまとめ記録は、そこまでの分が保存されているため、失敗しても読み直す
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['bets'] });
    },
    onError: async (err: unknown) => {
      toast.error(await formatErrorMessage(err));
    },
  });
}
