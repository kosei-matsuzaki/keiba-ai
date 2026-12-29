import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';

import { GradeTag } from '@/components/GradeTag';
import { PickTotal } from '@/components/PickTotal';
import { cn } from '@/lib/cn';
import { clockOf, formatMinutes, minutesSince, SOON_MINUTES } from '@/lib/raceTime';
import { raceLabel, splitGrade, trackLabel } from '@/lib/races';
import type { EdgeRace, RaceSummary } from '@/types/api';

/** 次のレースの後に並べる数。 */
const FOLLOWING = 3;
const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white';

const pathOf = (race: RaceSummary) => `/race/${race.race_id}?date=${race.date}`;

/** 次に発走するレースと、その後の数レース。`races` はこれから発走するレースを早い順に渡す。 */
export function NextRace({
  races,
  edges,
  now,
}: {
  races: RaceSummary[];
  edges: Map<string, EdgeRace>;
  now: number;
}) {
  const [next, ...rest] = races.filter((r) => r.post_time);
  if (!next) return null;
  const left = -minutesSince(next.post_time!, now);
  const { grade, label } = splitGrade(next.name ?? '', next.race_class ?? '');
  const following = rest.slice(0, FOLLOWING);
  return (
    <section
      aria-label="次のレース"
      className={cn(
        'grid grid-cols-1 overflow-hidden rounded-sm bg-turf text-white',
        following.length > 0 && 'md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]'
      )}
    >
      <Link to={pathOf(next)} className={cn('group flex min-w-0 flex-col gap-3 p-4 hover:bg-white/5 sm:p-6', FOCUS)}>
        <span className="flex items-center justify-between gap-3 text-sm">
          <h2 className="text-white/80">次のレース</h2>
          <span className={cn('rounded-sm px-2', left <= SOON_MINUTES ? 'bg-white font-bold text-black' : 'bg-white/15')}>
            発走まで{formatMinutes(left)}
          </span>
        </span>
        <span className="flex flex-wrap items-baseline gap-x-4">
          <span className="text-kpi">{clockOf(next.post_time)}</span>
          <span className="text-lg font-bold">{raceLabel(next)}</span>
        </span>
        <span className="flex min-w-0 items-center gap-2 text-base font-bold">
          <GradeTag grade={grade} className="border-white/60 text-white" />
          <span className="truncate">{label}</span>
        </span>
        <span className="flex items-end justify-between gap-3 text-sm">
          <span className="flex flex-wrap gap-x-4 text-white/80">
            <span>{trackLabel(next)}</span>
            {next.n_runners != null && <span>{next.n_runners}頭</span>}
            <span>
              購入候補 <PickTotal edge={edges.get(next.race_id)} race={next} />
            </span>
          </span>
          <ChevronRight
            className="h-5 w-5 shrink-0 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </span>
      </Link>
      {following.length > 0 && (
        <ol className="flex flex-col divide-y divide-white/15 border-t border-white/15 md:border-l md:border-t-0">
          {following.map((race) => {
            const of = splitGrade(race.name ?? '', race.race_class ?? '');
            return (
              <li key={race.race_id} className="flex min-w-0 flex-1">
                <Link
                  to={pathOf(race)}
                  className={cn('flex min-w-0 flex-1 items-center gap-3 px-4 py-2 text-sm hover:bg-white/5', FOCUS)}
                >
                  <span className="font-mono text-base font-bold tabular-nums">{clockOf(race.post_time)}</span>
                  <span className="w-14 shrink-0">{raceLabel(race)}</span>
                  <GradeTag grade={of.grade} className="border-white/40 text-white/80" />
                  <span className="min-w-0 truncate text-white/80">{of.label}</span>
                </Link>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
