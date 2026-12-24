import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { Models } from '../routes/Models';
import type { MetricsSummary, ModelMeta } from '../types/api';

// Mock the api module so tests never hit the network
vi.mock('../lib/api', () => ({
  fetchEdgeReport: vi.fn().mockRejectedValue(new Error('404')),
  fetchMetricsSummary: vi.fn(),
  // OperatingModels / モデル一覧が使用する
  fetchModels: vi.fn(),
  // 「いまの状態」帯が今週末のレースの有無を確認する
  fetchThisWeekendRaces: vi.fn(),
}));

import { fetchMetricsSummary, fetchModels, fetchThisWeekendRaces } from '../lib/api';

/** backtest --persist が保存した実測値 (実運用の賭けルールによる)。 */
const mockSummary: MetricsSummary = {
  ndcg1: 0.454,
  ndcg3: 0.522,
  top1_hit: 0.231,
  place_hit: 0.885,
  payback_win: 0.931,
  payback_place: 0.887,
  log_loss: 0.489,
  market_log_loss: 0.481,
  n_races: 5404,
  model_id: 1,
  source: 'backtest',
  eval_start: '2024-11-02',
  eval_end: '2026-05-31',
};

const mockModels: ModelMeta[] = [
  {
    id: 1,
    created_at: '2026-06-13T11:48:17',
    model_path: '/models/20260613T114817-nn',
    name: 'active モデル',
    train_range: '2015-01-04/2024-04-28',
    valid_range: '2024-05-04/2024-10-27',
    params: null,
    metrics: {
      payback_win: 0.931,
      payback_place: 0.887,
      log_loss: 0.489,
      market_log_loss: 0.481,
      ndcg3: 0.522,
      n_races: 5404,
      eval_start: '2024-11-02',
      eval_end: '2026-05-31',
    },
    is_active: true,
    is_probability_model: false,
  },
];

function renderModels() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Models />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.mocked(fetchMetricsSummary).mockResolvedValue(mockSummary);
  vi.mocked(fetchModels).mockResolvedValue(mockModels);
  vi.mocked(fetchThisWeekendRaces).mockResolvedValue({ races: [] });
});

