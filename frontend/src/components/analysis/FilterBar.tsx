import { RotateCcw, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Popover } from '@/components/ui/popover';
import { toggled, type Filters } from '@/lib/analysis';
import { cn } from '@/lib/cn';

interface FilterBarProps<D extends string> {
  dims: { key: D; label: string }[];
  labels: Record<D, string[]>;
  filters: Filters<D>;
  onChange: (filters: Filters<D>) => void;
  /** 条件をすべて初期の状態に戻す。初期の状態では渡さない。 */
  onReset?: () => void;
}

/** 選んだ区分が多いときは、ボタンが広がりすぎないように件数で示す。 */
const MAX_NAMES = 2;

/** 絞り込み。項目ごとのボタンを横に並べ、押すと区分を選べる。 */
export function FilterBar<D extends string>({ dims, labels, filters, onChange, onReset }: FilterBarProps<D>) {
  return (
    <div
      role="group"
      aria-label="絞り込み"
      // 狭い画面では縦に積まず、横に送る
      className="-mx-4 flex items-center gap-2 overflow-x-auto px-4 py-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0"
    >
      {dims.map(({ key, label }) => {
        const codes = [...(filters[key] ?? [])].sort((a, b) => a - b);
        const on = codes.length > 0;
        const names = codes.map((c) => labels[key][c]);
        return (
          <span key={key} className="flex shrink-0">
            <Popover
              title={`${label}で絞り込む`}
              className="w-80"
              buttonProps={{ className: cn(on && 'rounded-r-none border-foreground font-bold') }}
              label={on ? (names.length > MAX_NAMES ? `${label} ${names.length}件` : names.join('・')) : label}
            >
              {() => (
                <div role="group" aria-label={label} className="flex flex-col gap-2">
                  <span className="text-2xs text-muted-foreground">{label}（複数選択できます）</span>
                  <div className="flex flex-wrap gap-1">
                    {labels[key].map((name, code) => (
                      <Chip key={name} on={codes.includes(code)} onClick={() => onChange(toggled(filters, key, code))}>
                        {name}
                      </Chip>
                    ))}
                  </div>
                </div>
              )}
            </Popover>
            {on && (
              <Button
                variant="outline"
                size="sm"
                className="rounded-l-none border-l-0 border-foreground px-2"
                aria-label={`${label}の絞り込みを解除`}
                onClick={() => onChange({ ...filters, [key]: [] })}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            )}
          </span>
        );
      })}
      {onReset && (
        <Button variant="ghost" size="sm" className="shrink-0" onClick={onReset}>
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          条件をリセット
        </Button>
      )}
    </div>
  );
}
