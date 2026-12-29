import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';

import { Segmented } from '@/components/ui/chip';
import { useRacesByDate } from '@/hooks/useRacesByDate';
import { cn } from '@/lib/cn';
import { groupByCourse, raceLabel, raceNumber } from '@/lib/races';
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
 * その日の全レースから 1 つを選ぶボタン。レースの画面と、購入の記録で共用する。
 *
 * レースを移る操作だけに使うため、購入候補や格は示さない。
 * 狭い画面では、競馬場を 1 つずつ切り替えて表示する。
 */
export function RacePicker({ date, current, onSelect, className }: RacePickerProps) {
  const { data } = useRacesByDate(date);
  const sections = useMemo(() => groupByCourse(data?.races ?? []), [data]);
  // 切り替えた競馬場は、別のレースを開いたら忘れる
  const [peek, setPeek] = useState<{ from: string | undefined; course: string } | null>(null);
  if (sections.length === 0) return null;
  const courseOf = (id: string | undefined) => sections.find((s) => s.races.some((r) => r.race_id === id))?.course;
  const course = (peek?.from === current ? peek?.course : null) ?? courseOf(current) ?? sections[0].course;

  const cell = (race: RaceSummary) => {
    const on = race.race_id === current;
    const body = (
      <>
        {raceNumber(race.race_id)}
        <span className={cn('text-2xs font-normal', !on && 'text-muted-foreground')}>R</span>
      </>
    );
    const common = {
      className: cn(
        'flex h-10 items-baseline justify-center gap-0.5 rounded-sm border font-mono text-sm font-bold leading-10 tabular-nums transition-colors sm:h-9 sm:leading-9',
        'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary',
        on
          ? 'border-foreground bg-foreground text-background'
          : 'border-border-strong hover:border-foreground hover:bg-card-elevated'
      ),
      title: race.name ?? undefined,
      'aria-label': raceLabel(race),
    };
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
      <div className={cn('grid gap-2', className)}>
        {sections.map(({ course: name, races }) => (
          <div
            key={name}
            role="group"
            aria-label={name}
            className={cn(
              'grid items-center gap-3 sm:grid-cols-[2rem_minmax(0,1fr)]',
              name !== course && 'hidden sm:grid'
            )}
          >
            <span
              className={cn(
                'hidden text-sm sm:block',
                name === courseOf(current) ? 'font-bold' : 'text-muted-foreground'
              )}
            >
              {name}
            </span>
            <div className="grid grid-cols-6 gap-1 sm:grid-cols-12">{races.map(cell)}</div>
          </div>
        ))}
      </div>
    </nav>
  );
}
