import { useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Plus } from 'lucide-react';

import { BetLog, SumColumns } from '@/components/BetLog';
import { BetRecorder, type RecordTarget } from '@/components/BetRecorder';
import { Combo } from '@/components/Combo';
import { EmptyState } from '@/components/EmptyState';
import { RacelessDay } from '@/components/RacelessDay';
import { PageHeader } from '@/components/PageHeader';
import { Cell, Outcome, PickResult } from '@/components/PickList';
import { RaceDayPopover } from '@/components/RaceDayPopover';
import { SectionHeading } from '@/components/SectionHeading';
import { Umaban } from '@/components/Umaban';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useBetList } from '@/hooks/useBetList';
import { useEdgeReport } from '@/hooks/useEdge';
import { useHealth, useIsOwner } from '@/hooks/useHealth';
import { useNow } from '@/hooks/useNow';
import { useRaceDays } from '@/hooks/useRaceDays';
import { racesByDate } from '@/hooks/useRacesByDate';
import { fetchEdgeDay } from '@/lib/api';
import { cn } from '@/lib/cn';
import {
  BET_LABEL,
  BET_ORDER,
  COMBO_LABEL,
  COMBO_ORDER,
  comboPicksOf,
  DECIDE_MINUTES,
  EVE_NOTE,
  isEve,
  picksOf,
  placeRange,
  type Pick,
} from '@/lib/edge';
import { formatOdds, formatPercent, formatRatio, formatYen } from '@/lib/formatters';
import { groupByRace, sumOf } from '@/lib/ledger';
import { clockOf, formatMinutes, jstDate, minutesSince, timeOf } from '@/lib/raceTime';
import { formatDayLabel, raceLabel, splitGrade } from '@/lib/races';
import type { BetRecordOut, EdgeRace, RaceSummary } from '@/types/api';

/** 今日以降の予想は、開いている間も自動で読み直す。 */
const LIVE = { refetchInterval: 60_000, refetchOnWindowFocus: true, staleTime: 0 } as const;
/** これより古いオッズと更新は、購入前に確認するよう知らせる。 */
const OLD_MINUTES = 90;
const SOON_MINUTES = 15;
const IPAT = 'https://www.ipat.jra.go.jp/';

/** 購入 — その日の購入候補を発走順に並べ、購入した馬券を記録する画面。初めは今日を開き、過去の開催日も開ける。 */
export function Buy() {
  const now = useNow();
  const owner = useIsOwner();
  const [params, setParams] = useSearchParams();
  const [target, setTarget] = useState<RecordTarget | null>(null);
  const { today, days, meetDay } = useRaceDays();
  const date = params.get('date') ?? today;
  const select = (value: string) => setParams({ date: value }, { replace: true });

  const live = date >= today ? LIVE : {};
  const racesQuery = useQuery({
    queryKey: ['races', 'by_date', date],
    queryFn: () => racesByDate(date),
    ...live,
  });
  const edgeQuery = useQuery({
    queryKey: ['edge', 'day', date],
    queryFn: () => fetchEdgeDay(date),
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

  const buttons = [...new Set([today, ...days])];
  const edges = new Map((edgeQuery.data?.races ?? []).map((r) => [r.race_id, r]));
  const picks = picksOf(edgeQuery.data?.races ?? []);
  const started = (r: RaceSummary) =>
    r.date < today || (r.post_time != null && timeOf(r.post_time) <= now);
  const withPicks = races.filter(
    (r) => picks.some((p) => p.raceId === r.race_id) || edges.get(r.race_id)?.combos?.length
  );
  const open = withPicks.filter((r) => !started(r));
  const closed = withPicks.filter(started);
  const ahead = races.filter((r) => !started(r));
  const waiting = ahead.filter((r) => {
    const edge = edges.get(r.race_id);
    return !edge || isEve(edge, r.date);
  }).length;
  const loading = racesQuery.isPending || (races.length > 0 && edgeQuery.isPending);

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
        {buttons.length > 1 &&
          buttons.map((d) => (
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
        <RaceDayPopover label="ほかの開催日" value={date} onChange={select} />
      </PageHeader>

      <div className={cn('grid gap-x-10 gap-y-8', owner && 'xl:grid-cols-[minmax(0,1fr)_minmax(0,32rem)]')}>
        <div className="flex min-w-0 flex-col gap-8">
          {loading ? (
            <Skeleton className="h-96 w-full" />
          ) : racesQuery.isError ? (
            <EmptyState message="レースを読み込めませんでした" description="通信の状態を確認してください。" />
          ) : races.length === 0 ? (
            <RacelessDay date={date} onSelect={select} />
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
                        ? EVE_NOTE
                        : '購入候補はありません。'}
                    </p>
                  )}
                  {waiting > 0 && waiting < ahead.length && (
                    <p className="text-2xs text-muted-foreground">
                      オッズ待ち {waiting}レース
                    </p>
                  )}
                  <Record />
                </section>
              )}
              {ahead.length < races.length && (
                <section className="flex flex-col gap-3">
                  <SectionHeading aside={<PickResult races={edgeQuery.data?.races ?? []} />}>発走済み</SectionHeading>
                  {closed.length > 0 ? (
                    <ul className="flex flex-col gap-2">{closed.map(card)}</ul>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {edges.size === 0
                        ? 'オッズの記録がありません。'
                        : '購入候補はありませんでした。'}
                    </p>
                  )}
                </section>
              )}
            </>
          )}
        </div>

        {owner && (
          <section className="flex min-w-0 flex-col gap-3 self-start">
            <SectionHeading
              aside={
                <Button variant="outline" size="sm" onClick={() => setTarget({ date: races.length > 0 ? date : meetDay })}>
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
                この日の記録はありません。
              </p>
            )}
          </section>
        )}
      </div>
      {target && <BetRecorder target={target} onClose={() => setTarget(null)} />}
    </div>
  );
}

