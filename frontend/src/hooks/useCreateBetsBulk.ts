import { createBetsBulk } from '@/lib/api';
import type { BetRecordBulkIn } from '@/types/api';

import { useBetMutation } from './useBetMutation';

/** 1 レースで購入した馬券をまとめて登録する。 */
export function useCreateBetsBulk() {
  return useBetMutation(
    (body: BetRecordBulkIn) => createBetsBulk(body),
    (res) => `${res.total}点を記録しました`
  );
}
