import { useMemo, useState } from 'react';
import { Check, Minus, Plus } from 'lucide-react';

import { Umaban } from '@/components/Umaban';
import { Button } from '@/components/ui/button';
import { Chip, Segmented } from '@/components/ui/chip';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useBetList } from '@/hooks/useBetList';
import { useCreateBetsBulk } from '@/hooks/useCreateBetsBulk';
import { useEdgeDay } from '@/hooks/useEdge';
import { useRaceDetail } from '@/hooks/useRaceDetail';
import { useRacesByDate } from '@/hooks/useRacesByDate';
import {
  columnsOf,
  combosOf,
  hintOf,
  METHOD_LABEL,
  methodsOf,
  pickedOf,
  selectionOf,
  SLIP_TYPES,
  withColumn,
  withMethod,
  type Slip,
  type SlipType,
} from '@/lib/betSlip';
import { cn } from '@/lib/cn';
import { candidatesOf, type Candidate } from '@/lib/edge';
import { formatCount, formatOdds, formatRatio, formatYen } from '@/lib/formatters';
import { formatDayLabel, groupByCourse, raceNumber, splitGrade } from '@/lib/races';
import type { BetPoint, BetRecordOut, EntrySummary, RaceSummary } from '@/types/api';

export interface RecordTarget {
  date: string;
  raceId?: string;
  /** 選んだ状態で開く、`raceId` のレースの購入候補。 */
  candidates?: Candidate[];
}

type Stakes = Partial<Record<SlipType, number>>;
type TabKey = 'single' | Exclude<SlipType, '単勝' | '複勝'>;

const UNIT = 100;
/** API が 1 回で受け付ける点数。 */
const MAX_POINTS = 1000;
const FOCUS = 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary';

const TABS: { key: TabKey; label: string; types: SlipType[] }[] = [
  { key: 'single', label: '単勝・複勝', types: ['単勝', '複勝'] },
  ...SLIP_TYPES.slice(2).map((type) => ({ key: type as TabKey, label: type, types: [type as SlipType] })),
];

const labelOf = (race: RaceSummary) => `${race.course}${raceNumber(race.race_id) ?? ''}R`;
const keyOf = (type: string, combo: string) => `${type} ${combo}`;

/**
 * 購入した馬券の記録。
 *
 * 1 レースで購入した馬券は、券種が違っていても 1 回で記録する。続けて次のレースに移れるので、
 * レースの後にまとめて記録するときも、開き直さずに済む。
 */
