import { useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Plus } from 'lucide-react';

import { BetLog, SumColumns } from '@/components/BetLog';
import { BetRecorder, type RecordTarget } from '@/components/BetRecorder';
import { EmptyState } from '@/components/EmptyState';
import { PageHeader } from '@/components/PageHeader';
import { PickResult } from '@/components/PickList';
import { RaceCalendar } from '@/components/RaceCalendar';
import { SectionHeading } from '@/components/SectionHeading';
import { TrioNumbers } from '@/components/TrioList';
import { Umaban } from '@/components/Umaban';
import { Button } from '@/components/ui/button';
import { Popover } from '@/components/ui/popover';
import { Skeleton } from '@/components/ui/skeleton';
import { useBetList } from '@/hooks/useBetList';
import { useEdgeReport } from '@/hooks/useEdge';
import { useHealth, useIsOwner } from '@/hooks/useHealth';
import { useNow } from '@/hooks/useNow';
import { useRaceDays } from '@/hooks/useRaceDays';
import { racesByDate } from '@/hooks/useRacesByDate';
import { fetchEdgeDay } from '@/lib/api';
import { formatCombo } from '@/lib/betCombos';
import { cn } from '@/lib/cn';
import {
  BET_LABEL,
  DECIDE_MINUTES,
  KNOWS_RESULT_NOTE,
  knowsResult,
  picksOf,
  placeRange,
  recentRoi,
  type Pick,
} from '@/lib/edge';
import { formatOdds, formatPercent, formatRatio, formatYen } from '@/lib/formatters';
import { groupByRace, sumOf } from '@/lib/ledger';
import { clockOf, formatMinutes, jstDate, minutesSince, timeOf } from '@/lib/raceTime';
import { formatDayLabel, raceNumber, splitGrade } from '@/lib/races';
import type { BetRecordOut, EdgeRace, RaceSummary } from '@/types/api';

/** 今日以降の予想は、開いている間も自動で読み直す。 */
const LIVE = { refetchInterval: 60_000, refetchOnWindowFocus: true, staleTime: 0 } as const;
/** これより古いオッズと更新は、購入前に確認するよう知らせる。 */
const OLD_MINUTES = 90;
const SOON_MINUTES = 15;
/** 近年の成績として示す年数。 */
const RECENT_YEARS = 4;
const IPAT = 'https://www.ipat.jra.go.jp/';

const raceLabel = (race: RaceSummary) => `${race.course}${raceNumber(race.race_id) ?? ''}R`;

