import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { Models } from '../routes/Models';
import type { ModelMeta } from '../types/api';

// モデル一覧・Activate・学習の操作は、モデル画面 (/models) にある。
vi.mock('../lib/api', () => ({
  fetchEdgeReport: vi.fn().mockRejectedValue(new Error('404')),
  fetchMetricsSummary: vi.fn(),
  fetchThisWeekendRaces: vi.fn(),
  fetchModels: vi.fn(),
  activateModel: vi.fn(),
  trainModel: vi.fn(),
  updateModel: vi.fn(),
  deleteModel: vi.fn(),
  compactModelIds: vi.fn(),
  evaluateModel: vi.fn(),
  updateSettings: vi.fn(),
  formatErrorMessage: vi.fn().mockResolvedValue('error'),
}));

import {
  fetchMetricsSummary,
  fetchModels,
  fetchThisWeekendRaces,
  activateModel,
  evaluateModel,
  trainModel,
} from '../lib/api';

const mockModels: ModelMeta[] = [
  {
    id: 1,
    created_at: '2026-01-01T12:00:00',
    model_path: 'data/models/20260101-120000',
    name: null,
    train_range: '2022-01-01/2025-01-01',
    valid_range: '2025-01-01/2025-04-01',
    params: null,
    metrics: { ndcg3: 0.651, payback_win: 0.89, payback_place: 0.85 },
    is_active: true,
  },
  {
    id: 2,
    created_at: '2026-02-01T12:00:00',
    model_path: 'data/models/20260201-120000',
    name: null,
    train_range: '2022-01-01/2025-07-01',
    valid_range: '2025-07-01/2025-10-01',
    params: null,
    metrics: { ndcg3: 0.672, payback_win: 0.92 },
    is_active: false,
  },
];

function renderModels() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Models />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.mocked(fetchModels).mockResolvedValue(mockModels);
  vi.mocked(fetchMetricsSummary).mockResolvedValue({
    ndcg1: null,
    ndcg3: 0.651,
    top1_hit: null,
    place_hit: null,
    payback_win: 0.89,
    payback_place: 0.85,
    log_loss: null,
    market_log_loss: null,
    n_races: 100,
    model_id: 1,
    source: 'backtest',
    eval_start: '2025-01-01',
    eval_end: '2025-06-30',
  });
  vi.mocked(fetchThisWeekendRaces).mockResolvedValue({ races: [] });
  vi.mocked(activateModel).mockResolvedValue({ ...mockModels[1], is_active: true });
  vi.mocked(trainModel).mockResolvedValue({
    job_id: 'train-001',
    status: 'accepted',
    started_at: '2026-04-28T10:00:00',
  });
  vi.mocked(evaluateModel).mockResolvedValue({
    job_id: 'eval-001',
    status: 'running',
    started_at: '2026-08-30T23:00:00',
  });
});