export function BetRecorder({ target, onClose }: { target: RecordTarget; onClose: () => void }) {
  const [date, setDate] = useState(target.date);
  const [raceId, setRaceId] = useState(target.raceId ?? null);
  // 1 点の金額は、レースを移っても前の値を引き継ぐ
  const [stakes, setStakes] = useState<Stakes>({});

  const racesQuery = useRacesByDate(date);
  const edgeQuery = useEdgeDay(date);
  const betsQuery = useBetList();
  const races = useMemo(() => racesQuery.data?.races ?? [], [racesQuery.data]);
  const race = races.find((r) => r.race_id === raceId) ?? races[0];
  const next = race ? races[races.indexOf(race) + 1] : undefined;
  const bets = betsQuery.data?.items ?? [];
  const recorded = new Set(bets.map((b) => b.race_id));
  const candidates = new Map((edgeQuery.data?.races ?? []).map((r) => [r.race_id, candidatesOf(r)]));
  // その日の予想の読み込みを待たずに、渡された候補を選んだ状態で開く
  if (target.raceId && target.candidates && !candidates.has(target.raceId)) {
    candidates.set(target.raceId, target.candidates);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        // 開いた直後に日付の欄へフォーカスが移ると、スマホで日付の選択が開く
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="left-0 top-0 flex h-dvh max-w-none translate-x-0 translate-y-0 flex-col gap-0 border-0 p-0 sm:left-1/2 sm:top-1/2 sm:h-[min(56rem,92dvh)] sm:max-w-3xl sm:-translate-x-1/2 sm:-translate-y-1/2 sm:border"
      >
        <div className="flex flex-col gap-3 border-b border-border px-4 pb-3 pt-4 sm:px-6">
          <div className="flex items-center gap-3 pr-8">
            <DialogTitle className="text-base">購入を記録</DialogTitle>
            <Input
              type="date"
              aria-label="開催日"
              value={date}
              onChange={(e) => {
                if (!e.target.value) return;
                setDate(e.target.value);
                setRaceId(null);
              }}
              // 16px 未満にすると、iPhone で入力時に画面が拡大される
              className="ml-auto w-40 text-base"
            />
          </div>
          <DialogDescription className="sr-only">
            レースと馬を選び、購入した馬券をまとめて記録します。
          </DialogDescription>
          <RaceGrid races={races} current={race?.race_id} recorded={recorded} candidates={candidates} onSelect={setRaceId} />
        </div>
        {race ? (
          <RaceForm
            key={race.race_id}
            race={race}
            next={next}
            candidates={candidates.get(race.race_id) ?? []}
            preselect={(race.race_id === target.raceId && target.candidates) || []}
            bets={bets.filter((b) => b.race_id === race.race_id)}
            stakes={stakes}
            setStakes={setStakes}
            onDone={(more) => (more && next ? setRaceId(next.race_id) : onClose())}
          />
        ) : racesQuery.isPending ? (
          <Skeleton className="m-6 h-64" />
        ) : (
          <p className="p-6 text-sm text-muted-foreground">
            {racesQuery.isError
              ? 'レースを読み込めませんでした。通信の状態を確認してください。'
              : `${formatDayLabel(date)} の出馬表はありません。開催日を選んでください。`}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RaceGrid({
  races,
  current,
  recorded,
  candidates,
  onSelect,
}: {
  races: RaceSummary[];
  current: string | undefined;
  recorded: Set<string>;
  candidates: Map<string, Candidate[]>;
  onSelect: (raceId: string) => void;
}) {
  if (races.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      {groupByCourse(races).map((section) => (
        <div key={section.course} role="group" aria-label={section.course} className="grid grid-cols-[2rem_minmax(0,1fr)] items-center gap-2">
          <span className="text-xs text-muted-foreground">{section.course}</span>
          <div className="grid grid-cols-12 gap-0.5">
            {section.races.map((r) => {
              const on = r.race_id === current;
              const done = recorded.has(r.race_id);
              const pick = (candidates.get(r.race_id) ?? []).length > 0;
              return (
                <button
                  key={r.race_id}
                  type="button"
                  aria-pressed={on}
                  aria-label={`${labelOf(r)}${pick ? '、購入候補あり' : ''}${done ? '、記録済み' : ''}`}
                  onClick={() => onSelect(r.race_id)}
                  className={cn(
                    'flex h-9 flex-col items-center justify-center rounded-sm font-mono text-sm tabular-nums transition-colors',
                    FOCUS,
                    on
                      ? 'bg-foreground font-bold text-background'
                      : cn('hover:bg-card-elevated', pick ? 'bg-primary/15 font-bold text-primary' : 'bg-card')
                  )}
                >
                  <span className="leading-none">{raceNumber(r.race_id)}</span>
                  <span
                    aria-hidden="true"
                    className={cn('mt-1 h-1 w-1 rounded-full', done && (on ? 'bg-background' : 'bg-foreground'))}
                  />
                </button>
              );
            })}
          </div>
        </div>
      ))}
      <p className="text-2xs text-muted-foreground">緑は購入候補のあるレース、点は記録済みのレースです。</p>
    </div>
  );
}

function RaceForm({
  race,
  next,
  candidates,
  preselect,
  bets,
  stakes,
  setStakes,
  onDone,
}: {
  race: RaceSummary;
  next: RaceSummary | undefined;
  candidates: Candidate[];
  /** 選んだ状態で開く購入候補。 */
  preselect: Candidate[];
  bets: BetRecordOut[];
  stakes: Stakes;
  setStakes: (update: (now: Stakes) => Stakes) => void;
  /** `more` なら、続けて次のレースを記録する。 */
  onDone: (more: boolean) => void;
}) {
  const detail = useRaceDetail(race.race_id);
  const create = useCreateBetsBulk();
  const [tab, setTab] = useState<TabKey>('single');
  const bought = new Set(bets.map((b) => keyOf(b.bet_type, b.combo)));
  const open = preselect.filter((c) => !bought.has(keyOf(c.type, c.combo)));
  const [slip, setSlip] = useState<Slip>(() =>
    open.reduce<Slip>((s, c) => (c.type === '三連複' ? s : toggleHorse(s, c.type, 0, Number(c.combo))), {})
  );
  // 三連複の購入候補は 1 組ずつ選ぶもので、列の選択では表せない
  const [trio, setTrio] = useState<string[]>(() => open.filter((c) => c.type === '三連複').map((c) => c.combo));

  const lines = SLIP_TYPES.map((type) => ({
    type,
    combos: [...new Set([...combosOf(slip, type), ...(type === '三連複' ? trio : [])])],
    stake: stakes[type] ?? UNIT,
  })).filter((l) => l.combos.length > 0);
  const points = lines.reduce((n, l) => n + l.combos.length, 0);
  const total = lines.reduce((n, l) => n + l.combos.length * l.stake, 0);
  const pointsOf = (types: SlipType[]) =>
    lines.filter((l) => types.includes(l.type)).reduce((n, l) => n + l.combos.length, 0);

  const has = (c: Candidate) =>
    c.type === '三連複' ? trio.includes(c.combo) : pickedOf(slip, c.type)[0].includes(Number(c.combo));
  const toggleCandidate = (c: Candidate) =>
    c.type === '三連複'
      ? setTrio((now) => (now.includes(c.combo) ? now.filter((x) => x !== c.combo) : [...now, c.combo]))
      : setSlip((now) => toggleHorse(now, c.type as SlipType, 0, Number(c.combo)));

  function clear(type: SlipType) {
    setSlip((now) => ({ ...now, [type]: undefined }));
    if (type === '三連複') setTrio([]);
  }

  function submit(more: boolean) {
    const known = new Set(candidates.map((c) => keyOf(c.type, c.combo)));
    create.mutate(
      {
        race_id: race.race_id,
        points: lines.flatMap(({ type, combos, stake }) =>
          combos.map((combo): BetPoint => ({
            bet_type: type,
            combo,
            stake,
            source: known.has(keyOf(type, combo)) ? 'recommendation' : 'manual',
          }))
        ),
      },
      { onSuccess: () => onDone(more) }
    );
  }

  const { types } = TABS.find((t) => t.key === tab)!;
  const horses = [...(detail.data?.entries ?? [])]
    .filter((e): e is Horse => e.post_position != null)
    .sort((a, b) => a.post_position - b.post_position);
  const { label } = splitGrade(race.name ?? '', race.race_class ?? '');

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3 sm:px-6">
        <h3 className="text-sm font-bold">
          {labelOf(race)} <span className="font-normal text-muted-foreground">{label}</span>
        </h3>
        {bets.length > 0 && (
          <p className="text-2xs text-muted-foreground">
            記録済み: {bets.slice(0, 8).map((b) => `${b.bet_type} ${b.combo}`).join('、')}
            {bets.length > 8 && ` ほか${bets.length - 8}点`}
          </p>
        )}
        {candidates.length > 0 && (
          <div role="group" aria-label="購入候補" className="flex flex-wrap items-center gap-1">
            <span className="mr-1 text-2xs text-muted-foreground">購入候補</span>
            {candidates.map((c) => (
              <Chip key={keyOf(c.type, c.combo)} on={has(c)} onClick={() => toggleCandidate(c)}>
                {keyOf(c.type, c.combo)}
                <span className="ml-1 font-normal">期待値 {formatRatio(c.ev)}</span>
              </Chip>
            ))}
          </div>
        )}
        <div role="group" aria-label="券種" className="-mx-4 flex shrink-0 gap-1 overflow-x-auto px-4 py-1 sm:mx-0 sm:px-0">
          {TABS.map((t) => {
            const n = pointsOf(t.types);
            return (
              <Chip key={t.key} on={tab === t.key} className="shrink-0 px-3" onClick={() => setTab(t.key)}>
                {t.label}
                {n > 0 && <span className="ml-1 font-mono">{n}点</span>}
              </Chip>
            );
          })}
        </div>
        {types.length === 1 && (
          <Segmented
            label="買い方"
            className="shrink-0 self-start"
            options={methodsOf(types[0]).map((value) => ({ value, label: METHOD_LABEL[value] }))}
            value={selectionOf(slip, types[0]).method}
            onChange={(m) => setSlip((now) => withMethod(now, types[0], m))}
          />
        )}
        {detail.isPending ? (
          <Skeleton className="h-96 w-full shrink-0" />
        ) : horses.length === 0 ? (
          <p className="text-sm text-muted-foreground">枠順がまだ決まっていないため、馬番を選べません。</p>
        ) : (
          <HorseTable horses={horses} types={types} slip={slip} setSlip={setSlip} candidates={candidates} />
        )}
        {types.map((t) => hintOf(slip, t)).filter(Boolean).map((hint) => (
          <p key={hint} className="text-xs text-warning">{hint}</p>
        ))}
      </div>

      <div className="flex flex-col gap-3 border-t border-border-strong bg-background px-4 py-3 sm:px-6">
        {lines.length > 0 && (
          <ul aria-label="記録する馬券" className="flex max-h-44 flex-col gap-2 overflow-y-auto">
            {lines.map(({ type, combos, stake }) => (
              <li key={type} className="grid grid-cols-[3rem_minmax(0,1fr)_auto_auto] items-center gap-x-2">
                <span className="text-sm font-bold">{type}</span>
                <span className="truncate text-xs text-muted-foreground" title={combos.join('、')}>
                  {combos.length <= 3 ? combos.join('、') : `${formatCount(combos.length)}点`}
                </span>
                <Stake
                  label={`${type}の1点の金額`}
                  value={stake}
                  onChange={(value) => setStakes((now) => ({ ...now, [type]: value }))}
                />
                <Button variant="ghost" size="sm" className="px-2" aria-label={`${type}を取り消す`} onClick={() => clear(type)}>
                  取消
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <p className={cn('mr-auto text-sm', points > MAX_POINTS && 'text-destructive')} aria-live="polite">
            {points > MAX_POINTS ? (
              `1 回に記録できるのは ${formatCount(MAX_POINTS)}点までです`
            ) : (
              <>
                {formatCount(points)}点{' '}
                <span className="font-mono text-base font-bold tabular-nums">{formatYen(total)}</span>
              </>
            )}
          </p>
          {next && (
            <Button
              variant="outline"
              className="h-10"
              disabled={points === 0 || points > MAX_POINTS || create.isPending}
              onClick={() => submit(true)}
            >
              記録して {labelOf(next)} へ
            </Button>
          )}
          <Button
            className="h-10"
            disabled={points === 0 || points > MAX_POINTS || create.isPending}
            onClick={() => submit(false)}
          >
            記録する
          </Button>
        </div>
      </div>
    </>
  );
}

type Horse = EntrySummary & { post_position: number };

function toggleHorse(slip: Slip, type: SlipType, column: number, no: number): Slip {
  const now = pickedOf(slip, type)[column];
  return withColumn(slip, type, column, now.includes(no) ? now.filter((n) => n !== no) : [...now, no]);
}

/** 馬を行、着順などを列にした表。単勝と複勝は、券種を列にする。 */
function HorseTable({
  horses,
  types,
  slip,
  setSlip,
  candidates,
}: {
  horses: Horse[];
  types: SlipType[];
  slip: Slip;
  setSlip: (update: (now: Slip) => Slip) => void;
  candidates: Candidate[];
}) {
  const columns = types.flatMap((type) =>
    columnsOf(type, selectionOf(slip, type).method).map((label, index) => ({
      type,
      index,
      label,
      picked: pickedOf(slip, type)[index],
    }))
  );
  const all = horses.map((h) => h.post_position);
  const grid = { gridTemplateColumns: `1.5rem minmax(0,1fr) repeat(${columns.length}, 3rem)` };
  return (
    <div role="table" aria-label="馬の選択" className="shrink-0">
      <div role="row" className="grid items-end gap-x-2 border-b border-border-strong pb-1" style={grid}>
        <span role="columnheader" className="col-span-2 text-2xs text-muted-foreground">
          馬
        </span>
        {columns.map((c) => {
          const full = c.picked.length === all.length;
          return (
            <span key={`${c.type}${c.index}`} role="columnheader" className="text-center text-2xs">
              {c.label}
              <button
                type="button"
                aria-label={`${c.label}の馬を${full ? 'すべて外す' : 'すべて選ぶ'}`}
                onClick={() => setSlip((now) => withColumn(now, c.type, c.index, full ? [] : all))}
                className={cn('mx-auto mt-1 block rounded-sm px-2 text-muted-foreground underline underline-offset-2 hover:text-foreground', FOCUS)}
              >
                {full ? '解除' : '全頭'}
              </button>
            </span>
          );
        })}
      </div>
      {horses.map((h) => {
        const no = h.post_position;
        const picks = candidates.filter((c) => c.combo === String(no));
        return (
          <div key={no} role="row" className="grid items-center gap-x-2 border-b border-border py-1" style={grid}>
            <Umaban n={no} runners={horses.length} />
            <span role="rowheader" className="min-w-0">
              <span className="block truncate text-sm">{h.horse_name}</span>
              <span className="block truncate text-2xs text-muted-foreground">
                {h.odds_win != null && `単勝 ${formatOdds(h.odds_win)}倍`}
                {picks.length > 0 && (
                  <span className="ml-2 font-bold text-primary">候補（{picks.map((c) => c.type).join('・')}）</span>
                )}
              </span>
            </span>
            {columns.map((c) => {
              const on = c.picked.includes(no);
              return (
                <span key={`${c.type}${c.index}`} role="cell">
                  <button
                    type="button"
                    aria-pressed={on}
                    aria-label={`${no}番 ${h.horse_name ?? ''} ${c.label}`}
                    onClick={() => setSlip((now) => toggleHorse(now, c.type, c.index, no))}
                    className={cn(
                      'flex h-10 w-full items-center justify-center rounded-sm border transition-colors',
                      FOCUS,
                      on
                        ? 'border-foreground bg-foreground text-background'
                        : 'border-border bg-card hover:border-border-strong'
                    )}
                  >
                    {on && <Check className="h-4 w-4" aria-hidden="true" />}
                  </button>
                </span>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

/** 1 点の金額。入力の途中では値を直さず、欄を離れたときに 100 円単位にそろえる。 */
function Stake({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const set = (x: number) => onChange(Math.max(UNIT, Math.round(x / UNIT) * UNIT));
  return (
    <span className="flex items-center">
      <Button variant="outline" size="icon" className="rounded-r-none" aria-label={`${label}を減らす`} disabled={value <= UNIT} onClick={() => set(value - UNIT)}>
        <Minus className="h-3.5 w-3.5" />
      </Button>
      <Input
        aria-label={label}
        inputMode="numeric"
        value={draft ?? String(value)}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, ''))}
        onBlur={() => {
          if (draft) set(Number(draft));
          setDraft(null);
        }}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        // 16px 未満にすると、iPhone で入力時に画面が拡大される
        className="w-16 rounded-none border-x-0 border-border-strong px-1 text-center font-mono text-base tabular-nums"
      />
      <Button variant="outline" size="icon" className="rounded-l-none" aria-label={`${label}を増やす`} onClick={() => set(value + UNIT)}>
        <Plus className="h-3.5 w-3.5" />
      </Button>
      <span className="ml-1 text-xs">円</span>
    </span>
  );
}
