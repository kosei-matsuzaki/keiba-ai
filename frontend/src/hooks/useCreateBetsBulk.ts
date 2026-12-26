import { createBetsBulk } from '@/lib/api';
import type { BetRecordBulkIn } from '@/types/api';

import { useBetMutation } from './useBetMutation';

interface Args {
  /** レースごとの馬券。 */
  races: BetRecordBulkIn[];
  /** 1 レース分を保存するたびに呼ぶ。途中で失敗しても、保存した分を二重に送らないため。 */
  onSaved: (raceId: string) => void;
}

/** 購入した馬券を、複数のレースの分もまとめて登録する。API は 1 レースずつ受け付ける。 */
export function useCreateBetsBulk() {
  return useBetMutation(
    async ({ races, onSaved }: Args) => {
      let total = 0;
      for (const body of races) {
        total += (await createBetsBulk(body)).total;
        onSaved(body.race_id);
      }
      return total;
    },
    (total) => `${total}点を記録しました`
  );
}