describe('Models 画面', () => {
  it('数値は役割ごとに各モデルの下に表示する (帯とカードで重複させない)', async () => {
    renderModels();
    const kpi = within(await screen.findByLabelText('主要指標'));
    // 買う馬を決めるモデルには、利用者が得る結果の数値を表示する
    expect(kpi.getByText('買う馬を決める')).toBeInTheDocument();
    expect(kpi.getByText('単勝回収率')).toBeInTheDocument();
    expect(kpi.getByText('複勝回収率')).toBeInTheDocument();
    expect(kpi.getByText('本命の的中率')).toBeInTheDocument();
    // 確からしさを答えるモデルには、確率としての正しさのみを表示する
    expect(kpi.getByText('確からしさを答える')).toBeInTheDocument();
    // 回収率は一方のモデル (active) にのみ表示する
    expect(kpi.getAllByText('単勝回収率')).toHaveLength(1);
    expect(kpi.getByText('複勝的中率')).toBeInTheDocument();
  });

  it('基準は「?」に収め、基準より良いか悪いかは色で示す', async () => {
    // 「トントン (1.00) に 6.9% 届かない」のような言い換えは、値のすぐ下に
    // あると値より先に読まれてしまうため表示しない。基準の定義はホバーで表示する。
    renderModels();
    const kpi = within(await screen.findByLabelText('主要指標'));
    expect(kpi.queryByText(/届かない|上回る/)).not.toBeInTheDocument();

    const tip = kpi.getByRole('button', { name: '単勝回収率 の説明' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    fireEvent.mouseEnter(tip);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('1.00 = 収支トントン');
    fireEvent.mouseLeave(tip);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('「?」はキーボードでも開く (ネイティブの title では表示されない)', async () => {
    renderModels();
    const kpi = within(await screen.findByLabelText('主要指標'));
    const tip = kpi.getByRole('button', { name: '本命の的中率 の説明' });
    fireEvent.focus(tip);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('予想 1 位の馬が 1 着');
    fireEvent.blur(tip);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('役割は「?」の説明ではなく本文に記載する', async () => {
    // 「なぜ 2 つ必要なのか」がこのセクションで最も読まれない情報だった。
    // ホバー時のみの表示では知られないままになるため、本文に記載する。
    const { container } = renderModels();
    const kpi = within(await screen.findByLabelText('主要指標'));
    expect(kpi.getByText(/回収率で学習しているため順序は良い/)).toBeInTheDocument();
    expect(container.querySelectorAll('[role="note"]')).toHaveLength(0);
  });

  it('2 つの役割を同じ構成で表示する (一方だけを大きくしない)', async () => {
    // 以前は active にのみ KPI カードを 7 枚配置しており、確率モデルが付属的なものに
    // 見えていた。実際には 2 つがそろって一つの仕組みになるため、左右対称にする。
    renderModels();
    expect(await screen.findByLabelText('買う馬を決める')).toBeInTheDocument();
    expect(screen.getByLabelText('確からしさを答える')).toBeInTheDocument();
  });

  it('カードは役割ごとに 1 枚ずつの計 2 枚 (指標の数では決めない)', async () => {
    // 枚数は「答えの数」で決める。役割が 2 つあり、それぞれに答えが一つずつ
    // あるため 2 枚とする。7 枚並べると、どれが答えか分からない。
    vi.mocked(fetchModels).mockResolvedValue([
      ...mockModels,
      {
        ...mockModels[0],
        id: 2,
        name: '確率モデル',
        model_path: '/models/20260614T090000-nn',
        is_active: false,
        is_probability_model: true,
      },
    ]);
    const { container } = renderModels();
    await screen.findByLabelText('主要指標');
    expect(container.querySelectorAll('.text-kpi')).toHaveLength(2);
  });

  it('横線を引くのは横に並べた列の区切りのみ', async () => {
    // 罫線は縦に並べると縞模様になり、内容より先に目に付く。既定では引かず、
    // どこまでが一つのまとまりかを余白で判別できない箇所にのみ引く。
    renderModels();
    const role = await screen.findByRole('heading', { name: '買う馬を決める', level: 3 });
    expect(role.nextElementSibling).toHaveClass('bg-border');
    const section = screen.getByRole('heading', { name: '手持ちのモデル', level: 2 });
    expect(section.nextElementSibling).not.toHaveClass('bg-border');
  });

  it('節の見出しは h2 とし、本文より大きい文字サイズを適用する', async () => {
    // 以前は text-label-ja (11px) で、本文 (14px) より小さかった。
    // 節の見出し用の文字サイズがなく、画面ごとに別の方法で代用していたことが原因。
    renderModels();
    const heading = await screen.findByRole('heading', {
      name: 'これまでのモデル（運用中）',
      level: 2,
    });
    expect(heading).toHaveClass('text-base');
  });

  it('log-loss は比較対象 (市場) を値の右に括弧書きで添える', async () => {
    // 「市場に 1.7% 及ばない」という文での表記は廃止したが、**比較対象の値そのもの**は
    // 省略しない。市場の値が見えないと log-loss を評価できない。
    // 下の行ではなく右に表示するのは、1 行増えると左右の列で高さがそろわなくなるため。
    renderModels();
    const kpi = within(await screen.findByLabelText('主要指標'));
    const value = kpi.getByText('市場 0.481', { exact: false }).closest('dd');
    expect(value).toHaveTextContent('0.489(市場 0.481)');
    expect(kpi.queryByText(/及ばない|正確$/)).not.toBeInTheDocument();
  });

  it('窓は見出しの横ではなく回収率の真下に表示する', async () => {
    // 出所・期間・レース数は、見出しの横にあると、どこから読めばよいかが
    // 分からなくなる。**窓のない回収率は評価できない**ため、省略せずに値へ添える。
    renderModels();
    const kpi = within(await screen.findByLabelText('主要指標'));
    expect(kpi.getByText(/実測 \/ 2024-11-02 〜 2026-05-31 \/ 5,404 レース/)).toBeInTheDocument();
    expect(kpi.queryByText('運用中のモデル')).not.toBeInTheDocument();
  });

  it('学習時の値のときは複勝的中率のラベルが変わる (別の量であるため)', async () => {
    vi.mocked(fetchMetricsSummary).mockResolvedValue({
      ...mockSummary,
      source: 'training',
      log_loss: null,
      market_log_loss: null,
      place_hit: 0.503,
    });
    renderModels();
    const kpi = within(await screen.findByLabelText('主要指標'));
    // 複勝的中率の「?」に出所ごとの定義が表示される (量が異なるため、説明を変える)
    fireEvent.mouseEnter(kpi.getByRole('button', { name: '複勝的中率 の説明' }));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('予想1位が3着以内');
  });

  it('評価がまだないときも、どのモデルが稼働しているかは表示する', async () => {
    vi.mocked(fetchMetricsSummary).mockResolvedValue({
      ndcg1: null,
      ndcg3: null,
      top1_hit: null,
      place_hit: null,
      payback_win: null,
      payback_place: null,
      log_loss: null,
      market_log_loss: null,
      n_races: null,
      model_id: null,
      source: null,
      eval_start: null,
      eval_end: null,
    });
    renderModels();
    const kpi = within(await screen.findByLabelText('主要指標'));
    // 役割とモデルは表示し、数値のみが「未算出」になる
    expect(kpi.getByText('買う馬を決める')).toBeInTheDocument();
    expect(kpi.getAllByText('未算出').length).toBeGreaterThan(0);
    // 学習は同じ画面のヘッダから実行する
    expect(screen.getByRole('button', { name: /再学習/ })).toBeInTheDocument();
  });

  it('個別に欠けている指標は「未算出」にする (大きな「—」を表示しない)', async () => {
    vi.mocked(fetchMetricsSummary).mockResolvedValue({
      ...mockSummary,
      top1_hit: null,
      log_loss: null,
      market_log_loss: null,
    });
    renderModels();
    const kpi = within(await screen.findByLabelText('主要指標'));
    // 欠けている指標のみを「未算出」とし、大きな「—」は表示しない
    expect(kpi.getAllByText('未算出')).toHaveLength(2);
    // 比較対象の値がないときは、比較対象も表示しない (暗黙に「良い」と扱わない)
    expect(kpi.queryByText(/^市場 /)).not.toBeInTheDocument();
  });

  it('推移グラフではなく評価窓付きの一覧を表示する (窓が異なると時系列に並べられない)', async () => {
    renderModels();
    expect(await screen.findByRole('heading', { name: '手持ちのモデル' })).toBeInTheDocument();
    expect(await screen.findByRole('columnheader', { name: '評価窓' })).toBeInTheDocument();
  });

  it('API の呼び出しに失敗したらエラー状態を表示する', async () => {
    vi.mocked(fetchMetricsSummary).mockRejectedValue(new Error('network error'));
    renderModels();
    await waitFor(() => {
      expect(screen.getByText('メトリクス取得に失敗しました')).toBeInTheDocument();
    });
  });
});
