import { useState } from 'react';

import { SectionHeading } from '@/components/SectionHeading';
import { Segmented } from '@/components/ui/chip';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { FEW_HITS, toneOf, type Stat } from '@/lib/analysis';
import { cn } from '@/lib/cn';
import { formatCount, formatPercent, formatSignedYen } from '@/lib/formatters';

const MOVE = 'duration-slow ease-in-out';
/** 行の高さの何倍か。高さは指で押す端末で変わるため、CSS 変数で持つ。 */
const rows = (n: number) => `calc(${n} * var(--row))`;

type Metric = 'roi' | 'profit' | 'hitRate' | 'bets';
const METRICS: { value: Metric; label: string }[] = [
  { value: 'roi', label: '回収率' },
  { value: 'profit', label: '収支' },
  { value: 'hitRate', label: '的中率' },
  { value: 'bets', label: '点数' },
];

const show = (s: Stat, metric: Metric) =>
  metric === 'roi'
    ? formatPercent(s.roi)
    : metric === 'profit'
      ? formatSignedYen(s.profit)
      : metric === 'hitRate'
        ? formatPercent(s.hitRate)
        : formatCount(s.bets);

interface BreakdownProps<D extends string> {
  dims: { key: D; label: string }[];
  labels: string[];
  groups: Stat[];
  by: D;
  onBy: (dim: D) => void;
  selected: number[];
  onSelect: (code: number) => void;
}

/** 区分ごとの成績。行を押すと、その区分に絞り込む。 */
export function Breakdown<D extends string>({
  dims,
  labels,
  groups,
  by,
  onBy,
  selected,
  onSelect,
}: BreakdownProps<D>) {
  const [metric, setMetric] = useState<Metric>('roi');
  const [ranked, setRanked] = useState(false);
  const name = dims.find((d) => d.key === by)?.label ?? '';
  const value = (s: Stat) => s[metric] ?? 0;
  const codes = groups.map((_, i) => i).filter((i) => groups[i].bets > 0 || selected.includes(i));
  const order = ranked ? [...codes].sort((a, b) => value(groups[b]) - value(groups[a])) : codes;
  const solid = codes.filter((i) => groups[i].hits >= FEW_HITS);
  // 回収率と的中率は、点数の少ない区分の極端な値で目盛りが広がらないようにする。収支と点数は全区分を収める
  const scaled = solid.length && (metric === 'roi' || metric === 'hitRate') ? solid : codes;
  const values = scaled.map((i) => value(groups[i]));
  const [lo, hi, base] =
    metric === 'roi'
      ? [Math.max(0, Math.min(0.8, ...values) - 0.2), Math.min(3, Math.max(1.2, ...values) + 0.2), 1]
      : metric === 'profit'
        ? [Math.min(0, ...values), Math.max(1, ...values), 0]
        : [0, Math.max(0.01, ...values), 0];
  const at = (v: number) => Math.min(100, Math.max(0, ((v - lo) / (hi - lo)) * 100));
  const directed = metric === 'roi' || metric === 'profit';

  return (
    <section className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={by} onValueChange={(v) => onBy(v as D)}>
          <SelectTrigger aria-label="集計の単位" className="w-32 font-medium">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {dims.map((d) => (
              <SelectItem key={d.key} value={d.key}>
                {d.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <SectionHeading
          level={3}
          aside={
            <label className="flex touch:min-h-11 cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={ranked}
                onChange={(e) => setRanked(e.target.checked)}
                className="focus-ring h-4 w-4 accent-foreground"
              />
              値の高い順
            </label>
          }
        >
          <span>
            <span className="sr-only">{name}</span>ごとの成績
          </span>
        </SectionHeading>
      </div>
      <Segmented label="指標" options={METRICS} value={metric} onChange={setMetric} className="mt-3" />

      <ul
        aria-label={`${name}ごとの成績`}
        className={cn('relative mt-3 transition-[height] [--row:theme(spacing.9)] touch:[--row:theme(spacing.11)]', MOVE)}
        style={{ height: rows(codes.length) }}
      >
        {codes.map((code) => {
          const s = groups[code];
          const v = value(s);
          const on = selected.includes(code);
          const weak = s.hits < FEW_HITS;
          return (
            <li
              key={`${by}${code}`}
              className={cn('absolute inset-x-0 top-0 transition-transform', MOVE)}
              style={{ height: rows(1), transform: `translateY(${rows(order.indexOf(code))})` }}
            >
              <button
                type="button"
                aria-pressed={on}
                aria-label={`${labels[code]} ${METRICS.find((m) => m.value === metric)?.label} ${show(s, metric)}、${formatCount(s.bets)}点${weak ? '、参考値' : ''}`}
                onClick={() => onSelect(code)}
                className={cn(
                  'focus-ring-inset grid h-full w-full grid-cols-[6.5rem_minmax(0,1fr)_5rem] items-center gap-x-3 rounded-sm px-1 text-left text-xs transition-colors hover:bg-card-elevated sm:grid-cols-[7rem_minmax(0,1fr)_5.5rem_5.5rem_4rem]',
                  selected.length > 0 && !on && 'opacity-50'
                )}
              >
                <span className={cn('truncate', on && 'font-bold')}>{labels[code]}</span>
                <span className={cn('relative h-full', weak && 'opacity-50')} aria-hidden="true">
                  <span
                    className={cn('absolute inset-y-0 w-px bg-border-strong transition-[left]', MOVE)}
                    style={{ left: `${at(base)}%` }}
                  />
                  <span
                    className={cn(
                      'absolute top-1/2 h-4 -translate-y-1/2 transition-[left,width,background-color]',
                      MOVE,
                      v >= base ? 'rounded-r-sm' : 'rounded-l-sm',
                      directed ? (v >= base ? 'bg-success' : 'bg-destructive') : 'bg-muted-foreground'
                    )}
                    style={{
                      left: `${Math.min(at(v), at(base))}%`,
                      width: s.bets ? `${Math.abs(at(v) - at(base))}%` : 0,
                    }}
                  />
                  {metric === 'roi' && s.ci && (
                    <span
                      className={cn('absolute top-1/2 h-px bg-foreground transition-[left,width]', MOVE)}
                      style={{ left: `${at(s.ci[0])}%`, width: `${at(s.ci[1]) - at(s.ci[0])}%` }}
                    />
                  )}
                </span>
                <span
                  className={cn('cell-num font-bold', weak && metric !== 'profit' ? 'text-muted-foreground' : directed && toneOf(v >= base))}
                >
                  {show(s, metric)}
                </span>
                <span className="cell-num hidden text-2xs text-muted-foreground sm:block">
                  {s.ci ? `${formatPercent(s.ci[0], 0)}〜${formatPercent(s.ci[1], 0)}` : '—'}
                </span>
                <span className="cell-num hidden text-2xs text-muted-foreground sm:block">
                  {formatCount(s.bets)}点
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
