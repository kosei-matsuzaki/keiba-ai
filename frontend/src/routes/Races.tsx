import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import { BetLog, SumColumns } from '@/components/BetLog';
import { BetRecorder, type RecordTarget } from '@/components/BetRecorder';
import { DataCoverageBand } from '@/components/DataCoverageBand';
import { EmptyState } from '@/components/EmptyState';
import { Fold } from '@/components/Fold';
import { GradeTag } from '@/components/GradeTag';
import { IpatLink } from '@/components/IpatLink';
import { NextRace } from '@/components/NextRace';
import { PageHeader } from '@/components/PageHeader';
import { PickResult } from '@/components/PickList';
import { RaceCalendar } from '@/components/RaceCalendar';
import { RaceDayPopover } from '@/components/RaceDayPopover';
import { RacelessDay } from '@/components/RacelessDay';
import { RecordButton } from '@/components/RecordButton';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useBetList } from '@/hooks/useBetList';
import { useEdgeDay } from '@/hooks/useEdge';
import { useHealth, useIsOwner } from '@/hooks/useHealth';
import { useNow } from '@/hooks/useNow';
import { useRaceDays } from '@/hooks/useRaceDays';
import { useRacesByDate } from '@/hooks/useRacesByDate';
import { cn } from '@/lib/cn';
import { candidatesOf } from '@/lib/edge';
import { groupByRace, sumOf } from '@/lib/ledger';
import { clockOf, formatMinutes, hasStarted, jstDate, minutesSince, OLD_MINUTES } from '@/lib/raceTime';
import { formatDayLabel, groupByCourse, isGraded, raceNumber, splitGrade } from '@/lib/races';
import type { CourseSection } from '@/lib/races';
import { isRemote } from '@/lib/remote';
import type { EdgeRace, RaceSummary } from '@/types/api';

/** レース — 日を選び、次のレースとその日のレース一覧を見る画面。初めは今日を開く。購入の記録もここから開く。 */
export function Races() {
  const now = useNow();
  const owner = useIsOwner();
  const [params, setParams] = useSearchParams();
  const [target, setTarget] = useState<RecordTarget | null>(null);
  const { today, days, meetDay } = useRaceDays();
  const date = params.get('date') ?? today;
  const select = (value: string) => setParams({ date: value }, { replace: true });

  const live = date >= today;
  const { data, isPending, isError } = useRacesByDate(date, live);
  const { data: edgeDay } = useEdgeDay(date, live);
  const { data: betList } = useBetList();
  const races = useMemo(() => data?.races ?? [], [data]);
  const sections = useMemo(() => groupByCourse(races), [races]);
  const edges = useMemo(() => new Map((edgeDay?.races ?? []).map((r) => [r.race_id, r])), [edgeDay]);
  const bets = useMemo(() => {
    const ids = new Set(races.map((r) => r.race_id));
    return (betList?.items ?? []).filter((b) => ids.has(b.race_id));
  }, [betList, races]);
  const recorded = new Set(bets.map((b) => b.race_id));

  const ahead = races
    .filter((r) => !hasStarted(r, now))
    .sort((a, b) => (a.post_time ?? '9').localeCompare(b.post_time ?? '9') || a.race_id.localeCompare(b.race_id));
  const next = date === today ? ahead.find((r) => r.post_time) : undefined;
  const settled = (edgeDay?.races ?? []).some((r) => r.odds === 'fixed' && r.runners.some((x) => x.return_win != null));
  const buttons = [...new Set([today, ...days])];

  return (
    <div className="grid gap-x-10 gap-y-8 p-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
      <div className="flex min-w-0 flex-col gap-6">
        <PageHeader
          title={formatDayLabel(date)}
          description={
            <span className="flex flex-wrap gap-x-4">
              {races.length > 0 && <span>{`${sections.map((s) => s.course).join('・')}で ${races.length} レース`}</span>}
              <Updated now={now} date={date} />
            </span>
          }
        >
          {buttons.length > 1 &&
            buttons.map((d) => (
              <Button
                key={d}
                variant="outline"
                aria-pressed={d === date}
                className={cn('px-3', d === date && 'border-foreground font-bold')}
                onClick={() => select(d)}
              >
                {formatDayLabel(d)}
              </Button>
            ))}
          {/* 広い画面では、右の列のカレンダーから選ぶ */}
          <span className="lg:hidden">
            <RaceDayPopover label="開催日" value={date} onChange={select} />
          </span>
          {ahead.length > 0 && <IpatLink />}
          {owner && <RecordButton onClick={() => setTarget({ date: races.length > 0 ? date : meetDay })} />}
        </PageHeader>

        {isPending ? (
          <Skeleton className="h-96 w-full" />
        ) : isError ? (
          <EmptyState
            message="レースを読み込めませんでした"
            description={isRemote ? '通信の状態を確認してください。' : 'API が起動しているか確認してください。'}
          />
        ) : races.length === 0 ? (
          <RacelessDay date={date} onSelect={select} />
        ) : (
          <>
            {next && <NextRace races={ahead} edges={edges} now={now} />}
            {(bets.length > 0 || settled) && (
              <div>
                {settled && <Fold title="購入候補の成績" aside={<PickResult races={edgeDay?.races ?? []} />} />}
                {bets.length > 0 && (
                  <Fold title="購入した馬券" meta={`${recorded.size}レース・${bets.length}点`} aside={<SumColumns sum={sumOf(bets)} />}>
                    <BetLog
                      races={groupByRace(bets)}
                      onAdd={(race) => setTarget({ date: race.date, raceId: race.raceId })}
                      className="xl:grid-cols-2"
                    />
                  </Fold>
                )}
              </div>
            )}
            <div className={cn('grid grid-cols-1 gap-x-6 gap-y-8 md:grid-cols-2', sections.length > 2 && 'xl:grid-cols-3')}>
              {sections.map((section) => (
                <CourseColumn
                  key={section.course}
                  section={section}
                  edges={edges}
                  recorded={recorded}
                  next={next?.race_id}
                  // 過去の日は全レースが発走済みなので、区別しない
                  over={(r) => date === today && hasStarted(r, now)}
                />
              ))}
            </div>
          </>
        )}
      </div>

      <aside className="flex min-w-0 flex-col gap-8">
        {/* 開いた日の月を表示する。日が変わって月をまたいだときは作り直す */}
        <RaceCalendar key={date.slice(0, 7)} value={date} onChange={select} className="hidden lg:block" />
        <section className="flex flex-col gap-2">
          <h2 className="text-label-ja">収録データ</h2>
          <DataCoverageBand />
        </section>
      </aside>
      {target && <BetRecorder target={target} onClose={() => setTarget(null)} />}
    </div>
  );
}