/** 購入 — その日の購入候補を発走順に並べ、購入した馬券を記録する画面。過去の開催日も開ける。 */
export function Buy() {
  const now = useNow();
  const owner = useIsOwner();
  const [params, setParams] = useSearchParams();
  const [target, setTarget] = useState<RecordTarget | null>(null);
  const { today, days, initial, isPending, isError } = useRaceDays();
  const date = params.get('date') ?? initial ?? '';
  const select = (value: string) => setParams({ date: value }, { replace: true });

  const live = date >= today ? LIVE : {};
  const racesQuery = useQuery({
    queryKey: ['races', 'by_date', date],
    queryFn: () => racesByDate(date),
    enabled: date !== '',
    ...live,
  });
  const edgeQuery = useQuery({
    queryKey: ['edge', 'day', date],
    queryFn: () => fetchEdgeDay(date),
    enabled: date !== '',
    retry: false,
    ...live,
  });
  const betsQuery = useBetList();
  const races = useMemo(
    () =>
      [...(racesQuery.data?.races ?? [])].sort((a, b) =>
        (a.post_time ?? '9').localeCompare(b.post_time ?? '9') || a.race_id.localeCompare(b.race_id)
      ),
    [racesQuery.data]
  );
  const bets = useMemo(() => {
    const ids = new Set(races.map((r) => r.race_id));
    return (betsQuery.data?.items ?? []).filter((b) => ids.has(b.race_id));
  }, [betsQuery.data, races]);

  if (!date) {
    return (
      <div className="flex flex-col gap-6 p-4 sm:p-6">
        <PageHeader title="購入" />
        {isPending ? (
          <Skeleton className="h-96 w-full" />
        ) : (
          <EmptyState
            message={isError ? 'レースを読み込めませんでした' : '出馬表はまだありません'}
            description={
              isError
                ? '通信の状態を確認して、再度開いてください。'
                : '出馬表が決まると、購入候補を発走の早い順に表示します。'
            }
          />
        )}
      </div>
    );
  }

  const edges = new Map((edgeQuery.data?.races ?? []).map((r) => [r.race_id, r]));
  const picks = picksOf(edgeQuery.data?.races ?? []);
  const started = (r: RaceSummary) =>
    r.date < today || (r.post_time != null && timeOf(r.post_time) <= now);
  const withPicks = races.filter(
    (r) => picks.some((p) => p.raceId === r.race_id) || edges.get(r.race_id)?.trio?.length
  );
  const open = withPicks.filter((r) => !started(r));
  const closed = withPicks.filter(started);
  const ahead = races.filter((r) => !started(r));
  const waiting = ahead.filter((r) => !edges.has(r.race_id)).length;
  const loading = racesQuery.isPending || edgeQuery.isPending;

  const card = (race: RaceSummary) => (
    <RaceCard
      key={race.race_id}
      race={race}
      edge={edges.get(race.race_id)!}
      picks={picks.filter((p) => p.raceId === race.race_id)}
      bets={bets.filter((b) => b.race_id === race.race_id)}
      open={!started(race)}
      now={now}
    />
  );

  return (
    <div className="flex min-w-0 flex-col gap-8 p-4 sm:p-6">
      <PageHeader title={`${formatDayLabel(date)} の購入候補`} description={<Updated now={now} date={date} />}>
        {days.length > 1 &&
          days.map((d) => (
            <Button
              key={d}
              size="sm"
              variant={d === date ? 'default' : 'outline'}
              aria-pressed={d === date}
              onClick={() => select(d)}
            >
              {formatDayLabel(d)}
            </Button>
          ))}
        <Popover label="ほかの開催日" title="開催日を選ぶ" align="end" className="w-80">
          {(close) => (
            <RaceCalendar
              value={date}
              onChange={(d) => {
                select(d);
                close();
              }}
            />
          )}
        </Popover>
      </PageHeader>

      <div className={cn('grid gap-x-10 gap-y-8', owner && 'xl:grid-cols-[minmax(0,1fr)_minmax(0,32rem)]')}>
        <div className="flex min-w-0 flex-col gap-8">
          {loading ? (
            <Skeleton className="h-96 w-full" />
          ) : racesQuery.isError ? (
            <EmptyState message="レースを読み込めませんでした" description="通信の状態を確認してください。" />
          ) : races.length === 0 ? (
            <EmptyState message="この日の開催はありません" description="「ほかの開催日」から、開催のある日を選んでください。" />
          ) : (
            <>
              {ahead.length > 0 && (
                <section className="flex flex-col gap-3">
                  <SectionHeading
                    aside={
                      <Button asChild variant="outline" size="sm">
                        <a href={IPAT} target="_blank" rel="noreferrer">
                          即PATを開く
                          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                        </a>
                      </Button>
                    }
                  >
                    発走前
                  </SectionHeading>
                  {open.length > 0 ? (
                    <ul className="flex flex-col gap-2">{open.map(card)}</ul>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {waiting === ahead.length
                        ? '単勝と複勝のオッズがまだ揃っていません。発売開始後に、購入候補をここに表示します。'
                        : '発走前のレースに、期待値が基準以上の馬はいません。'}
                    </p>
                  )}
                  {waiting > 0 && waiting < ahead.length && (
                    <p className="text-2xs text-muted-foreground">
                      発走前のレースのうち {waiting} レースは、オッズが揃った時点で計算します。
                    </p>
                  )}
                  <p className="text-2xs text-muted-foreground">
                    購入候補は、発走 {DECIDE_MINUTES} 分前のオッズで確定します。それまでの候補は暫定で、オッズの変動により入れ替わります。
                    <Record />
                    三連複も試験中です。検証では、回収率が 100% を上回ると言えるだけの結果はまだ得られていません。
                  </p>
                </section>
              )}
              {ahead.length < races.length && (
                <section className="flex flex-col gap-3">
                  <SectionHeading aside={<PickResult picks={picks} />}>発走済み</SectionHeading>
                  {closed.length > 0 ? (
                    <ul className="flex flex-col gap-2">{closed.map(card)}</ul>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {edges.size === 0
                        ? '単勝と複勝のオッズが揃っていないため、期待値を計算できません。'
                        : '発走済みのレースに、購入候補はありませんでした。'}
                    </p>
                  )}
                  {edgeQuery.data?.races.some(knowsResult) && (
                    <p className="text-sm font-bold">{KNOWS_RESULT_NOTE}</p>
                  )}
                </section>
              )}
            </>
          )}
        </div>

        {owner && (
          <section className="flex min-w-0 flex-col gap-3">
            <SectionHeading
              aside={
                <Button variant="outline" size="sm" onClick={() => setTarget({ date })}>
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  購入を記録
                </Button>
              }
            >
              購入した馬券
            </SectionHeading>
            {bets.length > 0 ? (
              <>
                <div className="flex justify-end px-4">
                  <SumColumns sum={sumOf(bets)} />
                </div>
                <BetLog
                  races={groupByRace(bets)}
                  onAdd={(race) => setTarget({ date: race.date, raceId: race.raceId })}
                />
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                この日の記録はありません。即PATなどで購入した後に記録すると、払戻をレースの確定後に自動で反映します。
              </p>
            )}
          </section>
        )}
      </div>
      {target && <BetRecorder target={target} onClose={() => setTarget(null)} />}
    </div>
  );
}

