import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';

import { useRacesCalendar } from '@/hooks/useRacesCalendar';
import { fetchSchedule } from '@/lib/api';
import { splitGrade } from '@/lib/races';

export interface Meeting {
  date: string;
  courses: string[];
  graded: { name: string; grade: string; course: string; raceId?: string }[];
  /** 出馬表があり、開ける日。 */
  open: boolean;
}

/** `date` の月から `shift` か月ずらした月の初日と末日。 */
function monthRange(date: string, shift: number): [string, string] {
  const [y, m] = date.split('-').map(Number);
  const day = (month: number, d: number) => new Date(Date.UTC(y, month, d)).toISOString().slice(0, 10);
  return [day(m - 1 + shift, 1), day(m + shift, 0)];
}

/** `date` の前後 1 か月の開催日と、今日以降の開催日程を、日付の順に返す。 */
export function useMeetings(date: string) {
  const before = useRacesCalendar(...monthRange(date, -1));
  const month = useRacesCalendar(...monthRange(date, 0));
  const after = useRacesCalendar(...monthRange(date, 1));
  const schedule = useQuery({
    queryKey: ['races', 'schedule'],
    queryFn: fetchSchedule,
    staleTime: 60 * 60 * 1000,
  });

  const meetings = useMemo(() => {
    const map = new Map<string, Meeting>();
    for (const d of schedule.data?.days ?? []) map.set(d.date, { ...d, open: false });
    // 出馬表のある日は、レースへ移れるように取り込んだデータを優先する
    for (const d of [before, month, after].flatMap((q) => q.data?.days ?? [])) {
      map.set(d.date, {
        date: d.date,
        courses: d.courses,
        graded: d.graded.map((g) => {
          const { label, grade } = splitGrade(g.name, g.race_class);
          return { name: label, grade, course: g.course, raceId: g.race_id };
        }),
        open: true,
      });
    }
    return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 問い合わせの結果だけに依存する
  }, [before.data, month.data, after.data, schedule.data]);

  return { meetings, isPending: [before, month, after, schedule].some((q) => q.isPending) };
}
