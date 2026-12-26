import { ChevronDown } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { Umaban } from '@/components/Umaban';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useEdgeRace } from '@/hooks/useEdge';
import { cn } from '@/lib/cn';
import { BET_LABEL, BET_ORDER, DECIDE_MINUTES, exampleRunners } from '@/lib/edge';
import { formatCount, formatPercent } from '@/lib/formatters';
import type { EdgeBand, EdgeMethod, EdgeReport, EdgeRunner, EdgeTrioReport } from '@/types/api';

const BETS = BET_ORDER;

/** 計算の例に使うレース。値は API から取るので、再学習すると表の数字も変わる。 */
const EXAMPLE = { raceId: '202609050407', label: '2026年12月13日 阪神7R' };

const METHOD_LABEL: Record<EdgeMethod['method'], string> = {
  favorite: '1番人気を毎レース購入',
  top_pick: 'AI の本命を毎レース購入',
  market_only: '市場の予測のみで期待値を計算',
  win_place: 'AI の予測で期待値を計算',
  full: 'AI の予測で期待値を計算（全券種のオッズを使用）',
};

/** Edge の仕組みの解説。成績を見に来た人の邪魔をしないよう、最初は閉じておく。 */
export function EdgeExplainer({ report }: { report: EdgeReport }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="mt-4">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="inline-flex items-center gap-1.5 rounded-sm text-sm font-medium text-primary hover:underline hover:underline-offset-4 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
      >
        <ChevronDown className={cn('h-4 w-4', open && 'rotate-180')} aria-hidden="true" />
        Edge の仕組み
      </button>
      {open && (
        <div id={id} className="mt-4 flex flex-col gap-10 rounded bg-card p-4 sm:p-6">
          <div className="grid gap-10 xl:grid-cols-[5fr_7fr]">
            <Flow report={report} />
            <Example />
          </div>
          <Views />
          <Methods report={report} />
          <Timing report={report} />
          <Bands bands={report.bands} />
          {report.trio && <TrioReport report={report.trio} />}
        </div>
      )}
    </div>
  );
}

