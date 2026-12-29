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
  deleteBets: vi.fn(),
  fetchBets: vi.fn(),
  fetchEdgeDay: vi.fn(),
  fetchHealth: vi.fn(),
  fetchRaceDetail: vi.fn(),
  fetchRacesByDate: vi.fn(),
  fetchRacesCalendar: vi.fn().mockResolvedValue({ days: [] }),
  formatErrorMessage: vi.fn().mockResolvedValue('エラー'),
  isNotFoundError: vi.fn().mockReturnValue(false),
}));

import { createBetsBulk, deleteBets, fetchBets, fetchEdgeDay, fetchRaceDetail, fetchRacesByDate } from '../lib/api';

const races = [raceOf(8, '13:50'), raceOf(9, '14:25')];
const edge: EdgeRace = {
  race_id: races[0].race_id,
  source: 'model',
  odds: 'fixed',
  odds_at: '2026-12-26 13:43:00',
  runners: [edgeRunner({ post_position: 2, pick_win: true, ev_win: 1.2, stake_win: 300 }), edgeRunner({ post_position: 3 })],
  combos: [{ bet: 'trio', numbers: [1, 2, 4], price: 42, stake: 100, ev: 1.3, paid: null }],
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
  vi.mocked(deleteBets).mockResolvedValue(undefined as never);
});

const add = () => userEvent.click(button('追加する'));
const list = () => within(screen.getByRole('list', { name: '記録する馬券' }));
/** 一覧の馬券。 */
const items = () => list().getAllByRole('button').map((b) => b.getAttribute('aria-label')).filter((x) => !x!.endsWith('を削除'));

