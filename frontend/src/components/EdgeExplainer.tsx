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
import type { EdgeBand, EdgeMethod, EdgeReport, EdgeRunner } from '@/types/api';

const BETS = ['place', 'win'] as const;

/** 計算の例に使うレース。値は API から取るので、再学習すると表の数字も変わる。 */
const EXAMPLE = { raceId: '202609050407', label: '2026年12月13日 阪神7R' };

const METHOD_LABEL: Record<EdgeMethod['method'], string> = {
  favorite: '1番人気を毎レース買う',
  top_pick: 'AI の本命を毎レース買う',
  market_only: '市場の見立てだけで割安な馬を選ぶ',
  win_place: 'AI で選ぶ（単勝・複勝のオッズを参考）',
  full: 'AI で選ぶ（全券種のオッズを参考）',
};

/** 割安度モデルの仕組みの解説。成績を見に来た人の邪魔をしないよう、最初は閉じておく。 */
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
        このモデルについて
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
          <Bands bands={report.bands} />
        </div>
      )}
    </div>
  );
}

function Flow({ report }: { report: EdgeReport }) {
  const maxOdds = Math.max(...report.bands.win.map((b) => b.high));
  const steps: { title: string; body: ReactNode; exit?: string }[] = [
    {
      title: 'オッズを読む',
      body: '単勝・複勝から三連単まで、7 券種のオッズを読みます。単勝と複勝しかないレースでは、その 2 つだけで計算します。',
      exit: 'オッズがないレースは計算しない',
    },
    {
      title: '市場の見立てを求める',
      body: 'オッズを、1着になる確率と3着以内に入る確率に換算します。券種ごとの評価の違いや、大穴が実力以上に売れる傾向は、ここでならします。見るのはオッズだけです。',
    },
    {
      title: 'AI が見直す',
      body: '過去の着順や時計、騎手、厩舎、血統、コースへの適性などを見て、市場の見立てを馬ごとに上げ下げします。手がかりが少ない馬は、ほぼ市場の見立てのままです。',
    },
    {
      title: '期待値を計算する',
      body: '見直した確率に、当たったときの払戻の倍率を掛けます。期待値 1.00 は、買い続けたときに収支が釣り合う水準です。',
    },
    {
      title: '買うかどうかを決める',
      body: (
        <>
          期待値が単勝で {report.rules.win.toFixed(2)} 以上、複勝で {report.rules.place.toFixed(2)}{' '}
          以上の馬を、すべて買い候補にします。人気や本命かどうかは条件に入れません。
        </>
      ),
      exit: `期待値が足りない馬と、単勝 ${maxOdds} 倍以上の馬は買わない`,
    },
  ];
  return (
    <section className="min-w-0">
      <h3 className="text-base font-bold">買い候補を決める流れ</h3>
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
  { label: '予測するもの', market: '1着になるか、3着以内に入るか', ai: '同じ' },
  { label: '見る材料', market: 'オッズだけ', ai: '過去走・騎手・厩舎・血統など122項目（オッズを含む）' },
  { label: '出発点', market: 'なし', ai: '市場の見立て' },
  { label: '計算の方法', market: '過去の着順に最も合う重みを求める', ai: '決定木200本で、市場の見立てを少しずつ直す' },
];

function Views() {
  return (
    <section className="min-w-0">
      <h3 className="text-base font-bold">市場の見立てと AI の見立ての違い</h3>
      <Table aria-label="市場の見立てと AI の見立ての違い" className="mt-3">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-0">
              <span className="sr-only">項目</span>
            </TableHead>
            <TableHead>市場の見立て</TableHead>
            <TableHead className="pr-0">AI の見立て</TableHead>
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
          AI は、過去のレースの結果（当たれば 1、外れれば 0）と予測との差を調べます。差が偏っている馬の条件を見つけて、確率を上げ下げします。
        </li>
        <li>配当や回収率は学習に使いません。確率の正確さだけを学び、買うかどうかは期待値で決めます。</li>
        <li>ニューラルネットワークは使っていません。これまでのモデルとは別のものです。</li>
      </ul>
    </section>
  );
}

const verdict = (r: EdgeRunner) => (r.pick_win ? '買い' : '見送り');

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
        の単勝です。当たりそうな馬ではなく、オッズのわりに確率の高い馬が候補になります。
      </p>
      <Table aria-label="単勝の計算の例" className="mt-3">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-0">馬</TableHead>
            <TableHead className="hidden sm:table-cell text-right">単勝オッズだけの割合</TableHead>
            <TableHead className="text-right">市場の見立て</TableHead>
            <TableHead className="text-right">AI の見立て</TableHead>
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
        期待値は AI の見立て × オッズで、{report.rules.win.toFixed(2)} 以上なら買い候補です。
      </p>
    </section>
  );
}