function Flow({ report }: { report: EdgeReport }) {
  const maxOdds = Math.max(...report.bands.win.map((b) => b.high));
  const steps: { title: string; body: ReactNode; exit?: string }[] = [
    {
      title: 'オッズの取得',
      body: '単勝と複勝のオッズを取得します。',
    },
    {
      title: '市場の予測の算出',
      body: 'オッズを、各馬が1着になる確率と3着以内に入る確率に換算します。',
    },
    {
      title: 'AI による補正',
      body: '過去の着順や走破時計、騎手、厩舎、血統、コース適性などを基に、市場の予測を馬ごとに補正します。',
    },
    {
      title: '期待値の計算',
      body: '補正後の確率に、的中した場合の払戻倍率を掛けます。複勝の倍率は、過去の払戻の傾向から推定します。',
    },
    {
      title: '購入候補の決定',
      body: (
        <>
          期待値が単勝で {report.rules.win.toFixed(2)} 以上、複勝で {report.rules.place.toFixed(2)}{' '}
          以上の馬を、発走 {DECIDE_MINUTES} 分前のオッズで購入候補に確定します。
        </>
      ),
      exit: `単勝オッズが ${maxOdds} 倍以上の馬は除外します。`,
    },
  ];
  return (
    <section className="min-w-0">
      <h3 className="text-base font-bold">購入候補を決定する流れ</h3>
      <ol className="mt-4">
        {steps.map((s, i) => (
          <li key={s.title} className="relative flex gap-4 pb-6 last:pb-0">
            {i < steps.length - 1 && (
              <span aria-hidden="true" className="absolute bottom-0 left-3 top-6 w-px bg-border-strong" />
            )}
            <span
              aria-hidden="true"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-turf font-mono text-xs font-bold text-white"
            >
              {i + 1}
            </span>
            <div className="max-w-2xl">
              <h4 className="text-sm font-medium leading-6">{s.title}</h4>
              <p className="mt-1 text-sm text-muted-foreground">{s.body}</p>
              {s.exit && <p className="mt-1 text-sm">{s.exit}</p>}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

const VIEWS = [
  { label: '予測の対象', market: '1着になる確率と、3着以内に入る確率', ai: '市場の予測と同じ' },
  { label: '使用するデータ', market: 'オッズのみ', ai: '過去走・騎手・厩舎・血統・オッズなど122項目' },
  { label: '計算の起点', market: 'オッズ', ai: '市場の予測' },
  { label: '計算の方法', market: '券種ごとのオッズの重みを、過去の着順に最も適合する値に調整する', ai: '200本の決定木で、市場の予測を段階的に補正する' },
];

function Views() {
  return (
    <section className="min-w-0">
      <h3 className="text-base font-bold">市場の予測と AI の予測の違い</h3>
      <Table aria-label="市場の予測と AI の予測の違い" className="mt-3">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-0">
              <span className="sr-only">項目</span>
            </TableHead>
            <TableHead>市場の予測</TableHead>
            <TableHead className="pr-0">AI の予測</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {VIEWS.map((v) => (
            <TableRow key={v.label}>
              <TableCell className="whitespace-nowrap pl-0 align-top text-muted-foreground">{v.label}</TableCell>
              <TableCell className="align-top">{v.market}</TableCell>
              <TableCell className="pr-0 align-top">{v.ai}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

const verdict = (r: EdgeRunner) => (r.pick_win ? '候補' : '見送り');

function Example() {
  const { data } = useEdgeRace(EXAMPLE.raceId);
  if (!data) return null;
  const rows = exampleRunners(data.runners);
  return (
    <section className="min-w-0">
      <h3 className="text-base font-bold">計算の例</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        <Link to={`/race/${EXAMPLE.raceId}`} className="underline underline-offset-2 hover:text-foreground">
          {EXAMPLE.label}
        </Link>
        の単勝
      </p>
      <Table aria-label="単勝の計算の例" className="mt-3 break-keep">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-0">馬</TableHead>
            <TableHead className="hidden sm:table-cell text-right">単勝オッズ<wbr />の逆数の割合</TableHead>
            <TableHead className="text-right">市場の<wbr />予測</TableHead>
            <TableHead className="text-right">AI の<wbr />予測</TableHead>
            <TableHead className="hidden sm:table-cell text-right">オッズ</TableHead>
            <TableHead className="whitespace-nowrap pr-0 text-right sm:pr-3">期待値</TableHead>
            <TableHead className="hidden sm:table-cell">判定</TableHead>
            <TableHead className="hidden sm:table-cell pr-0 text-right">着順</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(({ role, runner: r, share }) => (
            <TableRow key={r.post_position}>
              <TableCell className="pl-0">
                <span className="flex items-center gap-2">
                  <Umaban n={r.post_position} runners={data.runners.length} />
                  <span className="whitespace-nowrap">
                    {r.horse_name}
                    <span className="block text-2xs text-muted-foreground">{role}</span>
                  </span>
                </span>
              </TableCell>
              <TableCell className="cell-num hidden sm:table-cell text-muted-foreground">{formatPercent(share)}</TableCell>
              <TableCell className="cell-num">{formatPercent(r.market_win)}</TableCell>
              <TableCell className="cell-num font-bold">{formatPercent(r.p_win)}</TableCell>
              <TableCell className="cell-num hidden sm:table-cell">{r.win_odds.toFixed(1)}</TableCell>
              <TableCell className={cn('cell-num pr-0 font-bold sm:pr-3', r.pick_win && 'text-primary')}>
                {r.ev_win.toFixed(2)}
                <span className="block text-2xs sm:hidden">{verdict(r)}</span>
              </TableCell>
              <TableCell className={cn('hidden sm:table-cell', r.pick_win ? 'font-bold text-primary' : 'text-muted-foreground')}>
                {verdict(r)}
              </TableCell>
              <TableCell className="cell-num hidden sm:table-cell pr-0">{r.finish_position ?? '—'}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

function Methods({ report }: { report: EdgeReport }) {
  const { methods, main } = report;
  const max = Math.max(1.05, ...BETS.flatMap((b) => methods[b].map((m) => m.roi ?? 0)));
  return (
    <section className="min-w-0">
      <h3 className="text-base font-bold">購入方法ごとの回収率</h3>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
        発走の約 {report.minutes} 分前のオッズで選んだ場合
      </p>
      <div className="mt-4 grid gap-x-10 gap-y-8 lg:grid-cols-2">
        {BETS.map((bet) => (
          <figure key={bet} className="min-w-0">
            <figcaption className="mb-2 text-sm font-bold">
              {BET_LABEL[bet]}
              <span className="ml-2 text-2xs font-normal text-muted-foreground">縦線が 100%</span>
            </figcaption>
            <ul className="flex flex-col gap-3">
              {methods[bet].map((m) => (
                <RoiBar
                  key={m.method}
                  label={`${METHOD_LABEL[m.method]}${m.method === main ? '（採用）' : ''}`}
                  roi={m.roi}
                  ci={m.ci}
                  max={max}
                  tone={m.method === main ? 'bg-primary' : 'bg-muted-foreground/40'}
                  strong={m.method === main}
                />
              ))}
            </ul>
          </figure>
        ))}
      </div>
    </section>
  );
}

/** 回収率の棒。縦線が 100% を示す。 */
function RoiBar({
  label,
  note,
  roi,
  ci,
  max,
  tone,
  strong = false,
}: {
  label: string;
  note?: string;
  roi: number | null;
  ci: [number, number] | null;
  max: number;
  /** 棒の色のクラス。 */
  tone: string;
  strong?: boolean;
}) {
  return (
    <li>
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className={cn(strong && 'font-bold')}>
          {label}
          {note && <span className="ml-2 text-2xs font-normal text-muted-foreground">{note}</span>}
        </span>
        <span className="shrink-0 font-mono tabular-nums">
          {ci && (
            <span className="mr-2 text-2xs text-muted-foreground">
              {formatPercent(ci[0], 0)}〜{formatPercent(ci[1], 0)}
            </span>
          )}
          <span className="font-bold">{formatPercent(roi)}</span>
        </span>
      </div>
      <div className="relative mt-1 h-2.5" aria-hidden="true">
        <span className={cn('block h-full rounded-r-sm', tone)} style={{ width: `${((roi ?? 0) / max) * 100}%` }} />
        <span className="absolute -inset-y-0.5 w-px bg-foreground" style={{ left: `${100 / max}%` }} />
      </div>
    </li>
  );
}

const betsOf = (report: EdgeReport) => report.variants[report.main]!.bets;

/** 計算の例。オッズだけが下がった場合に、期待値がどう変わるかを示す。 */
const DRIFT_EXAMPLE = [
  { when: '購入を判断した時点', odds: 5 },
  { when: '締切後（確定オッズ）', odds: 4 },
];
const DRIFT_EXAMPLE_P = 0.23;

function Timing({ report }: { report: EdgeReport }) {
  const bets = betsOf(report);
  const max = Math.max(1.05, ...BETS.flatMap((b) => bets[b].timing.map((d) => d.roi ?? 0)));
  return (
    <section className="min-w-0">
      <h3 className="text-base font-bold">オッズの変動による影響</h3>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
        払戻は締切後の確定オッズで決まるため、判断した後にオッズが下がると期待値も下がります。
      </p>
      <Table aria-label="オッズが下がった場合の計算の例" className="mt-3 max-w-xl">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-0">単勝の例</TableHead>
            <TableHead className="text-right">AI の予測</TableHead>
            <TableHead className="text-right">オッズ</TableHead>
            <TableHead className="pr-0 text-right">期待値</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {DRIFT_EXAMPLE.map(({ when, odds }) => {
            const ev = DRIFT_EXAMPLE_P * odds;
            return (
              <TableRow key={when}>
                <TableCell className="pl-0">{when}</TableCell>
                <TableCell className="cell-num">{formatPercent(DRIFT_EXAMPLE_P, 0)}</TableCell>
                <TableCell className="cell-num">{odds.toFixed(1)}</TableCell>
                <TableCell className={cn('cell-num pr-0 font-bold', ev >= 1 ? 'text-primary' : 'text-destructive')}>
                  {ev.toFixed(2)}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <h4 className="mt-6 text-sm font-bold">購入候補を選ぶ時点と回収率</h4>
      <div className="mt-3 grid gap-x-10 gap-y-8 lg:grid-cols-2">
        {BETS.map((bet) => (
          <figure key={bet} className="min-w-0">
            <figcaption className="mb-2 text-sm font-bold">
              {BET_LABEL[bet]}
              <span className="ml-2 text-2xs font-normal text-muted-foreground">縦線が 100%</span>
            </figcaption>
            <ul aria-label={`${BET_LABEL[bet]}の購入候補を選ぶ時点と回収率`} className="flex flex-col gap-3">
              {bets[bet].timing.map((d) => {
                const chosen = d.minutes === report.minutes;
                return (
                  <RoiBar
                    key={d.minutes}
                    label={
                      d.minutes === 0
                        ? '確定オッズ（購入には使用できない）'
                        : `発走の約 ${d.minutes} 分前${chosen ? '（採用）' : ''}`
                    }
                    note={`${formatCount(d.bets)}点`}
                    roi={d.roi}
                    ci={d.ci}
                    max={max}
                    tone={chosen ? 'bg-primary' : 'bg-muted-foreground/40'}
                    strong={chosen}
                  />
                );
              })}
            </ul>
          </figure>
        ))}
      </div>
    </section>
  );
}

function Bands({ bands }: { bands: EdgeReport['bands'] }) {
  return (
    <section className="min-w-0">
      <h3 className="text-base font-bold">購入候補になりやすい馬</h3>
      <Table aria-label="単勝オッズごとの購入候補と回収率" className="mt-3">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-0">単勝オッズ</TableHead>
            <TableHead className="hidden sm:table-cell text-right">出走馬</TableHead>
            {BETS.map((b) => [
              <TableHead key={`${b}-n`} className="text-right">
                {BET_LABEL[b]}の候補<wbr />（割合）
              </TableHead>,
              <TableHead key={`${b}-r`} className="text-right last:pr-0">
                {BET_LABEL[b]}の回収率
              </TableHead>,
            ])}
          </TableRow>
        </TableHeader>
        <TableBody>
          {bands.place.map((row, i) => (
            <TableRow key={row.low}>
              <TableCell className="whitespace-nowrap pl-0">
                {row.low === 0 ? `${row.high}倍未満` : `${row.low}〜${row.high}倍`}
              </TableCell>
              <TableCell className="cell-num hidden sm:table-cell text-muted-foreground">{formatCount(row.runners)}</TableCell>
              {BETS.map((b) => (
                <BandCells key={b} band={bands[b][i]} />
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

function BandCells({ band }: { band: EdgeBand }) {
  return (
    <>
      <TableCell className="cell-num">
        {formatCount(band.bets)}
        <span className="block text-2xs text-muted-foreground sm:ml-1 sm:inline">
          ({formatPercent(band.runners ? band.bets / band.runners : 0)})
        </span>
      </TableCell>
      <TableCell className="cell-num font-bold last:pr-0">
        {band.roi == null ? '—' : formatPercent(band.roi, 0)}
      </TableCell>
    </>
  );
}

/** 三連複の成績。条件を決めた後の年の値も並べ、優位と言えるだけの根拠がまだ無いことを示す。 */
function TrioReport({ report }: { report: EdgeTrioReport }) {
  const rows = [
    { label: `${report.first_year}年以降`, ...report.chosen },
    { label: `${report.later_from}年以降のみ`, ...report.later },
    ...report.drift
      .filter((d) => d.sigma >= 0.1)
      .map((d) => ({ label: `オッズが ±${Math.round(d.sigma * 100)}% 程度変動`, ...d })),
  ];
  return (
    <section className="min-w-0 max-w-3xl">
      <h3 className="text-base font-bold">三連複（試験中）</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        締切後の確定オッズで計算（オッズ {report.max_odds} 倍未満、期待値 {report.rule.toFixed(2)} 以上）
      </p>
      <Table aria-label="三連複の成績" className="mt-3">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-0">期間・条件</TableHead>
            <TableHead className="text-right">点数</TableHead>
            <TableHead className="hidden text-right sm:table-cell">的中率</TableHead>
            <TableHead className="text-right">回収率</TableHead>
            <TableHead className="pr-0 text-right">95% 区間</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.label}>
              <TableCell className="pl-0">{r.label}</TableCell>
              <TableCell className="cell-num">{formatCount(r.bets)}</TableCell>
              <TableCell className="cell-num hidden sm:table-cell">{formatPercent(r.hit_rate)}</TableCell>
              <TableCell className={cn('cell-num font-bold', (r.roi ?? 0) >= 1 ? 'text-primary' : 'text-destructive')}>{formatPercent(r.roi)}</TableCell>
              <TableCell className="cell-num pr-0 text-muted-foreground">
                {r.ci ? `${formatPercent(r.ci[0], 0)}〜${formatPercent(r.ci[1], 0)}` : '—'}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}
