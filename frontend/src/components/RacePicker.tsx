import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { GradeTag } from '@/components/GradeTag';
import { Segmented } from '@/components/ui/chip';
import { useBetList } from '@/hooks/useBetList';
import { useEdgeDay } from '@/hooks/useEdge';
import { useRacesByDate } from '@/hooks/useRacesByDate';
import { cn } from '@/lib/cn';
import { candidatesOf } from '@/lib/edge';
import { gradeLabel, groupByCourse, isGraded, raceLabel, raceNumber, splitGrade } from '@/lib/races';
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
 * 印の意味を覚えなくても読めるように、格と状態は升目の中に言葉で書く。
 * 狭い画面では、競馬場を 1 つずつ切り替えて表示する。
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
  // 切り替えた競馬場は、別のレースを開いたら忘れる
  const [peek, setPeek] = useState<{ from: string | undefined; course: string } | null>(null);
  if (sections.length === 0) return null;
  const courseOf = (id: string | undefined) => sections.find((s) => s.races.some((r) => r.race_id === id))?.course;
  const course = (peek?.from === current ? peek?.course : null) ?? courseOf(current) ?? sections[0].course;

  const cell = (race: RaceSummary) => {
    const on = race.race_id === current;
    const pick = picks.has(race.race_id);
    const { grade } = splitGrade(race.name ?? '', race.race_class ?? '');
    const status = recorded.has(race.race_id) ? '購入済' : pick ? '候補' : null;
    const label = [raceLabel(race), isGraded(grade) && gradeLabel(grade), status].filter(Boolean).join('、');
    const className = cn(
      'flex h-10 flex-col items-center justify-center gap-1 rounded-sm font-mono tabular-nums leading-none transition-colors',
      'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary',
      on
        ? 'bg-foreground text-background'
        : pick
          ? 'bg-primary/15 hover:bg-primary/20'
          : 'bg-card hover:bg-card-elevated'
    );
    const body: ReactNode = (
      <>
        <span className="flex items-baseline gap-1">
          <span className={cn('text-sm leading-none', (on || pick) && 'font-bold')}>{raceNumber(race.race_id)}</span>
          {isGraded(grade) && <GradeTag grade={grade} className="min-w-0 leading-none" />}
        </span>
        {status && (
          <span className={cn('text-2xs leading-none', !on && (pick ? 'font-bold text-primary' : 'text-muted-foreground'))}>
            {status}
          </span>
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
    <nav aria-label="この日のレース" className="flex flex-col gap-2">
      {sections.length > 1 && (
        <Segmented
          label="競馬場"
          className="self-start sm:hidden"
          options={sections.map((s) => ({ value: s.course, label: s.course }))}
          value={course}
          onChange={(value) => setPeek({ from: current, course: value })}
        />
      )}
      <div className={cn('grid gap-1', className)}>
        {sections.map(({ course: name, races }) => (
          <div
            key={name}
            role="group"
            aria-label={name}
            className={cn(
              'grid items-center gap-2 sm:grid-cols-[2rem_minmax(0,1fr)]',
              name !== course && 'hidden sm:grid'
            )}
          >
            <span
              className={cn(
                'hidden text-xs sm:block',
                name === courseOf(current) ? 'font-bold' : 'text-muted-foreground'
              )}
            >
              {name}
            </span>
            <div className="grid grid-cols-6 gap-0.5 sm:grid-cols-12">{races.map(cell)}</div>
          </div>
        ))}
      </div>
    </nav>
  );
}
