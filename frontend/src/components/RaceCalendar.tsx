import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

import { useRacesCalendar } from '@/hooks/useRacesCalendar';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import type { CalendarDay } from '@/types/api';

interface RaceCalendarProps {
  /** 選択中の日 (ISO "YYYY-MM-DD")。 */
  value: string | undefined;
  /** 日をクリックしたときに ISO 文字列を返す。 */
  onChange: (date: string) => void;
  className?: string;
}

const DOW = ['日', '月', '火', '水', '木', '金', '土'] as const;

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function iso(y: number, m: number, d: number): string {
  return `${y}-${pad(m)}-${pad(d)}`;
}

function daysInMonth(y: number, m: number): number {
  return new Date(y, m, 0).getDate();
}

/** 「2026-08-23」から {y, m} を取り出す。不正な値なら今日の年月を返す。 */
function parseMonth(value: string | undefined): { y: number; m: number } {
  const now = new Date();
  if (!value) return { y: now.getFullYear(), m: now.getMonth() + 1 };
  const [ys, ms] = value.split('-');
  const y = Number(ys);
  const m = Number(ms);
  if (!Number.isFinite(y) || !Number.isFinite(m)) {
    return { y: now.getFullYear(), m: now.getMonth() + 1 };
  }
  return { y, m };
}

/**
 * 月表示のレースカレンダー。日を選ぶことと、どこまで取り込めているかを見ることに使う。
 *
 * 未取得の日は薄く、重賞のある日は印を付け、結果待ちの日は印を警告色にする。
 */
export function RaceCalendar({ value, onChange, className }: RaceCalendarProps) {
  const [month, setMonth] = useState(() => parseMonth(value));

  const from = iso(month.y, month.m, 1);
  const to = iso(month.y, month.m, daysInMonth(month.y, month.m));
  const { data, isPending } = useRacesCalendar(from, to);

  const byDate = useMemo(() => {
    const map = new Map<string, CalendarDay>();
    for (const d of data?.days ?? []) map.set(d.date, d);
    return map;
  }, [data]);

  const todayIso = useMemo(() => {
    const t = new Date();
    return iso(t.getFullYear(), t.getMonth() + 1, t.getDate());
  }, []);

  const firstDow = new Date(month.y, month.m - 1, 1).getDay();
  const total = daysInMonth(month.y, month.m);
  // 先頭の空白 + 各日。週の区切りは grid が自動で折り返す。
  const cells: (number | null)[] = [
    ...Array.from({ length: firstDow }, () => null),
    ...Array.from({ length: total }, (_, i) => i + 1),
  ];

  function shift(delta: number) {
    setMonth((prev) => {
      const m = prev.m + delta;
      if (m < 1) return { y: prev.y - 1, m: 12 };
      if (m > 12) return { y: prev.y + 1, m: 1 };
      return { y: prev.y, m };
    });
  }

  const monthRaces = (data?.days ?? []).reduce((acc, d) => acc + d.race_count, 0);
  const monthDays = data?.days.length ?? 0;

  return (
    <div className={cn('w-full', className)}>
      {/* 月送り */}
      <div className="mb-2 flex items-center justify-between gap-2">
        <Button variant="ghost" size="sm" onClick={() => shift(-1)} aria-label="前の月">
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <div className="flex items-baseline gap-3">
          <span
            className="font-mono text-base font-bold tabular-nums"
            aria-label="表示中の月"
          >
            {month.y}
            <span className="mx-0.5 text-subtle-foreground">/</span>
            {pad(month.m)}
          </span>
          <span className="font-mono text-xs tabular-nums text-subtle-foreground">
            {monthDays}日 {monthRaces}R
          </span>
        </div>
        <Button variant="ghost" size="sm" onClick={() => shift(1)} aria-label="次の月">
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>

      <div className="grid grid-cols-7">
        {DOW.map((d, i) => (
          <div
            key={d}
            className={cn(
              'pb-1 text-center text-2xs',
              i === 0 ? 'text-destructive' : i === 6 ? 'text-info' : 'text-muted-foreground'
            )}
          >
            {d}
          </div>
        ))}
      </div>

      {isPending ? (
        <Skeleton className="mt-2 h-64 w-full" />
      ) : (
        <div className="grid grid-cols-7 gap-0.5">
          {cells.map((day, i) => {
            if (day === null) return <div key={`pad-${i}`} />;
            const dateIso = iso(month.y, month.m, day);
            const info = byDate.get(dateIso);
            const selected = value === dateIso;
            const isToday = todayIso === dateIso;
            const dow = (firstDow + day - 1) % 7;
            const hasData = info != null;
            const resultsPending = hasData && info.result_count === 0;

            return (
              <button
                key={dateIso}
                type="button"
                onClick={() => onChange(dateIso)}
                aria-label={
                  hasData
                    ? `${month.m}月${day}日 ${info.race_count}レース${
                        resultsPending ? '（結果未取得）' : ''
                      }`
                    : `${month.m}月${day}日 データなし`
                }
                aria-pressed={selected}
                title={
                  hasData
                    ? [
                        `${info.courses.join('・')} / ${info.race_count}R（結果 ${info.result_count}R）`,
                        ...(info.graded.length > 0
                          ? info.graded.map((g) => `${g.name}（${g.course}）`)
                          : [info.highlight_name ?? '']),
                      ]
                        .filter(Boolean)
                        .join('\n')
                    : undefined
                }
                className={cn(
                  'flex h-10 flex-col items-center justify-center rounded-sm transition-colors hover:bg-card-elevated',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                  selected && 'bg-turf text-white hover:bg-turf'
                )}
              >
                <span
                  className={cn(
                    'font-mono text-sm leading-tight tabular-nums',
                    hasData ? 'font-bold' : 'opacity-50',
                    isToday && 'underline underline-offset-2',
                    !selected && dow === 0 && 'text-destructive',
                    !selected && dow === 6 && 'text-info'
                  )}
                >
                  {day}
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    'mt-0.5 h-1 rounded-full',
                    !hasData ? 'w-0' : info.graded.length > 0 ? 'w-3' : 'w-1',
                    resultsPending ? 'bg-warning' : selected ? 'bg-white' : 'bg-primary'
                  )}
                />
              </button>
            );
          })}
        </div>
      )}

    </div>
  );
}
