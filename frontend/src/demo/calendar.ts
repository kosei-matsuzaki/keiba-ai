/** デモの開催日程。カレンダー、今日以降の日程、収録データの範囲。すべて架空。 */
import type { CalendarDay, CalendarResponse, DataCoverage, ScheduleResponse } from '@/types/api';

import { GRADED_NAMES } from './names';
import { randomOf } from './random';
import { DEMO_DAY, raceIdOf, todayRaces } from './races';

const DAY_MS = 86_400_000;
const isoOf = (t: number) => new Date(t).toISOString().slice(0, 10);
const utcOf = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

/** 土日のほかに開催する日と、土日でも開催しない日。 */
const EXTRA = new Set(['2026-11-23', '2027-01-05', '2027-01-11']);
const SKIP = new Set(['2027-01-02', '2027-01-03']);

function isMeeting(iso: string): boolean {
  if (SKIP.has(iso)) return false;
  const dow = new Date(utcOf(iso)).getUTCDay();
  return EXTRA.has(iso) || dow === 0 || dow === 6;
}

/** その日に開催する競馬場。 */
export function coursesOn(iso: string): string[] {
  if (iso < '2026-10-03') return ['中山', '阪神'];
  if (iso < '2026-10-26') return ['東京', '京都', '新潟'];
  if (iso < '2026-11-28') return ['東京', '京都', '福島'];
  if (iso < '2026-12-21') return ['中山', '阪神', '中京'];
  if (iso <= DEMO_DAY) return ['中山', '阪神'];
  return iso < '2027-01-17' ? ['中山', '京都'] : ['中山', '京都', '中京'];
}

/** from から to までの開催日。 */
export function meetingDays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = utcOf(from); t <= utcOf(to); t += DAY_MS) {
    const iso = isoOf(t);
    if (isMeeting(iso)) out.push(iso);
  }
  return out;
}

const GRADE_SUFFIX: Record<string, string> = { G1: '(GI)', G2: '(GII)', G3: '(GIII)' };

/** その日の重賞。今日の重賞は、レースの画面と同じ中山11R。 */
function gradedOn(iso: string) {
  if (iso === DEMO_DAY) {
    const main = todayRaces().find((r) => r.summary.race_class === 'G3')!.summary;
    return [{ race_id: main.race_id, name: main.name!, race_class: 'G3', course: main.course }];
  }
  const random = randomOf(`graded-${iso}`);
  const sunday = new Date(utcOf(iso)).getUTCDay() === 0;
  const count = sunday ? random.int(1, 2) : random.int(0, 1);
  const courses = coursesOn(iso);
  // 先頭の「星灯ステークス」は今日の重賞なので、ほかの日には使わない
  const names = random.shuffle(GRADED_NAMES.slice(1)).slice(0, count);
  return names.map(([name, grade], i) => {
    const course = courses[i % courses.length];
    return { race_id: raceIdOf(iso, course, 4, random.int(1, 8), 11), name: `${name}${GRADE_SUFFIX[grade]}`, race_class: grade, course };
  });
}

/** 取り込んだ日 (今日まで) の状況。 */
export function calendarOf(from: string, to: string): CalendarResponse {
  const last = to < DEMO_DAY ? to : DEMO_DAY;
  const days: CalendarDay[] = meetingDays(from, last).map((date) => {
    const courses = coursesOn(date);
    const graded = gradedOn(date);
    const today = date === DEMO_DAY;
    const races = courses.length * 12;
    return {
      date,
      race_count: races,
      result_count: today ? todayRaces().filter((r) => r.edge.runners.some((x) => x.finish_position != null)).length : races,
      courses,
      graded,
      highlight_race_id: graded[0]?.race_id ?? null,
      highlight_name: graded[0]?.name ?? null,
      highlight_class: graded[0]?.race_class ?? null,
    };
  });
  return { days };
}

/** 今日以降の開催日程。出馬表が決まる前の日も含む。 */
export function scheduleOf(): ScheduleResponse {
  const start = isoOf(utcOf(DEMO_DAY) + DAY_MS);
  const end = isoOf(utcOf(DEMO_DAY) + 60 * DAY_MS);
  return {
    days: meetingDays(start, end).map((date) => ({
      date,
      courses: coursesOn(date),
      graded: gradedOn(date).map((g) => ({ name: g.name, grade: g.race_class, course: g.course })),
    })),
  };
}

export function coverageOf(): DataCoverage {
  const pending = todayRaces().filter((r) => r.edge.runners.every((x) => x.finish_position == null)).length;
  return {
    first_date: '2008-01-05',
    last_date: DEMO_DAY,
    race_count: 65_412,
    result_count: 65_412 - pending,
    entry_count: 893_406,
    recent_days_with_data: 8,
    recent_days_span: 8,
  };
}