describe('Models — モデル管理', () => {
  it('モデル一覧を同じ画面に表示する', async () => {
    renderModels();
    expect((await screen.findAllByText('2022-01-01/2025-01-01')).length).toBeGreaterThan(0);
    expect(screen.getByText('2022-01-01/2025-07-01')).toBeInTheDocument();
  });

  it('active モデルにのみ Active バッジが付く', async () => {
    renderModels();
    await screen.findAllByText('Active');
    expect(screen.getAllByText('Active')).toHaveLength(1);
  });

  it('行の操作は三点リーダーにまとめる (操作が数値より目立たないようにするため)', async () => {
    const user = userEvent.setup();
    renderModels();
    const menus = await screen.findAllByRole('button', { name: /の操作$/ });
    expect(menus).toHaveLength(2);
    // メニューを閉じている間は、操作自体が表示されない
    expect(screen.queryByRole('menuitem', { name: 'Activate' })).not.toBeInTheDocument();

    await user.click(menus[1]);
    expect(screen.getByRole('menuitem', { name: 'Activate' })).toBeEnabled();
    expect(screen.getByRole('menuitem', { name: '計測' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '削除' })).toBeInTheDocument();
  });

  it('Active な行では Activate を選択できない', async () => {
    const user = userEvent.setup();
    renderModels();
    const menus = await screen.findAllByRole('button', { name: /の操作$/ });
    await user.click(menus[0]); // 1 行目が active
    expect(screen.getByRole('menuitem', { name: 'Activate' })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: '削除' })).toBeDisabled();
  });

  it('選択できない理由は隠さずその場に表示する', async () => {
    // 以前は `title` に設定しており、選択できない理由がホバーしないと分からなかった。
    const user = userEvent.setup();
    renderModels();
    const menus = await screen.findAllByRole('button', { name: /の操作$/ });
    await user.click(menus[0]);
    expect(screen.getByText('Active モデルは削除できません')).toBeInTheDocument();
  });

  it('削除は最後に配置し、直前に区切り線を 1 本入れる', async () => {
    // 「削除」が途中に並ぶ行とそうでない行が混在すると、誤操作につながる。
    const user = userEvent.setup();
    renderModels();
    const menus = await screen.findAllByRole('button', { name: /の操作$/ });
    await user.click(menus[1]);
    const items = screen.getAllByRole('menuitem');
    expect(items[items.length - 1]).toHaveAccessibleName('削除');
    expect(screen.getByRole('separator')).toBeInTheDocument();
  });

  it('キーボードのみで開いて選択できる', async () => {
    // 矢印キーで開く → 有効な項目の間のみを移動する → Esc で閉じ、⋯ にフォーカスが戻る。
    const user = userEvent.setup();
    renderModels();
    const menus = await screen.findAllByRole('button', { name: /の操作$/ });
    menus[0].focus();
    await user.keyboard('{ArrowDown}');
    // 1 行目は active のため Activate は無効。Activate を飛ばして「計測」が選択される。
    expect(screen.getByRole('menuitem', { name: '計測' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menuitem', { name: '計測' })).not.toBeInTheDocument();
    expect(menus[0]).toHaveFocus();
  });

  it('Activate を押すと切り替え API を呼び出す', async () => {
    const user = userEvent.setup();
    renderModels();
    const menus = await screen.findAllByRole('button', { name: /の操作$/ });
    await user.click(menus[1]);
    await user.click(screen.getByRole('menuitem', { name: 'Activate' }));
    await waitFor(() => {
      expect(vi.mocked(activateModel)).toHaveBeenCalledWith(2);
    });
  });

  it('学習ボタンと「ID を詰める」ボタンを同じ画面に表示する', async () => {
    renderModels();
    expect(await screen.findByRole('button', { name: 'ID を詰める' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /再学習/ })).toBeInTheDocument();
  });

  it('「計測」で実運用の賭けルールによる再計測を実行する (未算出の値を算出する手段)', async () => {
    const user = userEvent.setup();
    renderModels();
    const menus = await screen.findAllByRole('button', { name: /の操作$/ });
    await user.click(menus[1]);
    await user.click(screen.getByRole('menuitem', { name: '計測' }));
    await waitFor(() => {
      expect(vi.mocked(evaluateModel)).toHaveBeenCalledWith(2);
    });
  });

  it('モデルが無いときは一覧を空状態にする', async () => {
    vi.mocked(fetchModels).mockResolvedValue([]);
    renderModels();
    await waitFor(() => {
      expect(screen.getByText('学習済みモデルはありません')).toBeInTheDocument();
    });
  });

  it('一覧の取得に失敗したらエラー状態を表示する', async () => {
    vi.mocked(fetchModels).mockRejectedValue(new Error('network error'));
    renderModels();
    await waitFor(() => {
      expect(screen.getByText('モデル情報の取得に失敗しました')).toBeInTheDocument();
    });
  });
});