function Methods({ methods }: { methods: EdgeReport['methods'] }) {
  const max = Math.max(1.05, ...BETS.flatMap((b) => methods[b].map((m) => m.roi ?? 0)));
  return (
    <section className="min-w-0">
      <h3 className="text-base font-bold">買い方による回収率の違い</h3>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
        同じレースで、買い方と使う材料だけを変えて比べました。本命を毎レース買うと、AI を使っても 100% には届きません。
        括弧内は、市場の見立てを求めるときに参考にするオッズの範囲です。買うのはどれも単勝と複勝だけですが、馬連や三連単などのオッズにも、単勝だけでは分からない買い手の評価が表れます。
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
                <MethodBar key={m.method} item={m} max={max} />
              ))}
            </ul>
          </figure>
        ))}
      </div>
    </section>
  );
}

function MethodBar({ item, max }: { item: EdgeMethod; max: number }) {
  const adopted = item.method === 'full';
  const roi = item.roi ?? 0;
  return (
    <li>
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className={cn(adopted && 'font-bold')}>
          {METHOD_LABEL[item.method]}
          {adopted && '（採用）'}
        </span>
        <span className="shrink-0 font-mono tabular-nums">
          {item.ci && (
            <span className="mr-2 text-2xs text-muted-foreground">
              {formatPercent(item.ci[0], 0)}〜{formatPercent(item.ci[1], 0)}
            </span>
          )}
          <span className="font-bold">{formatPercent(roi)}</span>
        </span>
      </div>
      <div className="relative mt-1 h-2.5" aria-hidden="true">
        <span
          className={cn('block h-full rounded-r-sm', adopted ? 'bg-primary' : 'bg-muted-foreground/40')}
          style={{ width: `${(roi / max) * 100}%` }}
        />
        <span className="absolute -inset-y-0.5 w-px bg-foreground" style={{ left: `${100 / max}%` }} />
      </div>
    </li>
  );
}

function Bands({ bands }: { bands: EdgeReport['bands'] }) {
  const maxOdds = Math.max(...bands.win.map((b) => b.high));
  return (
    <section className="min-w-0">
      <h3 className="text-base font-bold">買い候補になりやすい馬</h3>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
        人気馬も候補になりますが、多くの人が検討して買うためオッズがほぼ適正で、割安になることはまれです。
      </p>
      <Table aria-label="単勝オッズごとの買い候補と回収率" className="mt-3">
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
        括弧内は、その帯の出走馬のうち候補になった割合です。オッズが高い帯ほど当たりが少なく、回収率は偶然に左右されます。{maxOdds} 倍以上は、確率のわずかな誤差で期待値が大きく変わるため、買い候補から外しています。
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

function Cautions({ report }: { report: EdgeReport }) {
  const { win, place } = report.variants.full.bets;
  return (
    <section className="min-w-0">
      <h3 className="text-base font-bold">成績を見るときの注意</h3>
      <ul className="mt-2 flex max-w-3xl list-disc flex-col gap-2 pl-5 text-sm">
        <li>
          回収率は、締切後の確定オッズで選んだ場合の値です。発走前のオッズで選ぶと、その後の動きで割安かどうかが変わり、回収率は下がります。
        </li>
        <li>買う基準は、同じ検証の結果を見て決めました。そのぶん、実力より良い値になっている可能性があります。</li>
        <li>
          的中率は複勝で {formatPercent(place.chosen.hit_rate, 0)}、単勝で{' '}
          {formatPercent(win.chosen.hit_rate, 0)} です。はずれが長く続く時期もあります。
        </li>
        <li>対象は単勝と複勝です。馬連や三連単などの買い目は、これまでのモデルが選びます。</li>
      </ul>
    </section>
  );
}
