import { useEffect, useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import { DataCoverageBand } from '@/components/DataCoverageBand';
import { DayIngestPanel } from '@/components/DayIngestPanel';
import { EmptyState } from '@/components/EmptyState';
import { PageHeader } from '@/components/PageHeader';
import { PickList, PickResult } from '@/components/PickList';
import { RaceCalendar } from '@/components/RaceCalendar';
import { SectionHeading } from '@/components/SectionHeading';
import { Umaban } from '@/components/Umaban';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useEdgeDay } from '@/hooks/useEdge';
import { useRacesByDate } from '@/hooks/useRacesByDate';
import { useDataCoverage } from '@/hooks/useRacesCalendar';
import { useThisWeekendRaces } from '@/hooks/useThisWeekendRaces';
import { cn } from '@/lib/cn';
import { DECIDE_MINUTES, KNOWS_RESULT_NOTE, knowsResult, picksOf, type Pick } from '@/lib/edge';
import { formatDayLabel, groupByCourse, isGraded, raceNumber, splitGrade } from '@/lib/races';
import type { CourseSection } from '@/lib/races';
import { clockOf } from '@/lib/raceTime';
import { isRemote } from '@/lib/remote';
import type { RaceSummary } from '@/types/api';

/** Today's date in YYYY-MM-DD (local time). */
function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function CourseColumn({
  section,
  picks,
  linkTo,
}: {
  section: CourseSection;
  picks: Map<string, Pick[]>;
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
          // 同じ馬が単勝と複勝の両方で候補になることがあるので、馬番は 1 つにまとめる
          const marks = new Map(
            (picks.get(race.race_id) ?? []).map((p) => [p.runner.post_position, p])
          );
          return (
            <li key={race.race_id}>
              <Link
                to={linkTo(race)}
                className="grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-2 px-3 py-1.5 transition-colors hover:bg-card-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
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
                {marks.size > 0 && (
                  <span className="flex gap-1" aria-label="購入候補">
                    {[...marks].map(([no, p]) => (
                      <Umaban key={no} n={no} runners={p.runners} size="sm" />
                    ))}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** 今週末のレースがまだ無いことを、取り込みを行うこの画面で知らせる。取込済みなら何も出さない。 */
function WeekendNotice({ onJump }: { onJump: (date: string) => void }) {
  const weekend = useThisWeekendRaces();
  if (weekend.isPending || (weekend.data?.races.length ?? 0) > 0) return null;

  const sat = new Date();
  sat.setDate(sat.getDate() + ((6 - sat.getDay() + 7) % 7));
  const target = `${sat.getFullYear()}-${String(sat.getMonth() + 1).padStart(2, '0')}-${String(
    sat.getDate()
  ).padStart(2, '0')}`;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span className="text-muted-foreground">今週末の出馬表は未取得です</span>
      <Button size="sm" variant="outline" onClick={() => onJump(target)}>
        {formatDayLabel(target)} を開く
      </Button>
    </div>
  );
}

/** レース — 日を選び、その日の購入候補とレース一覧を見る画面。 */
export function Races() {
  const [searchParams, setSearchParams] = useSearchParams();
  const weekend = useThisWeekendRaces();
  const coverage = useDataCoverage();

  // 取り込み済みの今週末 → 最後に取り込んだ開催日 → 今日、の順に開く
  const fallback = useMemo(() => {
    const dates = [...new Set((weekend.data?.races ?? []).map((r) => r.date))].sort();
    const today = todayIso();
    if (dates.length > 0) return dates.find((d) => d >= today) ?? dates[dates.length - 1];
    return weekend.isPending ? null : (coverage.data?.last_date ?? null);
  }, [weekend.data, weekend.isPending, coverage.data]);

  const dateParam = searchParams.get('date');
  const date = dateParam ?? fallback ?? todayIso();

  function select(value: string) {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('date', value);
        return next;
      },
      { replace: true }
    );
  }

  // 初期表示の日も URL に載せる (リロード・共有で同じ日を開けるようにする)
  useEffect(() => {
    if (!dateParam && fallback) {
      setSearchParams({ date: fallback }, { replace: true });
    }
  }, [dateParam, fallback, setSearchParams]);

  const { data, isPending, isError } = useRacesByDate(date);
  const races = useMemo(() => data?.races ?? [], [data]);
  const sections = useMemo(() => groupByCourse(races), [races]);
  const edge = useEdgeDay(races.length > 0 ? date : '');

  const picks = useMemo(() => picksOf(edge.data?.races ?? []), [edge.data]);
  const picksByRace = useMemo(() => {
    const map = new Map<string, Pick[]>();
    for (const p of picks) map.set(p.raceId, [...(map.get(p.raceId) ?? []), p]);
    return map;
  }, [picks]);
  const byId = useMemo(() => new Map(races.map((r) => [r.race_id, r])), [races]);

  const linkTo = (raceId: string) => `/race/${raceId}?date=${date}`;

  return (
    <div className="grid gap-x-10 gap-y-8 p-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
      <div className="flex min-w-0 flex-col gap-8">
        <PageHeader
          title={formatDayLabel(date)}
          description={
            races.length > 0
              ? `${sections.map((s) => s.course).join('・')}で ${races.length} レース`
              : undefined
          }
        />

        {isPending ? (
          <Skeleton className="h-96 w-full" />
        ) : isError ? (
          <EmptyState
            message={isRemote ? 'この日のレースは表示できません' : 'レースを読み込めませんでした'}
            description={
              isRemote
                ? '開催が無い日か、PC でまだ取り込んでいない日です。'
                : 'API が起動しているか確認してください。'
            }
          />
        ) : races.length === 0 ? (
          <EmptyState
            message="この日のレースはまだ取り込まれていません"
            description={
              isRemote
                ? '開催が無い日か、まだ取り込んでいない日です。'
                : '開催が無かった日か、未取得の日です。「この日のデータ」から取り込めます。'
            }
          />
        ) : (
          <>
            <section className="flex flex-col gap-3">
              <SectionHeading aside={<PickResult picks={picks} />}>購入候補</SectionHeading>
              {edge.isPending ? (
                <Skeleton className="h-24 w-full" />
              ) : picks.length > 0 ? (
                <PickList
                  picks={picks}
                  race={(id) => {
                    const r = byId.get(id);
                    return {
                      label: `${r?.course ?? ''}${raceNumber(id) ?? ''}R ${splitGrade(r?.name ?? '', '').label}`,
                      to: linkTo(id),
                    };
                  }}
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  {(edge.data?.races.length ?? 0) > 0
                    ? 'この日のレースに、期待値が基準以上の馬はいません。'
                    : '単勝と複勝のオッズが揃っていないため、期待値を計算できません。'}
                </p>
              )}
              {edge.data?.races.some((r) => r.odds === 'fixed') && (
                <p className="text-2xs text-muted-foreground">
                  購入候補は、発走の約 {DECIDE_MINUTES} 分前のオッズで選んだものです。
                  {edge.data.races.some((r) => r.odds === 'live') &&
                    'それより前のレースの候補は暫定で、オッズの変動により入れ替わります。'}
                </p>
              )}
              {edge.data?.races.some(knowsResult) && (
                <p className="text-sm font-bold">{KNOWS_RESULT_NOTE}</p>
              )}
            </section>

            <div className="grid grid-cols-1 gap-x-6 gap-y-8 md:grid-cols-2 xl:grid-cols-3">
              {sections.map((section) => (
                <CourseColumn
                  key={section.course}
                  section={section}
                  picks={picksByRace}
                  linkTo={(r) => linkTo(r.race_id)}
                />
              ))}
            </div>
          </>
        )}
      </div>

      <aside className="flex min-w-0 flex-col gap-8">
        {/* 開いた日の月を表示する。日が変わって月をまたいだときは作り直す */}
        <RaceCalendar key={date.slice(0, 7)} value={date} onChange={select} />
        {!isRemote && (
          <>
            <WeekendNotice onJump={select} />
            <DayIngestPanel
              date={date}
              raceCount={races.length}
              hasResults={races.length > 0 && !isPending}
            />
          </>
        )}
        <section className="flex flex-col gap-2">
          <h2 className="text-label-ja">取り込んだデータ</h2>
          <DataCoverageBand />
        </section>
      </aside>
    </div>
  );
}
