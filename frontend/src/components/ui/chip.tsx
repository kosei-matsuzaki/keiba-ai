import * as React from 'react';

import { cn } from '@/lib/cn';

const FOCUS = 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary';

interface ChipProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  on?: boolean;
}

/** 区分を選ぶボタン。押すたびに、選んだ状態と外した状態が切り替わる。 */
export function Chip({ on = false, className, ...props }: ChipProps) {
  return (
    <button
      type="button"
      aria-pressed={on}
      className={cn(
        'min-h-8 rounded-sm border px-2 text-xs transition-colors disabled:cursor-default disabled:opacity-50',
        FOCUS,
        on
          ? 'border-foreground bg-foreground font-bold text-background'
          : 'border-border text-muted-foreground enabled:hover:border-border-strong enabled:hover:text-foreground',
        className
      )}
      {...props}
    />
  );
}

/** 横に並べた選択肢から 1 つを選ぶ。 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  /** 何を選ぶかの読み上げ名。 */
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn('inline-flex max-w-full overflow-x-auto rounded-sm bg-card-elevated p-0.5', className)}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'min-h-8 shrink-0 whitespace-nowrap rounded-sm px-3 text-sm transition-colors',
            FOCUS,
            'focus-visible:ring-inset',
            value === o.value ? 'bg-card font-bold' : 'text-muted-foreground hover:text-foreground'
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
