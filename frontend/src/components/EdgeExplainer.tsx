import { ChevronDown } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { SectionHeading } from '@/components/SectionHeading';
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
import { BET_LABEL, BET_ORDER, COMBO_LABEL, COMBO_ORDER, DECIDE_MINUTES, exampleRunners, viewOf } from '@/lib/edge';
import { formatCount, formatPercent, formatYen } from '@/lib/formatters';
import type { EdgeBand, EdgeMethod, EdgeReport, EdgeRunner } from '@/types/api';

const BETS = BET_ORDER;

/** 計算の例に使うレース。値は API から取るので、再学習すると表の数字も変わる。 */
const EXAMPLE = { raceId: '202609050407', label: '2026年12月13日 阪神7R' };

const METHOD_LABEL: Record<EdgeMethod['method'], string> = {
  favorite: '1番人気を毎レース購入',
  top_pick: 'AI の本命を毎レース購入',
  flat: '期待値で選択（1点 100円）',
  first: '期待値で選択し、購入額を配分（オッズの推移を除く）',
  value: '期待値で選択し、購入額を配分',
};
/** 採用している方法。 */
const ADOPTED = 'value';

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
        className="focus-ring inline-flex touch:min-h-11 items-center gap-2 rounded-sm text-sm font-bold text-primary hover:underline hover:underline-offset-4"
      >
        <ChevronDown className={cn('h-4 w-4 transition-transform', open && 'rotate-180')} aria-hidden="true" />
        Edge の仕組み
      </button>
      {open && (
        <div id={id} className="mt-4 flex flex-col gap-10 rounded-sm bg-card p-4 sm:p-6">
          <div className="grid gap-10 xl:grid-cols-[5fr_7fr]">
            <Flow report={report} />
            <Example />
          </div>
          <Views features={report.features} />
          <Methods report={report} />
          <Calibration report={report} />
          <Moves report={report} />
          <Bands bands={report.bands} />
          {report.combos && <Combos report={report} combos={report.combos} />}
        </div>
      )}
    </div>
  );
}

