import type { KeyboardEvent } from 'react';
import { Check } from 'lucide-react';

import { Popover } from '@/components/ui/popover';
import { cn } from '@/lib/cn';

interface MultiSelectProps {
  /** 項目の名前。 */
  label: string;
  options: string[];
  /** 選択中の番号。空なら「すべて」。 */
  selected: number[];
  onToggle: (index: number) => void;
  onClear: () => void;
}

/** 選んだものが多いときは、ボタンが広がりすぎないように件数で示す。 */
const MAX_NAMES = 2;

/** 上下の矢印と Home・End で項目を移る。 */
function move(e: KeyboardEvent<HTMLElement>) {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')];
  const at = items.indexOf(document.activeElement as HTMLElement);
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  items[Math.min(Math.max(to, 0), items.length - 1)]?.focus();
}

/** 複数を選べるセレクト。見た目は `Select` にそろえ、選んでも閉じない。 */
export function MultiSelect({ label, options, selected, onToggle, onClear }: MultiSelectProps) {
  const names = [...selected].sort((a, b) => a - b).map((i) => options[i]);
  const on = names.length > 0;
  const item = (name: string, checked: boolean, onClick: () => void, first = false) => (
    <button
      key={name}
      type="button"
      role="option"
      aria-selected={checked}
      data-autofocus={first || undefined}
      onClick={onClick}
      className="relative flex w-full items-center whitespace-nowrap rounded-sm py-2 pl-8 pr-4 text-left text-sm outline-none hover:bg-accent focus:bg-accent focus:text-accent-foreground"
    >
      {checked && <Check className="absolute left-2 h-4 w-4" aria-hidden="true" />}
      {name}
    </button>
  );
  return (
    <Popover
      title={`${label}で絞り込む`}
      className="min-w-40 border-border p-1 shadow-none"
      buttonProps={{
        className: cn(
          'h-9 shrink-0 justify-between border-input bg-card text-sm font-normal hover:border-input [&>svg]:h-4 [&>svg]:w-4 [&>svg]:opacity-50',
          on && 'border-foreground hover:border-foreground'
        ),
      }}
      label={
        <span className="flex items-baseline gap-2">
          <span className="text-2xs text-muted-foreground">{label}</span>
          <span className={cn(on && 'font-bold')}>
            {!on ? 'すべて' : names.length > MAX_NAMES ? `${names.length}件` : names.join('・')}
          </span>
        </span>
      }
    >
      {() => (
        <div
          role="listbox"
          aria-label={label}
          aria-multiselectable="true"
          onKeyDown={move}
          className="max-h-96 overflow-y-auto"
        >
          {item('すべて', !on, onClear, true)}
          {options.map((name, i) => item(name, selected.includes(i), () => onToggle(i)))}
        </div>
      )}
    </Popover>
  );
}
