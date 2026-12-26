import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import { DataCoverageBand } from '@/components/DataCoverageBand';
import { EmptyState } from '@/components/EmptyState';
import { PageHeader } from '@/components/PageHeader';
import { RaceCalendar } from '@/components/RaceCalendar';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useRaceDays } from '@/hooks/useRaceDays';
import { useRacesByDate } from '@/hooks/useRacesByDate';
import { cn } from '@/lib/cn';
import { formatDayLabel, groupByCourse, isGraded, raceNumber, splitGrade } from '@/lib/races';
import type { CourseSection } from '@/lib/races';
import { clockOf } from '@/lib/raceTime';
import { isRemote } from '@/lib/remote';
import type { RaceSummary } from '@/types/api';

function CourseColumn({
  section,
  linkTo,
}: {
  section: CourseSection;
  linkTo: (race: RaceSummary) => string;
}) {
  return (
    <section aria-labelledby={`course-${section.course}`}>
      <h3 id={`course-${section.course}`} className="mb-2 text-base font-bold">
        {section.course}
      </h3>
      <ol className="divide-y divide-border rounded-sm bg-card">
        {section.races.map((race) => {
          const { grade, label } = splitGrade(race.name ?? '', race.race_class ?? '');
          const graded = isGraded(grade);
          return (
            <li key={race.race_id}>
              <Link
                to={linkTo(race)}
                className="grid grid-cols-[2rem_minmax(0,1fr)] items-center gap-x-2 px-3 py-2 transition-colors hover:bg-card-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
              >
                <span
                  className={cn(
                    'font-mono text-base tabular-nums',
                    graded ? 'font-bold text-primary' : 'text-muted-foreground'
                  )}
                >
                  {raceNumber(race.race_id) ?? race.race_id.slice(-2)}
                </span>
                <span className="min-w-0">
                  <span className={cn('block truncate text-sm', graded && 'font-bold')}>
                    {label || race.race_class || 'レース名なし'}
                  </span>
                  <span className="flex gap-3 font-mono text-2xs text-muted-foreground">
                    {race.post_time && <span>{clockOf(race.post_time)}</span>}
                    <span>
                      {race.surface}
                      {race.distance}m
                    </span>
                    {race.n_runners != null && <span>{race.n_runners}頭</span>}
                    {grade && grade !== label && <span>{grade}</span>}
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** レース — 日を選び、その日のレース一覧を見る画面。購入候補は購入画面に表示する。 */
export function Races() {
  const [searchParams, setSearchParams] = useSearchParams();
  const days = useRaceDays();
  const date = searchParams.get('date') ?? days.initial ?? (days.isPending ? '' : days.today);
  const select = (value: string) => setSearchParams({ date: value }, { replace: true });

  const { data, isPending, isError } = useRacesByDate(date);
  const races = useMemo(() => data?.races ?? [], [data]);
  const sections = useMemo(() => groupByCourse(races), [races]);
  const linkTo = (raceId: string) => `/race/${raceId}?date=${date}`;

  return (
    <div className="grid gap-x-10 gap-y-8 p-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
      <div className="flex min-w-0 flex-col gap-8">
        <PageHeader
          title={date ? formatDayLabel(date) : 'レース'}
          description={
            races.length > 0
              ? `${sections.map((s) => s.course).join('・')}で ${races.length} レース`
              : undefined
          }
        >
          {races.length > 0 && (
            <Button asChild variant="outline" size="sm">
              <Link to={`/buy?date=${date}`}>この日の購入候補</Link>
            </Button>
          )}
        </PageHeader>

        {isPending ? (
          <Skeleton className="h-96 w-full" />
        ) : isError ? (
          <EmptyState
            message="レースを読み込めませんでした"
            description={isRemote ? '通信の状態を確認してください。' : 'API が起動しているか確認してください。'}
          />
        ) : races.length === 0 ? (
          <EmptyState
            message="この日のレースはありません"
            description="開催が無い日か、出馬表がまだ決まっていない日です。"
          />
        ) : (
          <div className="grid grid-cols-1 gap-x-6 gap-y-8 md:grid-cols-2 xl:grid-cols-3">
            {sections.map((section) => (
              <CourseColumn
                key={section.course}
                section={section}
                linkTo={(r) => linkTo(r.race_id)}
              />
            ))}
          </div>
        )}
      </div>

      <aside className="flex min-w-0 flex-col gap-8">
        {/* 開いた日の月を表示する。日が変わって月をまたいだときは作り直す */}
        <RaceCalendar key={date.slice(0, 7)} value={date} onChange={select} />
        <section className="flex flex-col gap-2">
          <h2 className="text-label-ja">収録データ</h2>
          <DataCoverageBand />
        </section>
      </aside>
    </div>
  );
}
