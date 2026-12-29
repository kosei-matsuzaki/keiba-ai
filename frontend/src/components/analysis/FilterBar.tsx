import { RotateCcw } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { MultiSelect } from '@/components/ui/multi-select';
import { toggled, type Filters } from '@/lib/analysis';

interface FilterBarProps<D extends string> {
  dims: { key: D; label: string }[];
  labels: Record<D, string[]>;
  filters: Filters<D>;
  onChange: (filters: Filters<D>) => void;
  /** 条件をすべて初期の状態に戻す。初期の状態では渡さない。 */
  onReset?: () => void;
}

/** 絞り込み。項目ごとのセレクトを横に並べ、それぞれ複数の区分を選べる。 */
export function FilterBar<D extends string>({ dims, labels, filters, onChange, onReset }: FilterBarProps<D>) {
  return (
    <div
      role="group"
      aria-label="絞り込み"
      // 狭い画面では縦に積まず、横に送る
      className="-mx-4 flex items-center gap-2 overflow-x-auto px-4 py-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0"
    >
      {dims.map(({ key, label }) => (
        <MultiSelect
          key={key}
          label={label}
          options={labels[key]}
          selected={filters[key] ?? []}
          onToggle={(code) => onChange(toggled(filters, key, code))}
          onClear={() => onChange({ ...filters, [key]: [] })}
        />
      ))}
      {onReset && (
        <Button variant="ghost" className="shrink-0 px-3" onClick={onReset}>
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          条件をリセット
        </Button>
      )}
    </div>
  );
}
