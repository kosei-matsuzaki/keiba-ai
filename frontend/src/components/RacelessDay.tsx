import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { SectionHeading } from '@/components/SectionHeading';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { useNow } from '@/hooks/useNow';
import { useMeetings, type Meeting } from '@/hooks/useMeetings';
import { formatDayLabel } from '@/lib/races';
import { jstDate } from '@/lib/raceTime';

const GRADED_ROWS = 6;

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** レースの無い日に、次の開催と重賞の予定、直近の開催を示す。 */
export function RacelessDay({ date, onSelect }: { date: string; onSelect: (date: string) => void }) {
  const today = jstDate(useNow());
  const { meetings, isPending } = useMeetings(date);
  if (isPending) return <Skeleton className="h-96 w-full" />;

  const planned = meetings.find((m) => m.date === date);
  const next = planned ?? meetings.find((m) => m.date > date);
  const last = [...meetings].reverse().find((m) => m.date < date && m.open);
  const graded = meetings
    .filter((m) => m.date > date && m.date !== next?.date)
    .flatMap((m) => m.graded.map((g) => ({ ...g, date: m.date })))
    .slice(0, GRADED_ROWS);

  return (
    <div className="flex flex-col gap-8">
      <Hero
        label={planned ? '出馬表の発表前' : next ? '次の開催' : '開催のない日'}
        meeting={next}
        dated={!planned}
        left={next && next.date >= today ? daysBetween(today, next.date) : null}
        onSelect={onSelect}
      />
      <div className="grid items-start gap-x-10 gap-y-8 md:grid-cols-2">
        {graded.length > 0 && (
          <section className="flex min-w-0 flex-col gap-2">
            <SectionHeading>このあとの重賞</SectionHeading>
            <ul className="divide-y divide-border">
              {graded.map((g) => (
                <Row key={`${g.date}${g.name}`} day={g.date} grade={g.grade} course={g.course}>
                  {g.name}
                </Row>
              ))}
            </ul>
          </section>
        )}
        {last && (
          <section className="flex min-w-0 flex-col gap-2">
            <SectionHeading
              aside={
                <button
                  type="button"
                  onClick={() => onSelect(last.date)}
                  className="rounded-sm text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
                >
                  全レース
                </button>
              }
            >
              直近の開催
            </SectionHeading>
            <p className="flex gap-4 text-sm text-muted-foreground">
              <span className="font-mono tabular-nums">{formatDayLabel(last.date)}</span>
              <span>{last.courses.join('・')}</span>
            </p>
            {last.graded.length > 0 && (
              <ul className="divide-y divide-border">
                {last.graded.map((g) => (
                  <Row key={g.name} grade={g.grade} course={g.course}>
                    {g.raceId ? (
                      <Link to={`/race/${g.raceId}?date=${last.date}`} className="hover:underline">
                        {g.name}
                      </Link>
                    ) : (
                      g.name
                    )}
                  </Row>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </div>
  );
}

function Row({ day, grade, course, children }: { day?: string; grade: string; course: string; children: ReactNode }) {
  return (
    <li className="flex items-center gap-3 py-2 text-sm">
      {day && <span className="w-20 shrink-0 font-mono tabular-nums text-muted-foreground">{formatDayLabel(day)}</span>}
      <span className="w-12 shrink-0">
        <Badge variant="outline">{grade}</Badge>
      </span>
      <span className="min-w-0 flex-1 truncate" title={typeof children === 'string' ? children : undefined}>
        {children}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">{course}</span>
    </li>
  );
}

function Hero({
  label,
  meeting,
  dated,
  left,
  onSelect,
}: {
  label: string;
  meeting: Meeting | undefined;
  /** 日付を示すか。ページの見出しと同じ日なら示さない。 */
  dated: boolean;
  /** 今日からの日数。過去の日なら null。 */
  left: number | null;
  onSelect: (date: string) => void;
}) {
  return (
    <section className="relative isolate flex min-h-64 flex-col justify-between gap-8 overflow-hidden rounded-sm bg-turf p-6 text-white">
      <Course />
      <div>
        <h2 className="text-sm text-white/80">{label}</h2>
        {meeting && (
          <>
            <p className="mt-2 flex flex-wrap items-baseline gap-x-4">
              <span className="text-kpi font-bold">{dated ? formatDayLabel(meeting.date) : meeting.courses.join('・')}</span>
              {left !== null && left > 0 && (
                <span className="text-base">{left === 1 ? '明日' : `あと ${left} 日`}</span>
              )}
            </p>
            {dated && <p className="mt-1 text-base">{meeting.courses.join('・')}</p>}
          </>
        )}
      </div>
      {meeting && (meeting.graded.length > 0 || meeting.open) && (
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <ul className="flex min-w-0 flex-col gap-2 text-sm">
            {meeting.graded.map((g) => (
              <li key={g.name} className="flex items-baseline gap-3">
                <span className="w-10 shrink-0 font-mono font-bold">{g.grade}</span>
                <span className="min-w-0">{g.name}</span>
              </li>
            ))}
          </ul>
          {meeting.open && (
            <button
              type="button"
              onClick={() => onSelect(meeting.date)}
              className="h-9 rounded-sm bg-white px-4 text-sm font-bold text-black hover:bg-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-turf"
            >
              レースを見る
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** 競馬場のコースを真上から見た線画。飾り。 */
function Course() {
  const lanes = [0, 1, 2, 3, 4, 5];
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 640 320"
      fill="none"
      className="absolute -top-6 left-3/4 -z-10 h-[calc(100%+3rem)] w-auto max-w-none text-white sm:-right-16 sm:left-auto"
    >
      {lanes.map((i) => (
        <rect
          key={i}
          x={20 + i * 12}
          y={20 + i * 12}
          width={600 - i * 24}
          height={280 - i * 24}
          rx={140 - i * 12}
          stroke="currentColor"
          strokeOpacity={i === 0 || i === 5 ? 0.35 : 0.12}
          strokeWidth={i === 0 || i === 5 ? 2 : 1}
        />
      ))}
      {/* ゴール板 */}
      <path d="M430 232v76" stroke="currentColor" strokeOpacity={0.6} strokeWidth={2} />
      <circle cx={430} cy={228} r={5} fill="currentColor" fillOpacity={0.6} />
    </svg>
  );
}
