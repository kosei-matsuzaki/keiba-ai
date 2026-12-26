import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { BetRecorder, type RecordTarget } from '../components/BetRecorder';
import type { EdgeRace } from '../types/api';
import { betOf, detailOf, RACE_DAY, raceOf } from './betFixture';
import { edgeRunner } from './edgeFixture';

vi.mock('../lib/api', () => ({
  createBetsBulk: vi.fn(),
  fetchBets: vi.fn(),
  fetchEdgeDay: vi.fn(),
  fetchHealth: vi.fn(),
  fetchRaceDetail: vi.fn(),
  fetchRacesByDate: vi.fn(),
  formatErrorMessage: vi.fn().mockResolvedValue('エラー'),
  isNotFoundError: vi.fn().mockReturnValue(false),
}));

import { createBetsBulk, fetchBets, fetchEdgeDay, fetchRaceDetail, fetchRacesByDate } from '../lib/api';

const races = [raceOf(8, '13:50'), raceOf(9, '14:25')];
const edge: EdgeRace = {
  race_id: races[0].race_id,
  source: 'model',
  variant: 'win_place',
  odds: 'fixed',
  odds_at: '2026-12-26 13:43:00',
  runners: [edgeRunner({ post_position: 2, pick_win: true, ev_win: 1.2 }), edgeRunner({ post_position: 3 })],
  trio: [{ numbers: [1, 2, 4], odds: 42, p: 0.03, ev: 1.3, paid: null }],
};
const onClose = vi.fn();

async function open(target: Partial<RecordTarget> = {}) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <BetRecorder target={{ date: RACE_DAY, raceId: races[0].race_id, ...target }} onClose={onClose} />
    </QueryClientProvider>
  );
  await screen.findByRole('table', { name: '馬の選択' });
  return userEvent.setup();
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const sent = () => vi.mocked(createBetsBulk).mock.calls.map(([body]) => body);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchRacesByDate).mockResolvedValue({ races });
  vi.mocked(fetchRaceDetail).mockImplementation(async (id) => detailOf(races.find((r) => r.race_id === id)!));
  vi.mocked(fetchEdgeDay).mockResolvedValue({ date: RACE_DAY, races: [edge] });
  vi.mocked(fetchBets).mockResolvedValue({ total: 0, items: [] });
  vi.mocked(createBetsBulk).mockResolvedValue({ total: 1, items: [] });
});

describe('購入の記録', () => {
  it('1 レースの単勝と複勝を、券種ごとの金額で 1 回で記録する', async () => {
    const user = await open();
    expect(button('記録する')).toBeDisabled();
    await user.click(button('2番 馬2 単勝'));
    await user.click(button('2番 馬2 複勝'));
    await user.click(button('3番 馬3 複勝'));
    const stake = screen.getByLabelText('複勝の1点の金額');
    await user.clear(stake);
    // 欄を離れずに記録しても、入力した金額 (100 円単位) で送る
    await user.type(stake, '480');
    await user.click(button('記録する'));
    expect(sent()).toEqual([
      {
        race_id: races[0].race_id,
        points: [
          { bet_type: '単勝', combo: '2', stake: 100, source: 'recommendation' },
          { bet_type: '複勝', combo: '2', stake: 500, source: 'manual' },
          { bet_type: '複勝', combo: '3', stake: 500, source: 'manual' },
        ],
      },
    ]);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('記録したあと次のレースに移り、選んだ馬は外し、金額は引き継ぐ', async () => {
    const user = await open();
    await user.click(button('1番 馬1 複勝'));
    await user.click(button('複勝の1点の金額を増やす'));
    await user.click(button('記録して 中山9R へ'));
    await waitFor(() => expect(button('中山9R')).toHaveAttribute('aria-pressed', 'true'));
    expect(onClose).not.toHaveBeenCalled();
    expect(button('記録する')).toBeDisabled();
    await user.click(await screen.findByRole('button', { name: '4番 馬4 複勝' }));
    expect(screen.getByLabelText('複勝の1点の金額')).toHaveValue('200');
    // 最後のレースでは、次へ進むボタンを出さない
    expect(screen.queryByRole('button', { name: /^記録して/ })).toBeNull();
  });

  it('購入候補から開くと候補を選んであり、記録済みの候補は除く', async () => {
    vi.mocked(fetchBets).mockResolvedValue({
      total: 1, items: [betOf({ race_id: races[0].race_id, bet_type: '単勝', combo: '2' })],
    });
    const user = await open({
      candidates: [{ type: '単勝', combo: '2', ev: 1.2 }, { type: '三連複', combo: '1-2-4', ev: 1.3 }],
    });
    const group = within(screen.getByRole('group', { name: '購入候補' }));
    await waitFor(() => expect(screen.getByText('記録済み: 単勝 2')).toBeInTheDocument());
    expect(group.getByRole('button', { name: /^三連複 1-2-4/ })).toHaveAttribute('aria-pressed', 'true');
    expect(group.getByRole('button', { name: /^単勝 2/ })).toHaveAttribute('aria-pressed', 'false');
    await user.click(button('記録する'));
    expect(sent()[0].points).toEqual([{ bet_type: '三連複', combo: '1-2-4', stake: 100, source: 'recommendation' }]);
  });

  it('馬連のボックスは、選んだ馬の組をすべて記録する', async () => {
    const user = await open();
    await user.click(button('馬連'));
    await user.click(button('ボックス'));
    await user.click(button('1番 馬1 選択'));
    expect(screen.getByText('2頭以上選ぶと、買い目ができます。')).toBeInTheDocument();
    await user.click(button('選択の馬をすべて選ぶ'));
    await user.click(button('記録する'));
    expect(sent()[0].points.map((p) => p.combo)).toEqual(['1-2', '1-3', '1-4', '2-3', '2-4', '3-4']);
  });

  it('記録に失敗したら、選択を残したまま開いておく', async () => {
    vi.mocked(createBetsBulk).mockRejectedValue(new Error('500'));
    const user = await open();
    await user.click(button('1番 馬1 単勝'));
    await user.click(button('記録する'));
    await waitFor(() => expect(button('記録する')).toBeEnabled());
    expect(button('1番 馬1 単勝')).toHaveAttribute('aria-pressed', 'true');
    expect(onClose).not.toHaveBeenCalled();
  });
});