function CourseColumn({
  section,
  edges,
  recorded,
  next,
  over,
}: {
  section: CourseSection;
  edges: Map<string, EdgeRace>;
  recorded: Set<string>;
  /** 次に発走するレース。 */
  next: string | undefined;
  over: (race: RaceSummary) => boolean;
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
          const points = candidatesOf(edges.get(race.race_id)).length;
          const done = over(race);
          return (
            <li key={race.race_id}>
              <Link
                to={`/race/${race.race_id}?date=${race.date}`}
                className={cn(
                  'grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-x-3 border-l-4 border-transparent py-2 pl-2 pr-3 transition-colors hover:bg-card-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary',
                  race.race_id === next && 'border-turf bg-card-elevated dark:border-primary',
                  done && 'text-muted-foreground'
                )}
              >
                <span className="text-right font-mono text-base font-bold tabular-nums">
                  {raceNumber(race.race_id) ?? race.race_id.slice(-2)}
                </span>
                <span className="min-w-0">
                  <span className="flex items-center gap-2">
                    {/* 「2歳未勝利」のように、名前だけでクラスが分かるレースには付けない */}
                    {!label.includes(grade) && <GradeTag grade={grade} />}
                    <span className={cn('truncate text-sm', graded && 'font-bold')}>
                      {label || race.race_class || 'レース名なし'}
                    </span>
                  </span>
                  <span className="flex gap-3 text-2xs text-muted-foreground">
                    <span>
                      {race.surface}
                      {race.distance}m
                    </span>
                    {race.n_runners != null && <span>{race.n_runners}頭</span>}
                  </span>
                </span>
                <span className="text-right">
                  <span className="block font-mono text-sm tabular-nums">{clockOf(race.post_time)}</span>
                  <span className="flex justify-end gap-2 text-2xs">
                    {race.race_id === next && <span className="font-bold">次のレース</span>}
                    {recorded.has(race.race_id) ? (
                      <span className="text-muted-foreground">購入済</span>
                    ) : (
                      points > 0 && <span className={cn(!done && 'font-bold text-primary')}>候補 {points}点</span>
                    )}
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

/** 公開用の画面で、PC からいつ更新されたかを示す。止まっているときは知らせる。 */
function Updated({ now, date }: { now: number; date: string }) {
  const { data } = useHealth();
  if (!data?.synced_at) return null;
  const minutes = Math.max(minutesSince(data.synced_at, now), 0);
  const hour = new Date(now + 9 * 3_600_000).getUTCHours();
  const stopped = jstDate(now) === date && hour >= 9 && hour < 17 && minutes >= OLD_MINUTES;
  return (
    <span className={cn(stopped && 'text-warning')}>
      {minutes < 1 ? '1分以内に更新しました' : `${formatMinutes(minutes)}前に更新しました`}
      {stopped && '。PC が起動しているか確認してください'}
    </span>
  );
}
