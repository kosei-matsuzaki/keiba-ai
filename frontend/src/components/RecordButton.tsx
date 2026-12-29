import { Plus } from 'lucide-react';

import { Button } from '@/components/ui/button';

/** 購入の記録を開くボタン。レースと収支の画面で共用する。 */
export function RecordButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <Button className="px-3 sm:px-4" onClick={onClick} disabled={disabled}>
      <Plus className="hidden h-4 w-4 sm:block" aria-hidden="true" />
      購入を記録
    </Button>
  );
}
