import { createBetsBulk, deleteBets } from '@/lib/api';
import type { BetRecordBulkIn } from '@/types/api';

import { useBetMutation } from './useBetMutation';

/** 1 レースの購入記録を、編集した内容に置き換える。 */
export function useUpdateBets() {
  return useBetMutation(async ({ replace_ids = [], ...body }: BetRecordBulkIn) => {
    if (body.points.length > 0) await createBetsBulk({ ...body, replace_ids });
    else await deleteBets(replace_ids);
  }, '購入した馬券を更新しました');
}
