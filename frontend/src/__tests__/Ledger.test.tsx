import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import { Ledger } from '../routes/Ledger';
import { betOf, detailOf, raceOf } from './betFixture';

vi.mock('../lib/api', () => ({
  createBetsBulk: vi.fn(),
  deleteBets: vi.fn(),
  fetchBets: vi.fn(),
  fetchDataCoverage: vi.fn(),
  fetchEdgeDay: vi.fn().mockRejectedValue(new Error('404')),
  fetchHealth: vi.fn(),
  fetchRaceDetail: vi.fn(),
  fetchRacesByDate: vi.fn(),
  fetchUpcomingRaces: vi.fn().mockResolvedValue({ races: [] }),
  formatErrorMessage: vi.fn().mockResolvedValue('エラー'),
  isNotFoundError: vi.fn().mockReturnValue(false),
}));

import { deleteBets, fetchBets, fetchDataCoverage, fetchRaceDetail, fetchRacesByDate } from '../lib/api';

const race = betOf().race!;
const before = { ...race, date: '2026-12-20', course: '阪神' };
const bets = [
  betOf({ bet_type: '単勝', combo: '5', paid: 0 }),
  betOf({ bet_type: '複勝', combo: '5', paid: 150 }),
  betOf({ bet_type: '複勝', combo: '7', paid: 0 }),
  betOf({ race_id: '202606050812', bet_type: '三連複', combo: '1-2-3' }),
  betOf({ race_id: '202609060611', bet_type: '複勝', combo: '3', paid: 400, race: before }),
];

function show(items = bets) {
  vi.mocked(fetchBets).mockResolvedValue({ total: items.length, items });
  return open();
}
function open() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <Ledger />
      </MemoryRouter>
    </QueryClientProvider>
  );
  return userEvent.setup();
}
const totals = (label: string) =>
  screen.getAllByText(label).find((x) => x.tagName === 'DT')!.nextElementSibling!.textContent;
const day = (name: RegExp) => screen.getByRole('button', { name });
/** 12/26 の明細を開く。 */
const unfold = async (user: ReturnType<typeof show>) => {
  await screen.findByText('購入明細');
  await user.click(day(/12\/26/));
};

beforeEach(() => {
  vi.mocked(deleteBets).mockReset().mockResolvedValue(undefined as never);
  vi.mocked(fetchDataCoverage).mockResolvedValue({ last_date: '2026-12-26' } as never);
  vi.mocked(fetchRacesByDate).mockResolvedValue({ races: [raceOf(11, '15:40')] });
  vi.mocked(fetchRaceDetail).mockResolvedValue(detailOf(raceOf(11, '15:40')));
});

