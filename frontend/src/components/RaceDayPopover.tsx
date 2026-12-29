import type { ReactNode } from 'react';

import { RaceCalendar } from '@/components/RaceCalendar';
import { Popover } from '@/components/ui/popover';

interface RaceDayPopoverProps {
  label: ReactNode;
  /** 選択中の開催日 (YYYY-MM-DD)。 */
  value: string;
  onChange: (date: string) => void;
}

/** 開催日をカレンダーから選ぶボタン。レース一覧の見出しと、購入の記録で共用する。 */
export function RaceDayPopover({ label, value, onChange }: RaceDayPopoverProps) {
  return (
    <Popover label={label} title="開催日を選ぶ" align="end" buttonProps={{ size: 'default' }} className="w-80 touch:w-96">
      {(close) => (
        <RaceCalendar
          value={value}
          onChange={(date) => {
            onChange(date);
            close();
          }}
        />
      )}
    </Popover>
  );
}
