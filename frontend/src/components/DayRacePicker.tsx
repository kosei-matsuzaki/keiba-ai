import { useMemo } from 'react';
import { Link } from 'react-router-dom';

import { useRacesByDate } from '@/hooks/useRacesByDate';
import { cn } from '@/lib/cn';
import { groupByCourse, isGraded, raceNumber, splitGrade } from '@/lib/races';

interface DayRacePickerProps {
  /** 表示中のレースの開催日 (ISO)。この日の全レースを表示する。 */
  date: string;
  /** 現在開いているレース。このレースにのみ印を付ける。 */
  currentRaceId: string;
}

/**
 * その日の全レースへ移動するための 1 行。**場をまたいで移動できる唯一の導線**。
 *
 * 1 日は最大 3 場あり、race_id の末尾を ±1 する前後移動では同じ開催の中でしか
 * 移動できない。「東京の 11R を見たあと京都の 11R を見る」といった移動ができないと、
 * そのたびに一覧へ戻ることになる。
 *
 * 場を縦に積まず**横に並べる**。3 行を占めると本文の前に厚い帯ができ、
 * 何の画面か分かる前にナビゲーションが目に入る。1 行なら余白だけで済む。
 *
 * 罫線は引かない。親が gap-8 で間隔を空けており、すぐ下の PageHeader にも罫線が
 * あるため、足すと線が 2 本続く。
 *
 * 番号のみを並べるのは、レース名まで表示すると 36 レース分で画面が埋まるため。ただし
 * **重賞のみ色を変える。** 別の場へ移動する目的はたいていその場のメインレースなので、
 * どれがメインか分からないと結局一覧へ戻ることになる。名前は hover で表示する。
 */
export function DayRacePicker({ date, currentRaceId }: DayRacePickerProps) {
  const { data } = useRacesByDate(date);

  const sections = useMemo(() => groupByCourse(data?.races ?? []), [data]);

  if (sections.length === 0) return null;

  return (
    <nav
      aria-label="この日のレース"
      className="flex flex-wrap items-baseline gap-x-8 gap-y-2"
    >
      {sections.map(({ course, races }) => {
        const here = races.some((r) => r.race_id === currentRaceId);
        return (
          <div key={course} className="flex min-w-0 items-baseline gap-2">
            {/* 現在の場のみ前景色にし、現在地を場の名前でも示す */}
            <span
              className={cn(
                'shrink-0 text-2xs',
                here ? 'text-foreground' : 'text-subtle-foreground'
              )}
            >
              {course}
            </span>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-0.5">
              {races.map((r) => {
                const current = r.race_id === currentRaceId;
                const graded = isGraded(splitGrade(r.name ?? '', r.race_class ?? '').grade);
                const n = raceNumber(r.race_id);
                return (
                  <Link
                    key={r.race_id}
                    to={`/races/${r.race_id}?date=${date}`}
                    title={r.name ?? undefined}
                    aria-current={current ? 'page' : undefined}
                    className={cn(
                      // 余白は現在地かどうかに関わらず同じにする。印の有無で番号が
                      // 左右にずれると、並びを目で追いにくくなる。
                      'rounded-sm px-1 font-mono text-2xs tabular-nums transition-colors',
                      current && 'bg-primary/20 font-medium text-primary',
                      !current && graded && 'font-medium text-foreground hover:bg-card-elevated',
                      !current &&
                        !graded &&
                        'text-subtle-foreground hover:bg-card-elevated hover:text-foreground'
                    )}
                  >
                    {n}
                  </Link>
                );
              })}
            </div>
          </div>
        );
      })}
    </nav>
  );
}