function Flow({ report }: { report: EdgeReport }) {
  const { bank, cap, unit } = report.staking;
  const steps: { title: string; body: ReactNode; exit?: string }[] = [
    {
      title: '情報の取得',
      body: `過去走、調教、血統などの情報と、発走 ${DECIDE_MINUTES} 分前までの単勝・複勝のオッズの推移を取得します。`,
    },
    {
      title: '馬の評価',
      body: '過去の成績、調教、騎手、血統、コース適性などを基に、オッズに対してどの程度割安かを馬ごとに求めます。',
    },
    {
      title: 'オッズの推移による補正',
      body: '前日からのオッズの変動と売れ行きを基に、割安さを補正します。',
    },
    {
      title: '期待値の計算',
      body: '100円の購入に対する払戻の見込みを、倍率で表します。締切までに予想されるオッズの変動も含みます。',
    },
    {
      title: '購入額の決定',
      body: (
        <>
          発走 {DECIDE_MINUTES} 分前のオッズで計算し、期待値が {report.rules.win.toFixed(2)} を上回る馬に配分します。
          <span className="my-2 block text-foreground">
            購入額 = 基準額 {formatYen(bank)} ×（期待値 − 1）÷（オッズ − 1）
          </span>
          {formatYen(unit)}単位に四捨五入し、1点の上限は {formatYen(bank * cap)}とします。
        </>
      ),
      exit: `${formatYen(unit)}以上になった馬が、購入候補です。`,
    },
  ];
  return (
    <section className="min-w-0">
      <SectionHeading level={3}>購入候補を決定する流れ</SectionHeading>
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
              <h4 className="text-xs font-bold leading-6">{s.title}</h4>
              <p className="mt-1 text-sm text-muted-foreground">{s.body}</p>
              {s.exit && <p className="mt-1 text-sm">{s.exit}</p>}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

const viewsOf = (features: number) => [
  { label: '予測の対象', market: '1着になる確率と、3着以内に入る確率', ai: '市場の予測と同じ' },
  { label: '使用するデータ', market: 'オッズのみ', ai: `過去走・騎手・調教・血統・オッズの推移など${features}項目` },
  { label: '計算の方法', market: 'オッズの逆数を、合計が的中する馬の数になるように換算する', ai: '期待値を、オッズで割る' },
  { label: '学習の目標', market: '学習しない', ai: '過去のレースの払戻' },
];

function Views({ features }: { features: number }) {
  return (
    <section className="min-w-0">
      <SectionHeading level={3}>市場の予測と AI の予測の違い</SectionHeading>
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
          {viewsOf(features).map((v) => (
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

const verdict = (r: EdgeRunner) => (r.pick_win ? formatYen(viewOf(r, 'win').stake) : '見送り');

function Example() {
  const { data } = useEdgeRace(EXAMPLE.raceId);
  if (!data) return null;
  const rows = exampleRunners(data.runners);
  return (
    <section className="min-w-0">
      <SectionHeading level={3}>計算の例</SectionHeading>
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
            <TableHead className="text-right">市場の<wbr />予測</TableHead>
            <TableHead className="text-right">AI の<wbr />予測</TableHead>
            <TableHead className="hidden sm:table-cell text-right">オッズ</TableHead>
            <TableHead className="whitespace-nowrap pr-0 text-right sm:pr-3">期待値</TableHead>
            <TableHead className="hidden sm:table-cell text-right">購入額</TableHead>
            <TableHead className="hidden sm:table-cell pr-0 text-right">着順</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(({ role, runner: r }) => (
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
              <TableCell className="cell-num">{formatPercent(r.market_win)}</TableCell>
              <TableCell className="cell-num font-bold">{formatPercent(r.p_win)}</TableCell>
              <TableCell className="cell-num hidden sm:table-cell">{r.win_odds.toFixed(1)}</TableCell>
              <TableCell className={cn('cell-num pr-0 font-bold sm:pr-3', r.pick_win && 'text-primary')}>
                {r.ev_win.toFixed(2)}
                <span className="block text-2xs sm:hidden">{verdict(r)}</span>
              </TableCell>
              <TableCell className={cn('cell-num hidden sm:table-cell', r.pick_win ? 'font-bold text-primary' : 'text-muted-foreground')}>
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
  const { methods } = report;
  const max = Math.max(1.05, ...BETS.flatMap((b) => methods[b].map((m) => m.roi ?? 0)));
  return (
    <section className="min-w-0">
      <SectionHeading level={3}>購入方法ごとの回収率</SectionHeading>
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
                  label={`${METHOD_LABEL[m.method]}${m.method === ADOPTED ? '（採用）' : ''}`}
                  bets={m.bets}
                  roi={m.roi}
                  ci={m.ci}
                  max={max}
                  tone={m.method === ADOPTED ? 'bg-primary' : 'bg-muted-foreground/40'}
                  strong={m.method === ADOPTED}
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
  bets,
  roi,
  ci,
  max,
  tone,
  strong = false,
}: {
  label: string;
  /** 購入した点数。点数が少ないほど回収率は高くなりやすいため、並べて示す。 */
  bets: number;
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
          <span className="ml-2 inline-block text-2xs font-normal tabular-nums text-muted-foreground">
            {formatCount(bets)}点
          </span>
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
      <div className="relative mt-1 h-2" aria-hidden="true">
        <span className={cn('block h-full rounded-r-sm', tone)} style={{ width: `${((roi ?? 0) / max) * 100}%` }} />
        <span className="absolute -inset-y-0.5 w-px bg-foreground" style={{ left: `${100 / max}%` }} />
      </div>
    </li>
  );
}

const rangeOf = (c: { low: number; high: number }) =>
  c.low === 0 ? `${c.high.toFixed(1)} 未満` : c.high >= 10 ? `${c.low.toFixed(1)} 以上` : `${c.low.toFixed(1)}〜${c.high.toFixed(1)}`;

/** 期待値の見込みが、実際の回収率と合っているか。 */
function Calibration({ report }: { report: EdgeReport }) {
  return (
    <section className="min-w-0">
      <SectionHeading level={3}>期待値と実際の回収率</SectionHeading>
      <div className="mt-3 grid gap-x-10 gap-y-8 lg:grid-cols-2">
        {BETS.map((bet) => (
          <Table key={bet} aria-label={`${BET_LABEL[bet]}の期待値と回収率`}>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-0">{BET_LABEL[bet]}の期待値</TableHead>
                <TableHead className="text-right">頭数</TableHead>
                <TableHead className="text-right">見込み</TableHead>
                <TableHead className="text-right">回収率</TableHead>
                <TableHead className="hidden pr-0 text-right sm:table-cell">95% 区間</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.calibration[bet].map((c) => (
                <TableRow key={c.low}>
                  <TableCell className="whitespace-nowrap pl-0">{rangeOf(c)}</TableCell>
                  <TableCell className="cell-num text-muted-foreground">{formatCount(c.bets)}</TableCell>
                  <TableCell className="cell-num">{formatPercent(c.expected)}</TableCell>
                  <TableCell className="cell-num font-bold">{formatPercent(c.roi)}</TableCell>
                  <TableCell className="cell-num hidden pr-0 text-muted-foreground sm:table-cell">
                    {c.ci ? `${formatPercent(c.ci[0], 0)}〜${formatPercent(c.ci[1], 0)}` : '—'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ))}
      </div>
    </section>
  );
}

const change = (ratio: number | null) =>
  ratio == null ? '—' : `${ratio >= 1 ? '+' : '−'}${formatPercent(Math.abs(ratio - 1))}`;

/** 判断した後に、オッズがどれだけ動くか。 */
function Moves({ report }: { report: EdgeReport }) {
  return (
    <section className="min-w-0 max-w-3xl">
      <SectionHeading level={3}>オッズの変動による影響</SectionHeading>
      <p className="mt-1 text-sm text-muted-foreground">
        払戻は締切後の確定オッズで決まります。購入候補は割安な馬のため、判断した後のオッズがほかの馬より低くなる傾向があります。
      </p>
      <Table aria-label="判断した後のオッズの変動" className="mt-3 break-keep">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-0">発走{DECIDE_MINUTES}分前から<wbr />確定まで</TableHead>
            <TableHead className="text-right">購入候補の<wbr />平均</TableHead>
            <TableHead className="text-right">全体の<wbr />平均</TableHead>
            <TableHead className="pr-0 text-right">変動の<wbr />幅</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {BETS.map((bet) => {
            const { picks, all, spread } = report.bets[bet].moved;
            return (
              <TableRow key={bet}>
                <TableCell className="pl-0">{bet === 'win' ? '単勝オッズ' : <>複勝オッズの<wbr />下限</>}</TableCell>
                <TableCell className="cell-num font-bold">{change(picks)}</TableCell>
                <TableCell className="cell-num">{change(all)}</TableCell>
                <TableCell className="cell-num pr-0">±{formatPercent(spread, 0)}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </section>
  );
}

function Bands({ bands }: { bands: EdgeReport['bands'] }) {
  return (
    <section className="min-w-0">
      <SectionHeading level={3}>購入候補になりやすい馬</SectionHeading>
      <Table aria-label="単勝オッズごとの購入候補と回収率" className="mt-3 break-keep">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-0">単勝<wbr />オッズ</TableHead>
            <TableHead className="hidden sm:table-cell text-right">出走馬</TableHead>
            {BETS.map((b) => [
              <TableHead key={`${b}-n`} className="text-right">
                {BET_LABEL[b]}の<wbr />候補<wbr />（割合）
              </TableHead>,
              <TableHead key={`${b}-r`} className="text-right last:pr-0">
                {BET_LABEL[b]}の<wbr />回収率
              </TableHead>,
            ])}
          </TableRow>
        </TableHeader>
        <TableBody>
          {bands.place.map((row, i) => (
            <TableRow key={row.low}>
              <TableCell className="whitespace-nowrap pl-0">
                {row.low === 0 ? `${row.high}倍未満` : row.high >= 1000 ? `${row.low}倍以上` : `${row.low}〜${row.high}倍`}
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

/** 連系の選び方と成績。近年の値も並べる。 */
function Combos({ report, combos }: { report: EdgeReport; combos: NonNullable<EdgeReport['combos']> }) {
  const roi = (value: number | null) => (
    <span className={cn('font-bold', (value ?? 0) >= 1 ? 'text-primary' : 'text-destructive')}>{formatPercent(value)}</span>
  );
  return (
    <section className="min-w-0 max-w-4xl">
      <SectionHeading level={3}>連系</SectionHeading>
      <p className="mt-1 text-sm text-muted-foreground">
        どの券種も、含まれる馬の単勝・複勝の期待値と支持率から組の期待値を計算し、2頭ごとの馬連の売れ方で補正します。購入額の決め方は単勝・複勝と同じです。
      </p>
      <Table aria-label="連系の成績" className="mt-3 break-keep">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-0">券種</TableHead>
            <TableHead className="hidden text-right sm:table-cell">点数</TableHead>
            <TableHead className="hidden text-right sm:table-cell">的中率</TableHead>
            <TableHead className="text-right">回収率<wbr />（{combos.first_year}年以降）</TableHead>
            <TableHead className="hidden text-right sm:table-cell">95% 区間</TableHead>
            <TableHead className="text-right">{report.later_from}年<wbr />以降</TableHead>
            <TableHead className="pr-0 text-right">{report.recent_from}年<wbr />以降</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {COMBO_ORDER.map((bet) => {
            const { chosen, later, recent } = combos.bets[bet];
            return (
              <TableRow key={bet}>
                <TableCell className="pl-0">{COMBO_LABEL[bet]}</TableCell>
                <TableCell className="cell-num hidden sm:table-cell">{formatCount(chosen.bets)}</TableCell>
                <TableCell className="cell-num hidden sm:table-cell">{formatPercent(chosen.hit_rate)}</TableCell>
                <TableCell className="cell-num">{roi(chosen.roi)}</TableCell>
                <TableCell className="cell-num hidden whitespace-nowrap text-muted-foreground sm:table-cell">
                  {chosen.ci ? `${formatPercent(chosen.ci[0], 0)}〜${formatPercent(chosen.ci[1], 0)}` : '—'}
                </TableCell>
                <TableCell className="cell-num">{roi(later.roi)}</TableCell>
                <TableCell className="cell-num pr-0">{roi(recent.roi)}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </section>
  );
}
