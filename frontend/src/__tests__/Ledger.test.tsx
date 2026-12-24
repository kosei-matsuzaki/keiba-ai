import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { Ledger } from '../routes/Ledger';
import type { BetSummary, BetTimeseries, BetBreakdown, BetRecordList } from '../types/api';

vi.mock('../lib/api', () => ({
  fetchBetSummary: vi.fn(),
  fetchBetTimeseries: vi.fn(),
  fetchBetBreakdown: vi.fn(),
  fetchBetList: vi.fn(),
  buildBetExportUrl: vi.fn().mockResolvedValue('http://localhost:8765/api/bets/export.csv'),
  // AddBetDialog / DetailTable が間接的に使用する API（購入の手動記録・削除・レース選択）
  fetchRacesByDate: vi.fn(),
  fetchRaceDetail: vi.fn(),
  createBet: vi.fn(),
  createBetsBulk: vi.fn(),
  deleteBet: vi.fn(),
  deleteBets: vi.fn(),
  formatErrorMessage: vi.fn().mockResolvedValue('エラー'),
}));

import {
  fetchBetSummary,
  fetchBetTimeseries,
  fetchBetBreakdown,
  fetchBetList,
  buildBetExportUrl,
  fetchRacesByDate,
} from '../lib/api';

const mockSummary: BetSummary = {
  total_bets: 10,
  settled_bets: 8,
  pending_bets: 2,
  total_invested: 50000,
  total_payout: 48000,
  total_profit: -2000,
  payback_rate: 0.96,
  hit_rate: 0.5,
  range_from: null,
  range_to: null,
};

const mockTimeseries: BetTimeseries = {
  bucket: 'day',
  points: [
    { date: '2024-06-01', invested: 10000, payout: 12000, profit: 2000, cumulative_profit: 2000, bets: 3 },
    { date: '2024-06-02', invested: 5000, payout: 3000, profit: -2000, cumulative_profit: 0, bets: 2 },
    { date: '2024-06-03', invested: 5000, payout: 6000, profit: 1000, cumulative_profit: 1000, bets: 2 },
  ],
};

const mockBreakdown: BetBreakdown = {
  group_by: 'bet_type',
  rows: [
    { group_key: '単勝', bets: 5, invested: 25000, payout: 27000, profit: 2000, payback_rate: 1.08, hit_rate: 0.6 },
    { group_key: '複勝', bets: 5, invested: 25000, payout: 21000, profit: -4000, payback_rate: 0.84, hit_rate: 0.4 },
  ],
};

const mockBetList: BetRecordList = {
  total: 2,
  items: [
    {
      id: 1,
      created_at: '2024-06-01T10:00:00+00:00',
      race_id: '202406010101',
      bet_type: '単勝',
      combo: '5',
      stake: 1000,
      source: 'recommendation',
      recommendation_id: null,
      settled_at: '2024-06-01T16:00:00+00:00',
      payout: 2800,
      profit: 1800,
      notes: null,
    },
    {
      id: 2,
      created_at: '2024-06-02T10:00:00+00:00',
      race_id: '202406010201',
      bet_type: '複勝',
      combo: '3',
      stake: 500,
      source: 'manual',
      recommendation_id: null,
      settled_at: null,
      payout: null,
      profit: null,
      notes: null,
    },
  ],
};

function renderLedger() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Ledger />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.mocked(fetchBetSummary).mockResolvedValue(mockSummary);
  vi.mocked(fetchBetTimeseries).mockResolvedValue(mockTimeseries);
  vi.mocked(fetchBetBreakdown).mockResolvedValue(mockBreakdown);
  vi.mocked(fetchBetList).mockResolvedValue(mockBetList);
  vi.mocked(fetchRacesByDate).mockResolvedValue({ races: [] });
});

