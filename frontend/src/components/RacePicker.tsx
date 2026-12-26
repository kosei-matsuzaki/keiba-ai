import { useMemo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { useBetList } from '@/hooks/useBetList';
import { useEdgeDay } from '@/hooks/useEdge';
import { useRacesByDate } from '@/hooks/useRacesByDate';
import { cn } from '@/lib/cn';
import { candidatesOf } from '@/lib/edge';
import { groupByCourse, isGraded, raceLabel, raceNumber, splitGrade } from '@/lib/races';
import type { RaceSummary } from '@/types/api';

interface RacePickerProps {
  /** この開催日の全レースを並べる。 */
  date: string;
  /** 開いているレース。 */
  current: string | undefined;
  /** 選んだときの処理。渡さなければ、レースの画面へのリンクになる。 */
  onSelect?: (race: RaceSummary) => void;
  className?: string;
}

/**
 * その日の全レースから 1 つを選ぶ升目。レースの画面と、購入の記録で共用する。
 *
 * 競馬場ごとに 1 行とし、番号の位置をそろえる。どの競馬場の何レースへも 1 回で移れる。
 */
export function RacePicker({ date, current, onSelect, className }: RacePickerProps) {
  const { data } = useRacesByDate(date);
  const { data: edge } = useEdgeDay(date);
  const { data: bets } = useBetList();
  const sections = useMemo(() => groupByCourse(data?.races ?? []), [data]);
  const picks = useMemo(
    () => new Set((edge?.races ?? []).filter((r) => candidatesOf(r).length > 0).map((r) => r.race_id)),
    [edge]
  );
  const recorded = useMemo(() => new Set((bets?.items ?? []).map((b) => b.race_id)), [bets]);
  if (sections.length === 0) return null;

  const marksOf = (race: RaceSummary) => ({
    pick: picks.has(race.race_id),
    graded: isGraded(splitGrade(race.name ?? '', race.race_class ?? '').grade),
    done: recorded.has(race.race_id),
  });
  const shown = (data?.races ?? []).map(marksOf);
  const legend = [
    shown.some((m) => m.pick) && '緑は購入候補',
    shown.some((m) => m.graded) && '下線は重賞',
    shown.some((m) => m.done) && '点は記録済み',
  ].filter(Boolean);

  const cell = (race: RaceSummary) => {
    const on = race.race_id === current;
    const { pick, graded, done } = marksOf(race);
    const label = [raceLabel(race), graded && '重賞', pick && '購入候補あり', done && '記録済み'].filter(Boolean).join('、');
    const className = cn(
      'relative flex h-9 items-center justify-center rounded-sm font-mono text-sm tabular-nums transition-colors',
      'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary',
      on
        ? 'bg-foreground font-bold text-background'
        : pick
          ? 'bg-primary/15 font-bold text-primary hover:bg-primary/20'
          : 'bg-card hover:bg-card-elevated'
    );
    const body: ReactNode = (
      <>
        <span className={cn('leading-none', graded && 'underline underline-offset-2')}>{raceNumber(race.race_id)}</span>
        {done && (
          <span
            aria-hidden="true"
            className={cn('absolute bottom-1 h-1 w-1 rounded-full', on ? 'bg-background' : 'bg-foreground')}
          />
        )}
      </>
    );
    const common = { className, title: race.name ?? undefined, 'aria-label': label };
    return onSelect ? (
      <button key={race.race_id} type="button" aria-pressed={on} onClick={() => onSelect(race)} {...common}>
        {body}
      </button>
    ) : (
      <Link key={race.race_id} to={`/race/${race.race_id}?date=${date}`} aria-current={on ? 'page' : undefined} {...common}>
        {body}
      </Link>
    );
  };

  return (
    <nav aria-label="この日のレース" className="flex flex-col gap-1">
      <div className={cn('grid gap-1', className)}>
        {sections.map(({ course, races }) => (
          <div
            key={course}
            role="group"
            aria-label={course}
            className="grid grid-cols-[2rem_minmax(0,1fr)] items-center gap-2"
          >
            <span
              className={cn(
                'text-xs',
                races.some((r) => r.race_id === current) ? 'font-bold' : 'text-muted-foreground'
              )}
            >
              {course}
            </span>
            <div className="grid grid-cols-12 gap-0.5">{races.map(cell)}</div>
          </div>
        ))}
      </div>
      {legend.length > 0 && <p className="text-2xs text-muted-foreground">{legend.join('、')}のレースです。</p>}
    </nav>
  );
}
