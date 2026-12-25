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
import { BET_LABEL, exampleRunners } from '@/lib/edge';
import { formatCount, formatPercent } from '@/lib/formatters';
import type { EdgeBand, EdgeBetReport, EdgeMethod, EdgeReport, EdgeRunner, EdgeTrioReport } from '@/types/api';

const BETS = ['place', 'win'] as const;

/** 計算の例に使うレース。値は API から取るので、再学習すると表の数字も変わる。 */
const EXAMPLE = { raceId: '202609050407', label: '2026年12月13日 阪神7R' };

const METHOD_LABEL: Record<EdgeMethod['method'], string> = {
  favorite: '1番人気を毎レース購入',
  top_pick: 'AI の本命を毎レース購入',
  market_only: '市場の予測のみで期待値を計算',
  win_place: 'AI の予測で期待値を計算（単勝・複勝のオッズを使用）',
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
            <div className="flex min-w-0 flex-col gap-10">
              <Example report={report} />
              <Cautions report={report} />
            </div>
          </div>
          <Views />
          <Methods methods={report.methods} />
          <Drift report={report} />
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
      body: '単勝・複勝から三連単まで、7 券種のオッズを取得します。単勝と複勝のオッズしか揃っていないレースでは、この 2 券種から計算します。',
      exit: 'オッズが発表されていないレースは、計算の対象外です。',
    },
    {
      title: '市場の予測の算出',
      body: 'オッズには、馬券を購入した人たちの評価が反映されています。このオッズを、各馬が1着になる確率と3着以内に入る確率に換算します。その際、券種間の評価の差と、人気薄の馬が実力以上に購入されやすい傾向を補正します。',
    },
    {
      title: 'AI による補正',
      body: '過去の着順や走破時計、騎手、厩舎、血統、コース適性などを基に、市場の予測を馬ごとに補正します。過去走などの判断材料が少ない馬の確率は、市場の予測と同程度になります。',
    },
    {
      title: '期待値の計算',
      body: '補正後の確率に、的中した場合の払戻倍率を掛けて期待値を求めます。期待値 1.00 は、購入を続けた場合に収支が均衡する水準です。',
    },
    {
      title: '購入候補の決定',
      body: (
        <>
          期待値が単勝で {report.rules.win.toFixed(2)} 以上、複勝で {report.rules.place.toFixed(2)}{' '}
          以上の馬を、すべて購入候補とします。人気順や、AI の本命かどうかは条件に含みません。
        </>
      ),
      exit: `期待値が基準に満たない馬と、単勝オッズが ${maxOdds} 倍以上の馬は除外します。`,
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
      <ul className="mt-4 flex max-w-3xl list-disc flex-col gap-2 pl-5 text-sm">
        <li>
          学習では、過去のレースの予測確率と実際の結果（的中は 1、不的中は 0）を比較します。市場の予測が高すぎる条件と低すぎる条件を決定木で特定し、該当する馬の確率を補正します。
        </li>
        <li>学習の目的は、確率を正確に予測することです。配当や回収率は学習に使用せず、購入の判断は学習後に期待値で行います。</li>
        <li>モデルには、多数の決定木を組み合わせる機械学習の手法である LightGBM を使用しています。</li>
      </ul>
    </section>
  );
}

const verdict = (r: EdgeRunner) => (r.pick_win ? '候補' : '見送り');

function Example({ report }: { report: EdgeReport }) {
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
        の単勝の計算結果です。購入候補になるのは、勝つ確率が最も高い馬ではなく、オッズに対して勝つ確率が高い馬です。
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
      <p className="mt-2 text-xs text-muted-foreground">
        期待値は、AI の予測にオッズを掛けた値です。{report.rules.win.toFixed(2)} 以上の馬を購入候補とします。
      </p>
    </section>
  );
}