describe('Ledger', () => {
  it('shows the page title', async () => {
    renderLedger();
    expect(await screen.findByRole('heading', { name: '収支台帳' })).toBeInTheDocument();
  });

  it('renders KPI cards with summary data', async () => {
    renderLedger();
    expect(await screen.findByText('累計投資')).toBeInTheDocument();
    expect(screen.getByText('累計払戻')).toBeInTheDocument();
    expect(screen.getByText('純利益')).toBeInTheDocument();
    // 回収率 / 的中率 は内訳の表のヘッダにも表示されるため、複数一致を許容する
    expect(screen.getAllByText('回収率').length).toBeGreaterThan(0);
    expect(screen.getAllByText('的中率').length).toBeGreaterThan(0);
  });

  it('renders cumulative profit chart section', async () => {
    renderLedger();
    // 節の見出しは全画面で同じ形式 (SectionHeading = h2 + text-base + 右へ伸びる罫線)。
    // 旧 CardTitle は text-label-ja を重ねていたが、レイヤ順により 18px のまま色だけが
    // subtle になり、Model / Settings の見出しと異なる見た目になっていた。
    const heading = await screen.findByRole('heading', { name: '累計損益推移', level: 2 });
    expect(heading).toHaveClass('text-base');
    // 横線は既定では引かない (縦に並べると縞模様に見えるため)
    expect(heading.nextElementSibling).not.toHaveClass('bg-border');
  });

  it('renders breakdown table with correct rows', async () => {
    renderLedger();
    expect(await screen.findByText('内訳')).toBeInTheDocument();
    // 集計の切り口はタブで切り替える (シミュレーションの結果と同じ構成)
    expect(screen.getByRole('tab', { name: '馬券種別' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'レース格別' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '月別' })).toBeInTheDocument();
    // 券種は購入明細 (デフォルト展開) の行にも表示されるため、複数一致を許容する
    expect((await screen.findAllByText('単勝')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('複勝').length).toBeGreaterThan(0);
    // 内訳に固有の値 (回収率 1.08 / 0.84) が行として描画されている
    expect(screen.getByText('108.0%')).toBeInTheDocument();
    expect(screen.getByText('84.0%')).toBeInTheDocument();
  });

  it('shows the 購入明細 detail table by default', async () => {
    renderLedger();
    // 購入明細はデフォルトで展開表示される
    expect(await screen.findByRole('button', { name: /購入明細/i })).toBeInTheDocument();
    expect(await screen.findByText('202406010101')).toBeInTheDocument();
  });

  it('shows "未確定" for pending bets in detail table', async () => {
    renderLedger();
    expect(await screen.findByText('未確定')).toBeInTheDocument();
  });

  it('has a 購入を記録 button to manually add a bet', async () => {
    renderLedger();
    expect(await screen.findByRole('button', { name: /購入を記録/i })).toBeInTheDocument();
  });

  it('CSV download button calls buildBetExportUrl and triggers download', async () => {
    renderLedger();
    const csvButton = await screen.findByRole('button', { name: /CSV/i });

    // render 後に createElement を spy し、<a> 生成時のみ click を差し替える
    // (jsdom はアンカー click でのナビゲーションを実装していないため)
    const clickMock = vi.fn();
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tagName, options) => {
      const el = origCreateElement(tagName, options);
      if (tagName === 'a') {
        (el as HTMLAnchorElement).click = clickMock;
      }
      return el;
    });

    fireEvent.click(csvButton);

    await waitFor(() => {
      expect(buildBetExportUrl).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(clickMock).toHaveBeenCalled();
    });

    vi.restoreAllMocks();
  });

  it('既定は全期間とし、日数で区切る窓は設けない', async () => {
    // JRA は土日開催のため、7 日間では 1〜3 開催日にしかならず、この画面の中心となる
    // 回収率を評価できない。実測では直近 7 日が 1.073、全期間が 0.835 となり、
    // **短い窓だけが黒字に見えた**。短い期間を確認するときはカスタムで日付を指定する。
    renderLedger();
    await screen.findByText('累計投資');

    expect(screen.queryByRole('button', { name: /直近/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '全期間' })).toBeInTheDocument();
    const params = vi.mocked(fetchBetSummary).mock.calls[0]?.[0] ?? {};
    expect(params.from).toBeUndefined();
    expect(params.to).toBeUndefined();
  });

  it('カスタムで期間を絞り込める', async () => {
    renderLedger();
    await screen.findByText('累計投資');

    fireEvent.click(screen.getByRole('button', { name: 'カスタム' }));

    await waitFor(() => {
      expect(screen.getAllByLabelText(/開始日|終了日/).length).toBeGreaterThan(0);
    });
  });

  it('changes source filter to recommendation-only', async () => {
    const user = userEvent.setup();
    renderLedger();
    await screen.findByText('累計投資');

    // Radix Select は pointer イベントで動作するため、userEvent で操作する
    const selectTrigger = await screen.findByRole('combobox');
    await user.click(selectTrigger);
    const option = await screen.findByRole('option', { name: '推奨のみ' });
    await user.click(option);

    await waitFor(() => {
      expect(fetchBetSummary).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'recommendation' })
      );
    });
  });

  it('shows error state when summary API fails', async () => {
    vi.mocked(fetchBetSummary).mockRejectedValue(new Error('network error'));
    renderLedger();
    await waitFor(() => {
      expect(screen.getByText('サマリ取得に失敗しました')).toBeInTheDocument();
    });
  });

  it('shows error state when breakdown API fails', async () => {
    vi.mocked(fetchBetBreakdown).mockRejectedValue(new Error('network error'));
    renderLedger();
    await waitFor(() => {
      expect(screen.getByText('内訳の取得に失敗しました')).toBeInTheDocument();
    });
  });
});