describe('購入の記録', () => {
  it('馬と金額を選んで一覧に追加し、最後に 1 回で記録する', async () => {
    const user = await open();
    expect(button('追加する')).toBeDisabled();
    expect(button('記録する')).toBeDisabled();
    await user.click(button('2番 馬2 単勝'));
    await user.click(button('2番 馬2 複勝'));
    await user.click(button('3番 馬3 複勝'));
    const stake = screen.getByLabelText('1点の金額');
    await user.clear(stake);
    // 欄を離れずに追加しても、入力した金額 (100 円単位) にする
    await user.type(stake, '480');
    await add();
    expect(items()).toEqual(['中山8R 単勝 2 1点 各500円', '中山8R 複勝 2,3 2点 各500円']);
    // 追加した馬の選択は残さない
    expect(button('2番 馬2 単勝')).toHaveAttribute('aria-pressed', 'false');
    await user.click(button('記録する'));
    expect(sent()).toEqual([
      {
        race_id: races[0].race_id,
        points: [
          { bet_type: '単勝', combo: '2', stake: 500, source: 'recommendation' },
          { bet_type: '複勝', combo: '2', stake: 500, source: 'manual' },
          { bet_type: '複勝', combo: '3', stake: 500, source: 'manual' },
        ],
      },
    ]);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('レースを移っても一覧は残り、まとめて記録する', async () => {
    const user = await open();
    await user.click(button('1番 馬1 複勝'));
    await user.click(button('1点の金額を増やす'));
    await add();
    await user.click(button(/^中山9R/));
    await user.click(await screen.findByRole('button', { name: '4番 馬4 複勝' }));
    // 1 点の金額は、次のレースにも引き継ぐ
    await add();
    expect(items()).toEqual(['中山9R 複勝 4 1点 各200円', '中山8R 複勝 1 1点 各200円']);
    // 前のレースの馬券を押すと、そのレースに戻って選び直せる
    await user.click(button('中山8R 複勝 1 1点 各200円'));
    expect(await screen.findByRole('button', { name: '1番 馬1 複勝' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(button('記録する'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent()).toEqual([
      { race_id: races[0].race_id, points: [{ bet_type: '複勝', combo: '1', stake: 200, source: 'manual' }] },
      { race_id: races[1].race_id, points: [{ bet_type: '複勝', combo: '4', stake: 200, source: 'manual' }] },
    ]);
  });

  it('途中で失敗したら、記録できたレースのみを一覧から外す', async () => {
    vi.mocked(createBetsBulk).mockResolvedValueOnce({ total: 1, items: [] }).mockRejectedValueOnce(new Error('500'));
    const user = await open();
    await user.click(button('1番 馬1 単勝'));
    await add();
    await user.click(button(/^中山9R/));
    await user.click(await screen.findByRole('button', { name: '4番 馬4 単勝' }));
    await add();
    await user.click(button('記録する'));
    await waitFor(() => expect(button('記録する')).toBeEnabled());
    const [first, second] = sent().map((b) => b.race_id);
    await user.click(button('記録する'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent().map((b) => b.race_id)).toEqual([first, second, second]);
  });

  it('記録していない馬券があるときは、閉じる前に確認する', async () => {
    const user = await open();
    await user.click(button('1番 馬1 単勝'));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('alert')).toHaveTextContent('まだ記録していない馬券があります。');
    expect(onClose).not.toHaveBeenCalled();
    await user.click(button('入力に戻る'));
    await add();
    await user.click(button('キャンセル'));
    await user.click(button('記録せずに閉じる'));
    expect(onClose).toHaveBeenCalled();
    expect(sent()).toEqual([]);
  });

  it('選んだまま追加していない馬券があるときは、記録する前に確認する', async () => {
    const user = await open();
    await user.click(button('1番 馬1 単勝'));
    await add();
    await user.click(button('2番 馬2 単勝'));
    await user.click(button('記録する'));
    expect(screen.getByRole('alert')).toHaveTextContent('追加していない馬券があります。');
    expect(sent()).toEqual([]);
    await user.click(button('このまま記録する'));
    expect(sent()[0].points.map((p) => p.combo)).toEqual(['1']);
  });

  it('開催日はカレンダーから選び、Esc ではカレンダーのみを閉じる', async () => {
    const user = await open();
    await user.click(button('開催日 2026/12/26 (土)'));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: '開催日を選ぶ' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await user.click(button('開催日 2026/12/26 (土)'));
    await user.click(await screen.findByRole('button', { name: /^12月20日/ }));
    expect(button('開催日 2026/12/20 (日)')).toBeInTheDocument();
    expect(fetchRacesByDate).toHaveBeenLastCalledWith('2026-12-20');
  });

  it('購入候補から開くと、候補を推奨の購入額で選んである', async () => {
    const user = await open({
      preset: {
        race: races[0],
        candidates: [{ type: '単勝', combo: '2', ev: 1.2, stake: 300 }, { type: '三連複', combo: '1-2-4', ev: 1.3, stake: 200 }],
      },
    });
    expect(items()).toEqual(['中山8R 単勝 2 1点 各300円', '中山8R 三連複 1-2-4 1点 各200円']);
    await user.click(button('中山8R 単勝 2を削除'));
    await user.click(button('中山8R 三連複 1-2-4 1点 各200円'));
    await user.click(button('1点の金額を増やす'));
    await user.click(button('変更する'));
    await user.click(button('記録する'));
    expect(sent()[0].points).toEqual([{ bet_type: '三連複', combo: '1-2-4', stake: 300, source: 'recommendation' }]);
  });

  it('購入候補と、記録済みの馬券は示さない', async () => {
    vi.mocked(fetchBets).mockResolvedValue({
      total: 1, items: [betOf({ race_id: races[0].race_id, bet_type: '単勝', combo: '2' })],
    });
    await open();
    expect(await screen.findByRole('button', { name: '中山8R' })).toHaveAttribute('aria-pressed', 'true');
    expect(button('中山9R')).toHaveTextContent(/^9R$/);
    expect(screen.queryByText(/候補|購入済|記録済/)).toBeNull();
  });

  it('馬連のボックスは、選んだ馬の組をすべて記録する', async () => {
    const user = await open();
    await user.click(button('馬連'));
    await user.click(button('ボックス'));
    await user.click(button('1番 馬1 選択'));
    expect(screen.getByText('2頭以上選ぶと、買い目ができます。')).toBeInTheDocument();
    await user.click(button('選択の馬をすべて選ぶ'));
    await add();
    await user.click(button('記録する'));
    expect(sent()[0].points.map((p) => p.combo)).toEqual(['1-2', '1-3', '1-4', '2-3', '2-4', '3-4']);
  });

  it('同じ券種で続けて追加し、一覧から選んで変更できる', async () => {
    const user = await open();
    await user.click(button('馬連'));
    await user.click(button('1番 馬1 1頭目'));
    await user.click(button('2番 馬2 2頭目'));
    await add();
    expect(button('1番 馬1 1頭目')).toHaveAttribute('aria-pressed', 'false');
    await user.click(button('3番 馬3 1頭目'));
    await user.click(button('4番 馬4 2頭目'));
    await add();
    // 一覧の馬券を押すと、その馬が選ばれ、ボタンが「変更する」になる
    await user.click(button('中山8R 馬連 1-2 1点 各100円'));
    expect(button('中山8R 馬連 1-2 1点 各100円')).toHaveAttribute('aria-pressed', 'true');
    expect(button('1番 馬1 1頭目')).toHaveAttribute('aria-pressed', 'true');
    expect(button('変更する')).toBeDisabled();
    await user.click(button('3番 馬3 2頭目'));
    await user.click(button('1点の金額を増やす'));
    await user.click(button('変更する'));
    expect(items()).toEqual(['中山8R 馬連 1 - 2,3 2点 各200円', '中山8R 馬連 3-4 1点 各100円']);
    expect(button('追加する')).toBeInTheDocument();
    // 変更中に券種を押すと、新しい馬券を選び始める
    await user.click(button('中山8R 馬連 3-4 1点 各100円'));
    await user.click(button('馬連'));
    expect(button('3番 馬3 1頭目')).toHaveAttribute('aria-pressed', 'false');
    expect(button('追加する')).toBeInTheDocument();
    await user.click(button('記録する'));
    expect(sent()[0].points.map((p) => [p.combo, p.stake])).toEqual([['1-2', 200], ['1-3', 200], ['3-4', 100]]);
  });

  it('記録に失敗したら、一覧を残したまま開いておく', async () => {
    vi.mocked(createBetsBulk).mockRejectedValue(new Error('500'));
    const user = await open();
    await user.click(button('1番 馬1 単勝'));
    await add();
    await user.click(button('記録する'));
    await waitFor(() => expect(button('記録する')).toBeEnabled());
    expect(items()).toEqual(['中山8R 単勝 1 1点 各100円']);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('購入した馬券の編集', () => {
  const race_id = races[0].race_id;
  const bets = [
    betOf({ race_id, bet_type: '単勝', combo: '2', stake: 300, source: 'recommendation' }),
    betOf({ race_id, bet_type: '複勝', combo: '3', stake: 200 }),
    betOf({ race_id: races[1].race_id, bet_type: '単勝', combo: '1' }),
  ];
  const edit = () => {
    vi.mocked(fetchBets).mockResolvedValue({ total: bets.length, items: bets });
    return open({ edit: true });
  };

  it('いまの馬券を一覧に入れて開き、変えた分だけを置き換える', async () => {
    const user = await edit();
    expect(screen.getByRole('dialog', { name: '購入した馬券を編集' })).toBeInTheDocument();
    // 編集中にほかのレースへは移らない
    expect(screen.queryByRole('button', { name: /^中山9R/ })).toBeNull();
    expect(items()).toEqual(['中山8R 単勝 2 1点 各300円', '中山8R 複勝 3 1点 各200円']);
    expect(button('2番 馬2 単勝')).toHaveAttribute('aria-pressed', 'false');
    expect(button('保存する')).toBeDisabled();
    await user.click(button('中山8R 単勝 2 1点 各300円'));
    await user.click(button('1点の金額を増やす'));
    await user.click(button('変更する'));
    await user.click(button('4番 馬4 複勝'));
    await add();
    await user.click(button('保存する'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent()).toEqual([{
      race_id,
      replace_ids: [bets[0].id],
      points: [
        { bet_type: '単勝', combo: '2', stake: 400, source: 'recommendation' },
        { bet_type: '複勝', combo: '4', stake: 100, source: 'manual' },
      ],
    }]);
  });

  it('馬券をすべて一覧から消すと、削除のボタンに変わる', async () => {
    const user = await edit();
    await user.click(button('中山8R 単勝 2を削除'));
    await user.click(button('中山8R 複勝 3を削除'));
    await user.click(button('2点を削除'));
    await waitFor(() => expect(deleteBets).toHaveBeenCalledWith([bets[0].id, bets[1].id]));
    expect(createBetsBulk).not.toHaveBeenCalled();
  });

  it('変更を保存していないときだけ、閉じる前に確認する', async () => {
    const user = await edit();
    await user.click(button('中山8R 単勝 2を削除'));
    await user.click(button('キャンセル'));
    expect(screen.getByRole('alert')).toHaveTextContent('変更を保存していません。');
    await user.click(button('編集に戻る'));
    await user.click(button('2番 馬2 単勝'));
    await user.click(button('1点の金額を増やす'));
    await user.click(button('1点の金額を増やす'));
    await add();
    await user.click(button('キャンセル'));
    expect(onClose).toHaveBeenCalled();
  });
});