/** 過去の検証で、同じ条件で選んだ場合の回収率。 */
function Record() {
  const { data: report } = useEdgeReport();
  const bets = report?.variants[report.main]?.bets;
  if (!report || !bets) return null;
  const [win, place] = [recentRoi(bets.win.years, RECENT_YEARS), recentRoi(bets.place.years, RECENT_YEARS)];
  return (
    <>
      発走の約 {report.minutes} 分前のオッズで選んだ検証では、回収率は {report.first_year}年以降の合計で単勝{' '}
      {formatPercent(bets.win.chosen.roi, 0)}、複勝 {formatPercent(bets.place.chosen.roi, 0)} でしたが、{win.from}
      年以降では単勝 {formatPercent(win.roi, 0)}、複勝 {formatPercent(place.roi, 0)}
      です。購入しても利益が出るとは言えません。
    </>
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

function RaceCard({
  race,
  edge,
  picks,
  bets,
  open,
  now,
}: {
  race: RaceSummary;
  edge: EdgeRace;
  picks: Pick[];
  bets: BetRecordOut[];
  open: boolean;
  now: number;
}) {
  const left = race.post_time ? -minutesSince(race.post_time, now) : null;
  const boughtOf = (type: string, combo: string) =>
    bets.filter((b) => b.bet_type === type && b.combo === combo).reduce((sum, b) => sum + b.stake, 0);
  const { label } = splitGrade(race.name ?? '', race.race_class ?? '');
  const to = `/race/${race.race_id}?date=${race.date}`;
  const at = clockOf(edge.odds_at ?? null);
  return (
    <li className="rounded-sm bg-card px-4 py-3">
      <div className="flex items-center gap-3">
        <span className="font-mono text-base font-bold tabular-nums">
          {clockOf(race.post_time) ?? '時刻未定'}
        </span>
        <Link
          to={to}
          className="min-w-0 flex-1 truncate text-sm font-bold underline-offset-2 hover:underline"
        >
          {raceLabel(race)} {label}
        </Link>
        {left !== null && open && (
          <span className={cn('shrink-0 text-xs', left <= SOON_MINUTES ? 'font-bold text-warning' : 'text-muted-foreground')}>
            発走まで{formatMinutes(left)}
          </span>
        )}
        <Button asChild variant="outline" size="sm" className="h-9 shrink-0">
          <Link to={to} aria-label={`${raceLabel(race)} の詳細`}>
            詳細
          </Link>
        </Button>
      </div>
      <ul className="mt-2 divide-y divide-border border-t border-border">
        {picks.map((p) => (
          <CandidateRow
            key={`${p.bet}-${p.runner.post_position}`}
            bet={BET_LABEL[p.bet]}
            ev={p.ev}
            paid={p.paid}
            bought={boughtOf(BET_LABEL[p.bet], String(p.runner.post_position))}
          >
            <Umaban n={p.runner.post_position} runners={p.runners} />
            <div className="min-w-0">
              <div className="truncate text-sm font-bold">{p.runner.horse_name}</div>
              <div className="truncate text-2xs text-muted-foreground">
                オッズ {p.bet === 'place' ? placeRange(p.runner) : formatOdds(p.odds)}倍
              </div>
            </div>
          </CandidateRow>
        ))}
        {(edge.trio ?? []).map((t) => {
          const combo = formatCombo(t.numbers, '三連複');
          return (
            <CandidateRow key={combo} bet="三連複" note="試験中" ev={t.ev} paid={t.paid} bought={boughtOf('三連複', combo)}>
              <div>
                <TrioNumbers numbers={t.numbers} runners={race.n_runners ?? 18} />
                <div className="mt-1 text-2xs text-muted-foreground">オッズ {formatOdds(t.odds)}倍</div>
              </div>
            </CandidateRow>
          );
        })}
      </ul>
      {open && at && edge.odds_at && (
        <p className={cn('mt-1 text-2xs', minutesSince(edge.odds_at, now) >= OLD_MINUTES ? 'text-warning' : 'text-muted-foreground')}>
          {edge.odds === 'fixed'
            ? `${at} 時点のオッズで確定した候補`
            : `${at} 時点のオッズで計算した暫定の候補（発走 ${DECIDE_MINUTES} 分前に確定）`}
        </p>
      )}
      {!open && edge.odds !== 'fixed' && (
        <p className="mt-1 text-2xs text-warning">
          発走 {DECIDE_MINUTES} 分前のオッズの記録が無いため、発走前に選べた候補とは異なります。
        </p>
      )}
    </li>
  );
}

/** 購入候補 1 点。右端に、確定していれば結果を、購入していればその金額を示す。 */
function CandidateRow({
  bet,
  note,
  ev,
  paid,
  bought,
  children,
}: {
  bet: string;
  note?: string;
  ev: number;
  paid: number | null;
  bought: number;
  children: ReactNode;
}) {
  return (
    <li className="grid grid-cols-[2.75rem_minmax(0,1fr)_2.5rem_4.5rem] items-center gap-x-2 py-2">
      <span className="whitespace-nowrap text-sm font-bold">
        {bet}
        {note && <span className="block text-2xs font-normal text-warning">{note}</span>}
      </span>
      <div className="flex min-w-0 items-center gap-2">{children}</div>
      <div className="text-right">
        <div className="text-2xs text-muted-foreground">期待値</div>
        <div className={cn('font-mono text-sm font-bold tabular-nums', !note && 'text-primary')}>
          {formatRatio(ev)}
        </div>
      </div>
      <div className="text-right">
        {paid !== null && (
          <div className={cn('font-mono text-sm tabular-nums', paid > 0 ? 'font-bold text-success' : 'text-muted-foreground')}>
            {paid > 0 ? formatYen(paid) : '不的中'}
          </div>
        )}
        {bought > 0 && <div className="text-2xs text-muted-foreground">{formatYen(bought)}購入</div>}
      </div>
    </li>
  );
}