/** 過去の検証で、同じ条件と購入額で購入した場合の回収率。 */
function Record() {
  const { data: report } = useEdgeReport();
  if (!report?.bets.win.recent) return null;
  const { bets, combos } = report;
  const rows = [
    { label: '検証の回収率', from: report.first_year, of: BET_ORDER.map((b) => ({ name: BET_LABEL[b], ...bets[b] })) },
    ...(combos
      ? [{ label: '試験中', from: combos.first_year, of: COMBO_ORDER.map((b) => ({ name: COMBO_LABEL[b], ...combos.bets[b] })) }]
      : []),
  ];
  return (
    <dl className="flex flex-col gap-1 text-2xs text-muted-foreground">
      {rows.map(({ label, from, of }) => (
        <div key={label} className="flex flex-wrap gap-x-4 gap-y-1">
          <dt>{label}</dt>
          {[
            { year: from, roi: of.map((x) => x.chosen.roi) },
            { year: report.recent_from, roi: of.map((x) => x.recent.roi) },
          ].map(({ year, roi }) => (
            <dd key={year}>
              {year}年以降 {of.map((x, i) => `${x.name} ${formatPercent(roi[i], 0)}`).join('・')}
            </dd>
          ))}
        </div>
      ))}
    </dl>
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
            stake={p.stake}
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
        {comboPicksOf(edge).map((c) => (
          <CandidateRow
            key={`${c.type} ${c.combo}`}
            bet={c.type}
            note="試験中"
            ev={c.ev}
            stake={c.stake}
            paid={c.paid}
            bought={boughtOf(c.type, c.combo)}
          >
            <div className="min-w-0">
              <Combo type={c.type} combo={c.combo} runners={edge.runners.length} className="flex-wrap" />
              <div className="mt-1 text-2xs text-muted-foreground">想定オッズ {formatOdds(c.price)}倍</div>
            </div>
          </CandidateRow>
        ))}
      </ul>
      {open && at && edge.odds_at && (
        <p className={cn('mt-1 text-2xs', minutesSince(edge.odds_at, now) >= OLD_MINUTES ? 'text-warning' : 'text-muted-foreground')}>
          {edge.odds === 'fixed'
            ? `${at} のオッズで確定`
            : `${at} 時点の暫定（発走 ${DECIDE_MINUTES} 分前に確定）`}
        </p>
      )}
      {!open && edge.odds !== 'fixed' && (
        <p className="mt-1 text-2xs text-warning">
          発走 {DECIDE_MINUTES} 分前のオッズの記録なし
        </p>
      )}
    </li>
  );
}

/** 購入候補 1 点。購入していれば、その金額を加える。 */
function CandidateRow({
  bet,
  note,
  ev,
  stake,
  paid,
  bought,
  children,
}: {
  bet: string;
  note?: string;
  ev: number;
  stake: number;
  paid: number | null;
  bought: number;
  children: ReactNode;
}) {
  return (
    <li className="grid grid-cols-[2.75rem_minmax(0,1fr)_2.5rem_5rem] items-center gap-x-2 py-2">
      <span className="whitespace-nowrap text-sm font-bold">
        {bet}
        {note && <span className="block text-2xs font-normal text-warning">{note}</span>}
      </span>
      <div className="flex min-w-0 items-center gap-2">{children}</div>
      <Cell label="期待値">
        <span className={cn(!note && 'text-primary')}>{formatRatio(ev)}</span>
      </Cell>
      <div className="text-right">
        <Outcome stake={stake} paid={paid} />
        {bought > 0 && <div className="text-2xs text-muted-foreground">記録 {formatYen(bought)}</div>}
      </div>
    </li>
  );
}