describe('収支', () => {
  it('確定した馬券の成績を示し、結果待ちは別に数える', async () => {
    show();
    expect(await screen.findByRole('heading', { name: '収支' })).toBeInTheDocument();
    await screen.findByText('購入明細');
    expect(totals('回収率')).toBe('137.5%');
    expect(totals('収支')).toBe('+150円');
    expect(totals('点数')).toBe('4');
    expect(screen.getByText('購入 400円・払戻 550円')).toBeInTheDocument();
    expect(screen.getByText('ほかに結果待ち 1点')).toBeInTheDocument();
  });

  it('明細は開催日ごとに畳み、押した日だけを開く', async () => {
    const user = show();
    await screen.findByText('購入明細');
    expect(day(/12\/26.*2レース・4点/)).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: '中山11R' })).toBeNull();
    await user.click(day(/12\/26/));
    expect(screen.getByRole('link', { name: '中山11R' })).toHaveAttribute('href', '/race/202606050811?date=2026-12-26');
    expect(screen.queryByRole('link', { name: '阪神11R' })).toBeNull();
    await user.click(day(/12\/20/));
    expect(screen.getByRole('link', { name: '阪神11R' })).toBeInTheDocument();
  });

  it('絞り込むと、成績と明細の両方に反映し、解除できる', async () => {
    const user = show();
    await screen.findByText('購入明細');
    const filters = within(screen.getByRole('group', { name: '絞り込み' }));
    await user.click(filters.getByRole('button', { name: '券種 すべて' }));
    const option = (name: string) => within(screen.getByRole('listbox', { name: '券種' })).getByRole('option', { name });
    expect(option('すべて')).toHaveAttribute('aria-selected', 'true');
    await user.click(option('複勝'));
    expect(totals('点数')).toBe('3');
    expect(day(/12\/26.*1レース・2点/)).toBeInTheDocument();
    expect(filters.getByRole('button', { name: '券種 複勝' })).toBeInTheDocument();
    await user.click(option('すべて'));
    expect(totals('点数')).toBe('4');
  });

  it('絞り込んでいても、編集ではそのレースの記録をすべて開き、まとめて削除できる', async () => {
    const user = show();
    await screen.findByText('購入明細');
    await user.click(screen.getByRole('button', { name: '券種 すべて' }));
    await user.click(screen.getByRole('option', { name: '複勝' }));
    await user.click(day(/12\/26/));
    await user.click(screen.getByRole('button', { name: '中山11R の馬券を編集' }));
    await user.click(await screen.findByRole('button', { name: '中山11R 単勝 5を削除' }));
    await user.click(screen.getByRole('button', { name: '中山11R 複勝 5,7を削除' }));
    await user.click(screen.getByRole('button', { name: '3点を削除' }));
    await waitFor(() => expect(deleteBets).toHaveBeenCalledWith(bets.slice(0, 3).map((b) => b.id)));
  });

  it('点数の多い券種は、買い方の形にまとめ、的中に含まれない馬を薄くする', async () => {
    const user = show(
      [2, 3].flatMap((a) => [1, 4, 5, 6].map((c) =>
        betOf({ bet_type: '三連単', combo: `${a}→${5 - a}→${c}`, paid: a === 3 && c === 5 ? 9000 : 0 })
      ))
    );
    await unfold(user);
    const first = screen.getByText('1着');
    const rows = [...first.closest('dl')!.children].map((x) => x.textContent);
    expect(rows).toEqual(['1着23', '2着23', '3着1456']);
    expect(screen.getByText('8点 各100円')).toBeInTheDocument();
    // 着順ごとに、的中した馬だけを残す (3→2→5)
    const clear = [...first.closest('dl')!.querySelectorAll('dd')].map((x) =>
      [...x.children].filter((n) => !n.classList.contains('opacity-30')).map((n) => n.textContent).join()
    );
    expect(clear).toEqual(['3', '2', '5']);
    expect(screen.getByText('的中 3→2→5')).toHaveClass('sr-only');
    expect(screen.queryByRole('button', { name: /表示/ })).toBeNull();
  });

  it('1 点ずつ並べる券種は、外れた買い目を薄くし、結果を待つ間は薄くしない', async () => {
    const user = show([
      betOf({ bet_type: '単勝', combo: '5', paid: 300 }), betOf({ bet_type: '単勝', combo: '7', paid: 0 }),
      betOf({ bet_type: 'ワイド', combo: '2-3' }),
    ]);
    await unfold(user);
    expect(screen.getByRole('img', { name: '5' })).not.toHaveClass('opacity-30');
    expect(screen.getByRole('img', { name: '7' })).toHaveClass('opacity-30');
    expect(screen.getByRole('img', { name: '2-3' })).not.toHaveClass('opacity-30');
  });

  it('まとめられない買い目が多ければ畳み、的中した買い目だけを見せる', async () => {
    const many = Array.from({ length: 8 }, (_, i) =>
      betOf({ bet_type: '馬連', combo: `${i * 2 + 1}-${i * 2 + 2}`, paid: i === 3 ? 900 : 0 })
    );
    const user = show(many);
    await unfold(user);
    expect(screen.getByRole('img', { name: '7-8' })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: '1-2' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'ほか7点を表示' }));
    expect(screen.getByRole('img', { name: '1-2' })).toBeInTheDocument();
  });

  it('記録が無ければ登録の方法を示し、最後の開催日で記録の画面を開く', async () => {
    const user = show([]);
    expect(await screen.findByText('購入の記録はまだありません')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '購入を記録' }));
    expect(await screen.findByRole('button', { name: '開催日 2026/12/26 (土)' })).toBeInTheDocument();
  });

  it('結果待ちの記録だけなら、成績の代わりにその旨を示す', async () => {
    show([bets[3]]);
    expect(await screen.findByText(/^1点が結果待ちです/)).toBeInTheDocument();
    expect(screen.queryByText('回収率')).toBeNull();
  });

  it('読み込めなければ、再試行できる', async () => {
    vi.mocked(fetchBets).mockRejectedValue(new Error('500'));
    const user = open();
    const retry = await screen.findByRole('button', { name: '再試行' });
    vi.mocked(fetchBets).mockResolvedValue({ total: bets.length, items: bets });
    await user.click(retry);
    expect(await screen.findByText('購入明細')).toBeInTheDocument();
  });
});