function Methods({ methods }: { methods: EdgeReport['methods'] }) {
  const max = Math.max(1.05, ...BETS.flatMap((b) => methods[b].map((m) => m.roi ?? 0)));
  return (
    <section className="min-w-0">
      <h3 className="text-base font-bold">購入方法ごとの回収率</h3>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
        同じレースを対象に、購入方法と使用するオッズを変えて回収率を比較しました。本命を毎レース購入する方法では、AI の予測を使用しても回収率は 100% を下回ります。購入する券種は、いずれも単勝または複勝です。全券種のオッズを使用すると、馬連や三連単に表れる評価も確率に反映できます。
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
                  label={`${METHOD_LABEL[m.method]}${m.method === 'full' ? '（採用）' : ''}`}
                  roi={m.roi}
                  ci={m.ci}
                  max={max}
                  tone={m.method === 'full' ? 'bg-primary' : 'bg-muted-foreground/40'}
                  strong={m.method === 'full'}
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

const amount = (sigma: number) => `±${Math.round(sigma * 100)}%`;

/** 回収率が 100% を下回り始める変動の幅を、検証結果から 1 文にする。 */
function driftLimit(rows: EdgeBetReport['drift']): string | null {
  const first = rows.findIndex((r) => r.roi != null && r.roi < 1);
  if (first === -1) return '検証した範囲では、変動しても回収率は 100% 以上です。';
  if (first === 0) return null;
  const before = rows[first - 1].sigma;
  return before === 0
    ? `${amount(rows[first].sigma)} 程度の変動で、回収率は 100% を下回ります。`
    : `${amount(before)} 程度までは 100% 以上ですが、${amount(rows[first].sigma)} 程度になると下回ります。`;
}

/** 計算の例。オッズだけが下がった場合に、期待値がどう変わるかを示す。 */
const DRIFT_EXAMPLE = [
  { when: '購入を判断した時点', odds: 5 },
  { when: '締切後（確定オッズ）', odds: 4 },
];
const DRIFT_EXAMPLE_P = 0.23;

function Drift({ report }: { report: EdgeReport }) {
  const bets = report.variants.full.bets;
  const max = Math.max(1.05, ...BETS.flatMap((b) => bets[b].drift.map((d) => d.roi ?? 0)));
  return (
    <section className="min-w-0">
      <h3 className="text-base font-bold">オッズの変動による影響</h3>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
        オッズは締切まで変動し、払戻は締切後の確定オッズで決まります。購入を判断した後にオッズが下がると、購入候補だった馬でも、実際の期待値は基準を下回ることがあります。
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

      <h4 className="mt-6 text-sm font-bold">変動の大きさと回収率</h4>
      <div className="mt-3 grid gap-x-10 gap-y-8 lg:grid-cols-2">
        {BETS.map((bet) => (
          <figure key={bet} className="min-w-0">
            <figcaption className="mb-2 text-sm font-bold">
              {BET_LABEL[bet]}
              <span className="ml-2 text-2xs font-normal text-muted-foreground">縦線が 100%</span>
            </figcaption>
            <ul aria-label={`${BET_LABEL[bet]}のオッズの変動と回収率`} className="flex flex-col gap-3">
              {bets[bet].drift.map((d) => (
                <RoiBar
                  key={d.sigma}
                  label={d.sigma === 0 ? '変動なし' : `${amount(d.sigma)} 程度`}
                  note={`${formatCount(d.bets)}点`}
                  roi={d.roi}
                  ci={d.ci}
                  max={max}
                  tone={(d.roi ?? 0) >= 1 ? 'bg-primary' : 'bg-destructive'}
                />
              ))}
            </ul>
            <p className="mt-3 text-sm">{driftLimit(bets[bet].drift)}</p>
          </figure>
        ))}
      </div>
      <ul className="mt-4 flex max-w-3xl list-disc flex-col gap-2 pl-5 text-sm">
        <li>
          変動が大きいほど、判断した時点だけオッズが高かった馬も購入候補に含まれます。そのため、点数が増え、回収率は低くなります。
        </li>
        <li>
          締切に近いオッズで判断するほど、確定オッズとの差は小さくなります。購入画面には、計算に使用したオッズの時点を表示しています。
        </li>
        <li>
          グラフは、判断に使用するオッズを馬ごとに無作為に変動させ、払戻を確定オッズで計算した結果です。直近 1 年の実際の記録では、発走の約 6 分前から確定までの変動は単勝で 24%、複勝で 19% 程度でした。この時点のオッズで購入候補を選ぶと、回収率は単勝 82%、複勝 88% です（馬単や三連複などのオッズは推定）。
        </li>
      </ul>
    </section>
  );
}

function Bands({ bands }: { bands: EdgeReport['bands'] }) {
  const maxOdds = Math.max(...bands.win.map((b) => b.high));
  return (
    <section className="min-w-0">
      <h3 className="text-base font-bold">購入候補になりやすい馬</h3>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
        購入候補の中心は中位人気の馬です。人気馬は多くの人が検討して購入するため、オッズが適正な水準に近く、購入候補になることは多くありません。
      </p>
      <Table aria-label="単勝オッズごとの購入候補と回収率" className="mt-3">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-0">単勝オッズ</TableHead>
            <TableHead className="hidden sm:table-cell text-right">出走馬</TableHead>
            {BETS.map((b) => [
              <TableHead key={`${b}-n`} className="text-right">
                {BET_LABEL[b]}の候補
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
      <p className="mt-2 max-w-3xl text-xs text-muted-foreground">
        括弧内は、各オッズ帯の出走馬のうち購入候補になった割合です。オッズが高いほど的中数が少なく、回収率は偶然の影響を受けやすくなります。{maxOdds} 倍以上の馬は、確率のわずかな誤差で期待値が大きく変わるため、除外しています。
      </p>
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
        各馬の予測確率から 3 頭の組み合わせの的中確率を求め、オッズ {report.max_odds} 倍未満で期待値が {report.rule.toFixed(2)}{' '}
        以上の組を候補とします。この条件は {report.later_from - 1}年までの成績を基に決定しました。{report.later_from}
        年以降の回収率は 95% 区間の下限が 100% を下回っているため、試験中の扱いとし、単勝・複勝の購入候補とは分けて表示しています。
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
      <p className="mt-2 text-xs text-muted-foreground">
        馬連・ワイド・馬単・三連単も同じ方法で検証しましたが、{report.later_from}
        年以降の回収率が 100% を下回ったため、候補の対象外としています。
      </p>
    </section>
  );
}

function Cautions({ report }: { report: EdgeReport }) {
  const { win, place } = report.variants.full.bets;
  return (
    <section className="min-w-0">
      <h3 className="text-base font-bold">検証結果を見るときの注意</h3>
      <ul className="mt-2 flex max-w-3xl list-disc flex-col gap-2 pl-5 text-sm">
        <li>
          回収率は、締切後の確定オッズで購入候補を選んだ場合の値です。実際の購入では締切前のオッズで選ぶため、回収率はこの値より低くなります（→ オッズの変動による影響）。
        </li>
        <li>期待値の基準は、同じ検証の結果を基に決定しました。そのため、今後の購入で得られる回収率より高い値になっている可能性があります。</li>
        <li>
          的中率は複勝で {formatPercent(place.chosen.hit_rate, 0)}、単勝で{' '}
          {formatPercent(win.chosen.hit_rate, 0)} です。不的中が長く続く期間もあります。
        </li>
        <li>購入候補の対象は単勝と複勝です。三連複は試験中のため、成績を分けて示しています。馬連・ワイド・馬単・三連単は、検証で回収率が 100% を下回ったため、対象に含めていません。</li>
      </ul>
    </section>
  );
}
