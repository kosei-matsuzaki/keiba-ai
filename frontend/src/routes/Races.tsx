import { useEffect, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { useRacesByDate } from '@/hooks/useRacesByDate';
import { useThisWeekendRaces } from '@/hooks/useThisWeekendRaces';
import { DataCoverageBand } from '@/components/DataCoverageBand';
import { DayIngestPanel } from '@/components/DayIngestPanel';
import { EmptyState } from '@/components/EmptyState';
import { PageHeader } from '@/components/PageHeader';
import { RaceCalendar } from '@/components/RaceCalendar';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { gradeClass, groupByCourse, raceNumber } from '@/lib/races';
import type { CourseSection } from '@/lib/races';
import type { RaceSummary } from '@/types/api';

// ── helpers ───────────────────────────────────────────────────────────────────

/** 一覧は 2 桁で揃える (縦に読むため)。番号を読み取れない ID は末尾 2 桁をそのまま返す。 */
function raceNo(raceId: string): string {
  const n = raceNumber(raceId);
  return n === null ? raceId.slice(-2) : String(n).padStart(2, '0');
}

/** Today's date in YYYY-MM-DD (local time). */
function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

/** "2026-08-23" → "8/23 (日)"。 */
function formatDayLabel(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const dow = ['日', '月', '火', '水', '木', '金', '土'][new Date(y, m - 1, d).getDay()];
  return `${m}/${d} (${dow})`;
}

function TableSkeleton() {
  return (
    <div className="space-y-4">
      {Array.from({ length: 2 }).map((_, i) => (
        <Skeleton key={i} className="h-32 w-full rounded-sm" />
      ))}
    </div>
  );
}

// ── race table ────────────────────────────────────────────────────────────────

interface RaceTableProps {
  section: CourseSection;
  onRowClick: (race: RaceSummary) => void;
}

function RaceTable({ section, onRowClick }: RaceTableProps) {
  return (
    <section aria-labelledby={`course-${section.course}`}>
      {/* 「札幌 ───────── 12 R」。罫線を見出しから右に伸ばすと番組表らしい見た目になる */}
      <h3
        id={`course-${section.course}`}
        className="mb-2 flex items-center gap-4 font-mono text-2xs tracking-[0.18em] text-subtle-foreground"
      >
        {section.course}
        <span className="h-px flex-1 bg-border" aria-hidden="true" />
        <span className="tabular-nums">{section.races.length} R</span>
      </h3>
      <Table>
        <TableHeader>
          <TableRow>
            {/* レース名以外に固定幅を指定し、残りをすべてレース名に割り当てる。
                auto 配分だと「第169回天皇賞(春)」が真っ先に省略される。 */}
            <TableHead className="w-10 text-label">R</TableHead>
            <TableHead>レース名</TableHead>
            <TableHead className="w-[5.25rem] whitespace-nowrap">クラス</TableHead>
            {/* 馬場と距離は 1 列にまとめる。3 場を横に並べると 1 場あたり 460px 前後しか無く、
                6 列だとレース名が折り返して行の高さが不揃いになる。
                「芝1600m」は番組表の表記そのものなので、まとめても読みやすさは損なわれない。 */}
            <TableHead className="w-[5.5rem] whitespace-nowrap text-right">馬場・距離</TableHead>
            <TableHead className="w-12 whitespace-nowrap text-right">頭数</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {section.races.map((race) => (
            <TableRow
              key={race.race_id}
              className="cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
              onClick={() => onRowClick(race)}
              // role="button" だけではキーで操作できない (アクセシビリティ上の問題)。
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onRowClick(race);
                }
              }}
              role="button"
              tabIndex={0}
              aria-label={`${section.course} ${raceNo(race.race_id)}R`}
            >
              {/* 一覧の中で数字のみを目立たせる */}
              <TableCell className="font-mono tabular-nums font-medium text-primary">
                {raceNo(race.race_id)}
                <span className="text-unit">R</span>
              </TableCell>
              <TableCell className="max-w-0 truncate" title={race.name ?? undefined}>
                {race.name ?? <span className="text-subtle-foreground/50">·</span>}
              </TableCell>
              {/* クラスは Badge をやめて通常のテキストにした。色の規則はカレンダーと共有する */}
              <TableCell
                className={cn(
                  'whitespace-nowrap font-mono text-2xs',
                  gradeClass(race.race_class)
                )}
              >
                {race.race_class ?? '·'}
              </TableCell>
              <TableCell className="cell-num whitespace-nowrap">
                <span className="text-unit">{race.surface}</span>
                {race.distance}
                <span className="text-unit">m</span>
              </TableCell>
              <TableCell className="cell-num whitespace-nowrap">
                {race.n_runners ?? '·'}
                <span className="text-unit">頭</span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

// ── screen ────────────────────────────────────────────────────────────────────

/**
 * Race — カレンダーで日を選び、その日のレースを確認する画面。
 *
 * 「今週末」「Past」のタブは廃止した。カレンダーが開催日と取込状況の両方を
 * 示すので、タブで期間を切り替える意味がなくなったため。初期表示は
 * **今週末の開催日**（無ければ直近の取込済みの日 / 今日）を選択した状態にする。
 *
 * AI 予想はこの画面では実行しない。1 レースあたり十数秒かかるうえ、一覧の段階では
 * どの馬をいくらで買うかまでは決められないため、レース詳細を開いて
 *「予想を見る」で実行する（旧「AI 予想を実行」ボタンも廃止）。
 */
/**
 * 今週末のレースがまだ取り込まれていないことを、**取り込みを行う画面**で知らせる。
 *
 * 以前はモデル画面 (当時の `/`) に表示していたが、「レース一覧へ」を押し、日を選んで
 * 取り込むという長い導線になっていた。この画面なら、知らせからそのまま取込操作に進める。
 * 取込済みのときは何も表示しない。
 */
function WeekendIngestNotice({ onJump }: { onJump: (date: string) => void }) {
  const weekend = useThisWeekendRaces();
  if (weekend.isPending || (weekend.data?.races.length ?? 0) > 0) return null;

  // 直近の土曜 (無ければ今日) を取込先の候補にする
  const today = new Date();
  const toSat = (6 - today.getDay() + 7) % 7;
  const sat = new Date(today);
  sat.setDate(today.getDate() + toSat);
  const target = sat.toISOString().slice(0, 10);

  return (
    <div className="flex flex-col items-start gap-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-label-ja">今週末</span>
        <span className="font-mono text-2xs text-subtle-foreground">未取得</span>
      </div>
      <Button size="sm" variant="outline" onClick={() => onJump(target)}>
        {target} を開く
      </Button>
    </div>
  );
}

export function Races() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const weekend = useThisWeekendRaces();

  // 今週末の開催日 (取込済みのもの)。無ければ今日。
  const weekendDate = useMemo(() => {
    const dates = [...new Set((weekend.data?.races ?? []).map((r) => r.date))].sort();
    if (dates.length === 0) return null;
    const today = todayIso();
    // 今日以降の開催日を優先し、無ければ最後の開催日
    return dates.find((d) => d >= today) ?? dates[dates.length - 1];
  }, [weekend.data]);

  const dateParam = searchParams.get('date');
  const selectedDate = dateParam ?? weekendDate ?? todayIso();

  // 初回に今週末の開催日が判明したら URL にも反映する (リロード・共有で同じ日を開ける)
  useEffect(() => {
    if (!dateParam && weekendDate) {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.set('date', weekendDate);
        return next;
      }, { replace: true });
    }
  }, [dateParam, weekendDate, setSearchParams]);

  const { data, isPending, isError } = useRacesByDate(selectedDate);
  const sections = data ? groupByCourse(data.races) : [];

  function handleDateChange(value: string) {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value) next.set('date', value);
      else next.delete('date');
      return next;
    }, { replace: true });
  }

  function handleRowClick(race: RaceSummary) {
    navigate(`/race/${race.race_id}?date=${selectedDate}`);
  }

  const raceList = isPending ? (
    <TableSkeleton />
  ) : isError ? (
    <EmptyState
      message="レース情報の取得に失敗しました"
      description="バックエンドが起動しているか確認してください。"
    />
  ) : sections.length === 0 ? (
    <EmptyState
      message="この日のレースはまだ取り込まれていません"
      description="開催が無かった日か、未取得の日です。左のボタンでこの日を取り込めます。"
    />
  ) : (
    // 場ごとの表を横に並べる。JRA は 1 日最大 3 場なので、3 列に配置すると
    // 12R × 3 場をスクロールなしで一覧でき、場をまたいだ比較がそのままできる。
    // 以前 2 列を試したときはレース名と頭数が折り返したが、それは画面の右半分しか
    // 使用できていなかったため。カレンダーを上に移して横幅をすべて割り当て、表でも
    // 馬場と距離を 1 列にまとめたので、1 列あたり 460px 前後を確保できる。
    <div className="grid grid-cols-1 gap-x-8 gap-y-8 md:grid-cols-2 xl:grid-cols-3">
      {sections.map((section) => (
        <RaceTable key={section.course} section={section} onRowClick={handleRowClick} />
      ))}
    </div>
  );

  return (
    <div className="flex flex-col gap-8 p-6">
      <PageHeader
        eyebrow="Race"
        title={formatDayLabel(selectedDate)}
        description="カレンダーから日を選ぶと、その日のレース一覧が表示されます。予想は各レースを開いて実行します"
      />

      {/* 現在どれだけのデータが取り込まれているかを最初に表示する */}
      <DataCoverageBand />

      {/* 日を選ぶための部品は、下のレース一覧と**同じ 3 列グリッド**に配置する。
          カレンダーが 2 列分、取込パネルが 3 列目を占め、左右の端が下の表と
          揃う。中央に細く配置すると左右に 180px ずつ空き、意図した余白ではなく
          使い残した領域に見える。 */}
      <div className="grid grid-cols-1 gap-x-8 gap-y-6 md:grid-cols-2 xl:grid-cols-3">
        {/* この列にはカレンダーのみを配置し、上下に何も加えない。月表示は行数が
            決まっているため、上下に要素を加えるとその分セルの高さが減る。 */}
        <div className="min-w-0 xl:col-span-2">
          <RaceCalendar value={selectedDate} onChange={handleDateChange} />
        </div>
        {/* カレンダーに添える要素はこの列に縦に並べる。どちらも
            「見出し → 状態 → 操作」の同じ並びで、区切りは余白と見出しのみとする。
            罫線を加えると 3 つ目の区切りになり、左のカレンダーにも無い線がここにだけ
            入る。選んだ日が主、今週末の知らせが従 (表示中ではない日の情報のため)。 */}
        <div className="flex min-w-0 flex-col gap-10">
          <DayIngestPanel
            date={selectedDate}
            raceCount={sections.reduce((n, s) => n + s.races.length, 0)}
            hasResults={(data?.races ?? []).length > 0 && !isPending}
          />
          <WeekendIngestNotice onJump={handleDateChange} />
        </div>
      </div>

      <div className="min-w-0">{raceList}</div>
    </div>
  );
}
