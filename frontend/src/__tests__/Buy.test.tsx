import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import { Buy } from '../routes/Buy';
import type { BetRecordOut, RaceSummary } from '../types/api';
import { edgeRunner } from './edgeFixture';

vi.mock('../lib/api', () => ({
  createBet: vi.fn(),
  createBetsBulk: vi.fn(),
  deleteBets: vi.fn(),
  fetchBetList: vi.fn(),
  fetchEdgeDay: vi.fn(),
  fetchHealth: vi.fn(),
  fetchRaceDetail: vi.fn(),
  fetchRacesByDate: vi.fn(),
  fetchUpcomingRaces: vi.fn(),
  formatErrorMessage: vi.fn().mockResolvedValue('エラー'),
}));
const remote = vi.hoisted(() => ({ isRemote: false }));
vi.mock('../lib/remote', () => remote);

import {
  createBet,
  deleteBets,
  fetchBetList,
  fetchEdgeDay,
  fetchHealth,
  fetchRacesByDate,
  fetchUpcomingRaces,
} from '../lib/api';

const race = (no: number, post: string | null, date = '2026-12-26'): RaceSummary => ({
  race_id: `2026060508${String(no).padStart(2, '0')}`,
  date,
  course: '中山',
  surface: '芝',
  distance: 2500,
  race_class: null,
  n_runners: 16,
  name: `${no}番目のレース`,
  post_time: post && `${date}T${post}:00+09:00`,
});
const races = [race(1, '10:05'), race(12, '16:20'), race(11, '15:40')];
const picksFor = (race_id: string, odds_at: string) => ({
  race_id,
  source: 'model' as const,
  variant: 'win_place' as const,
  odds: 'live' as const,
  odds_at,
  runners: [edgeRunner({ post_position: 5, horse_name: `馬${race_id.slice(-2)}`, pick_place: true, ev_place: 1.12 })],
});
const bet = (o: Partial<BetRecordOut> = {}): BetRecordOut => ({
  id: 7, created_at: '', race_id: races[2].race_id, bet_type: '複勝', combo: '5', stake: 300,
  source: 'recommendation', recommendation_id: null, settled_at: null, payout: null, profit: null, notes: null,
  ...o,
} as BetRecordOut);

function renderBuy() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Buy />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  remote.isRemote = false;
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T15:30:00+09:00') });
  vi.mocked(fetchUpcomingRaces).mockResolvedValue({ races });
  vi.mocked(fetchRacesByDate).mockResolvedValue({ races });
  vi.mocked(fetchEdgeDay).mockResolvedValue({
    date: '2026-12-26',
    races: races.map((r) => picksFor(r.race_id, r === races[1] ? '2026-12-26 08:05:00' : '2026-12-26 15:05:00')),
  });
  vi.mocked(fetchBetList).mockResolvedValue({ total: 0, items: [] });
});
afterEach(() => vi.useRealTimers());

const section = async (name: string) =>
  within((await screen.findByRole('heading', { name })).closest('section')!);

describe('購入画面', () => {
  it('これから発走するレースを早い順に並べ、発走済みのレースは下に分ける', async () => {
    renderBuy();
    const open = await section('発走前のレース');
    expect((await open.findAllByText(/^馬\d+$/)).map((x) => x.textContent)).toEqual(['馬11', '馬12']);
    expect(open.getByText('発走まで10分')).toBeInTheDocument();
    expect((await section('発走済みのレース')).getByText('馬01')).toBeInTheDocument();
  });

  it('古いオッズで計算した候補を、警告の色にする', async () => {
    renderBuy();
    expect(await screen.findByText(/^08:05 時点のオッズで計算した暫定の候補/)).toHaveClass('text-warning');
    expect(screen.getByText(/^15:05 時点のオッズで計算した暫定の候補/)).not.toHaveClass('text-warning');
  });

  it('設定した金額で記録する', async () => {
    vi.mocked(createBet).mockResolvedValue(bet());
    const user = userEvent.setup();
    renderBuy();
    const stake = await screen.findByLabelText('1点の金額');
    await user.clear(stake);
    await user.type(stake, '550{Enter}');
    expect(stake).toHaveValue('500');
    await user.click((await screen.findAllByRole('button', { name: /の購入を記録/ }))[0]);
    expect(createBet).toHaveBeenCalledWith({
      race_id: races[2].race_id, bet_type: '複勝', combo: '5', stake: 500, source: 'recommendation',
    });
  });

  it('記録した馬券は、残りの予算から引き、もう一度記録するボタンを出さない', async () => {
    vi.mocked(fetchBetList).mockResolvedValue({ total: 1, items: [bet()] });
    renderBuy();
    expect(await screen.findByText('記録済み')).toBeInTheDocument();
    expect(screen.getByText('2,700 円')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '中山11R 複勝 5 の記録を削除' }));
    expect(deleteBets).toHaveBeenCalledWith([7]);
  });

  it('発走 6 分前のオッズで選んだ候補は、確定した候補と示す', async () => {
    vi.mocked(fetchEdgeDay).mockResolvedValue({
      date: '2026-12-26', races: [{ ...picksFor(races[2].race_id, '2026-12-26 15:33:00'), odds: 'fixed', minutes_before: 7 }],
    });
    renderBuy();
    expect(await screen.findByText('15:33 時点のオッズで確定した候補')).toBeInTheDocument();
    // 発走済みのレースは、計算を待つ数に含めない
    expect(screen.getByText(/^発走前のレースのうち 1 レースは/)).toBeInTheDocument();
  });

  it('三連複は試験中と示し、馬番の組で記録する', async () => {
    const trio = [{ numbers: [3, 5, 12], odds: 42.1, p: 0.03, ev: 1.26, paid: null }];
    vi.mocked(fetchEdgeDay).mockResolvedValue({
      date: '2026-12-26',
      races: [{ ...picksFor(races[2].race_id, '2026-12-26 15:05:00'), runners: [edgeRunner({})], trio }],
    });
    vi.mocked(createBet).mockResolvedValue(bet());
    renderBuy();
    const open = await section('発走前のレース');
    expect(await open.findByText('試験中')).toBeInTheDocument();
    await userEvent.click(open.getByRole('button', { name: '三連複 3-5-12の購入を記録' }));
    expect(createBet).toHaveBeenCalledWith(
      expect.objectContaining({ race_id: races[2].race_id, bet_type: '三連複', combo: '3-5-12' })
    );
  });

  it('過ぎた日は選ばない', async () => {
    vi.mocked(fetchUpcomingRaces).mockResolvedValue({ races: [race(1, null, '2026-12-25')] });
    renderBuy();
    expect(await screen.findByText('7日先までの出馬表はまだありません')).toBeInTheDocument();
  });

  it('公開用の画面を閲覧用のパスワードで開くと、候補だけが見える', async () => {
    remote.isRemote = true;
    vi.mocked(fetchHealth).mockResolvedValue({
      status: 'ok', version: '', db_path: '', role: 'viewer', synced_at: '2026-12-26T04:00:00Z',
    });
    renderBuy();
    expect(await screen.findByText('馬11')).toBeInTheDocument();
    expect(await screen.findByText(/2時間30分前に更新しました。PC が起動しているか/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /の購入を記録/ })).toBeNull();
    expect(screen.queryByText('購入した馬券')).toBeNull();
    expect(fetchBetList).not.toHaveBeenCalled();
  });
});
