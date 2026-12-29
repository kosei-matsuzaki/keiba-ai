import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import { Buy } from '../routes/Buy';
import { betOf, detailOf, RACE_DAY, raceOf } from './betFixture';
import { edgeRunner } from './edgeFixture';

vi.mock('../lib/api', () => ({
  deleteBets: vi.fn(),
  fetchBets: vi.fn(),
  fetchDataCoverage: vi.fn(),
  fetchEdgeDay: vi.fn(),
  fetchEdgeReport: vi.fn(),
  fetchHealth: vi.fn(),
  fetchRaceDetail: vi.fn(),
  fetchRacesByDate: vi.fn(),
  fetchRacesCalendar: vi.fn().mockResolvedValue({ days: [] }),
  fetchSchedule: vi.fn().mockResolvedValue({ days: [] }),
  fetchUpcomingRaces: vi.fn(),
  formatErrorMessage: vi.fn().mockResolvedValue('エラー'),
  isNotFoundError: vi.fn().mockReturnValue(false),
}));
const remote = vi.hoisted(() => ({ isRemote: false }));
vi.mock('../lib/remote', () => remote);

import {
  fetchBets,
  fetchDataCoverage,
  fetchEdgeDay,
  fetchEdgeReport,
  fetchHealth,
  fetchRaceDetail,
  fetchRacesByDate,
  fetchSchedule,
  fetchUpcomingRaces,
} from '../lib/api';

const races = [raceOf(1, '10:05'), raceOf(12, '16:20'), raceOf(11, '15:40')];
const picksFor = (race_id: string, odds_at: string) => ({
  race_id,
  source: 'model' as const,
  odds: 'live' as const,
  odds_at,
  runners: [edgeRunner({ post_position: 5, horse_name: `馬${race_id.slice(-2)}`, pick_place: true, ev_place: 1.12 })],
});

function renderBuy(path = '/buy') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Buy />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  remote.isRemote = false;
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T15:30:00+09:00') });
  vi.mocked(fetchUpcomingRaces).mockResolvedValue({ races });
  vi.mocked(fetchDataCoverage).mockResolvedValue({ last_date: RACE_DAY } as never);
  vi.mocked(fetchRacesByDate).mockResolvedValue({ races });
  vi.mocked(fetchRaceDetail).mockImplementation(async (id) => detailOf(races.find((r) => r.race_id === id)!, 6));
  vi.mocked(fetchEdgeDay).mockResolvedValue({
    date: RACE_DAY,
    races: races.map((r) => picksFor(r.race_id, r === races[1] ? '2026-12-26 08:05:00' : '2026-12-26 15:05:00')),
  });
  vi.mocked(fetchBets).mockResolvedValue({ total: 0, items: [] });
  vi.mocked(fetchEdgeReport).mockRejectedValue(new Error('404'));
});
afterEach(() => vi.useRealTimers());

const section = async (name: string) =>
  within((await screen.findByRole('heading', { name })).closest('section')!);

describe('購入画面', () => {
  it('これから発走するレースを早い順に並べ、発走済みのレースは下に分ける', async () => {
    renderBuy();
    const open = await section('発走前');
    expect((await open.findAllByText(/^馬\d+$/)).map((x) => x.textContent)).toEqual(['馬11', '馬12']);
    expect(open.getByText('発走まで10分')).toBeInTheDocument();
    expect((await section('発走済み')).getByText('馬01')).toBeInTheDocument();
  });

  it('古いオッズで計算した候補を、警告の色にする', async () => {
    renderBuy();
    expect(await screen.findByText(/^08:05 時点の暫定/)).toHaveClass('text-warning');
    expect(screen.getByText(/^15:05 時点の暫定/)).not.toHaveClass('text-warning');
  });

  it('レースからは、その場で記録せずにレースの画面へ移る', async () => {
    renderBuy();
    expect(await screen.findByRole('link', { name: '中山11R の詳細' })).toHaveAttribute(
      'href', `/race/${races[2].race_id}?date=${RACE_DAY}`
    );
    expect(screen.getAllByRole('button', { name: /記録/ })).toHaveLength(1);
  });

  it('当日の候補と同じ条件で検証した回収率を、近年の分と合わせて示す', async () => {
    const bet = (roi: number, recent: number) => ({ chosen: { roi }, recent: { roi: recent } });
    vi.mocked(fetchEdgeReport).mockResolvedValue({
      first_year: 2018, recent_from: 2023, minutes: 6,
      bets: { win: bet(1.08, 0.9), place: bet(1.03, 1) },
      combos: {
        first_year: 2012,
        bets: { quinella: bet(1.09, 0.99), exacta: bet(1.1, 0.89), trio: bet(1.07, 1.1), trifecta: bet(1.13, 1.2) },
      },
    } as never);
    renderBuy();
    expect(await screen.findByText('2018年以降 単勝 108%・複勝 103%')).toBeInTheDocument();
    expect(screen.getByText('2023年以降 単勝 90%・複勝 100%')).toBeInTheDocument();
    expect(screen.getByText('2012年以降 馬連 109%・馬単 110%・三連複 107%・三連単 113%')).toBeInTheDocument();
  });

  it('購入した候補には金額を添え、この日の記録だけをまとめる', async () => {
    vi.mocked(fetchBets).mockResolvedValue({
      total: 2, items: [betOf({ stake: 300 }), betOf({ race_id: '202606050711', paid: 0 })],
    });
    renderBuy();
    expect(await (await section('発走前')).findByText('記録 300円')).toBeInTheDocument();
    const mine = await section('購入した馬券');
    expect(mine.getAllByRole('link').map((x) => x.textContent)).toEqual(['中山11R']);
  });

  it('発走 6 分前のオッズで選んだ候補は、確定した候補と示す', async () => {
    vi.mocked(fetchEdgeDay).mockResolvedValue({
      date: RACE_DAY, races: [{ ...picksFor(races[2].race_id, '2026-12-26 15:33:00'), odds: 'fixed', minutes_before: 7 }],
    });
    renderBuy();
    expect(await screen.findByText('15:33 のオッズで確定')).toBeInTheDocument();
    // 発走済みのレースは、計算を待つ数に含めない
    expect(screen.getByText('オッズ待ち 1レース')).toBeInTheDocument();
  });

  it('前日までのオッズしか無いレースは、当日のオッズを待つことを示す', async () => {
    vi.setSystemTime(new Date('2026-12-25T21:00:00+09:00'));
    vi.mocked(fetchEdgeDay).mockResolvedValue({
      date: RACE_DAY,
      races: races.map((r) => ({ ...picksFor(r.race_id, '2026-12-25 20:55:00'), runners: [edgeRunner({})] })),
    });
    renderBuy(`/buy?date=${RACE_DAY}`);
    expect(await screen.findByText('当日のオッズが発表されると、購入候補を表示します。')).toBeInTheDocument();
    expect(screen.queryByText('購入候補はありません。')).toBeNull();
  });

  it('連系は試験中と示し、購入額を添える', async () => {
    const combos = [{ bet: 'exacta' as const, numbers: [12, 3], price: 42.1, ev: 1.26, stake: 100, paid: null }];
    vi.mocked(fetchEdgeDay).mockResolvedValue({
      date: RACE_DAY,
      races: [{ ...picksFor(races[2].race_id, '2026-12-26 15:05:00'), runners: [edgeRunner({})], combos }],
    });
    renderBuy();
    const open = await section('発走前');
    expect(await open.findByText('試験中')).toBeInTheDocument();
    expect(open.getByText('馬単').closest('li')).toHaveTextContent('想定オッズ 42.1倍期待値1.26購入額100円');
  });

  it('開催の無い日は今日を開いて次の開催を示し、記録の画面は最後の開催日で開く', async () => {
    vi.setSystemTime(new Date('2026-12-29T10:00:00+09:00'));
    vi.mocked(fetchUpcomingRaces).mockResolvedValue({ races: [] });
    vi.mocked(fetchRacesByDate).mockImplementation(async (date) => ({ races: date === '2026-12-29' ? [] : races }));
    vi.mocked(fetchEdgeDay).mockRejectedValue(new Error('404'));
    vi.mocked(fetchSchedule).mockResolvedValue({ days: [{ date: '2027-01-04', courses: ['中山', '京都'], graded: [] }] });
    renderBuy();
    expect(await screen.findByRole('heading', { name: '12/29 (火) の購入候補' })).toBeInTheDocument();
    expect(await screen.findByText('次の開催')).toBeInTheDocument();
    expect(screen.getByText('1/4 (月)')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '購入を記録' }));
    expect(await screen.findByRole('button', { name: '開催日 2026/12/26 (土)' })).toBeInTheDocument();
  });

  it('出馬表のある次の開催日へ、ボタンで移り、今日へ戻れる', async () => {
    vi.setSystemTime(new Date('2026-12-25T10:00:00+09:00'));
    vi.mocked(fetchRacesByDate).mockImplementation(async (date) => ({ races: date === RACE_DAY ? races : [] }));
    renderBuy();
    await userEvent.click(await screen.findByRole('button', { name: '12/26 (土)' }));
    expect(await screen.findByText('馬11')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '12/25 (金)' }));
    expect(await screen.findByRole('heading', { name: '12/25 (金) の購入候補' })).toBeInTheDocument();
  });

  it('?date= で過去の開催日を開き、候補の成績を示す', async () => {
    const past = raceOf(3, '11:00', '2026-12-20');
    vi.mocked(fetchRacesByDate).mockResolvedValue({ races: [past] });
    vi.mocked(fetchEdgeDay).mockResolvedValue({
      date: '2026-12-20',
      races: [{
        ...picksFor(past.race_id, '2026-12-20 10:54:00'), source: 'walkforward', odds: 'fixed',
        runners: [edgeRunner({ post_position: 5, horse_name: '的中した馬', pick_place: true, stake_place: 200, return_place: 240 })],
        combos: [{ bet: 'trifecta', numbers: [5, 1, 2], price: 90, ev: 1.1, stake: 100, paid: 0 }],
      }],
    });
    renderBuy('/buy?date=2026-12-20');
    const closed = await section('発走済み');
    expect(await closed.findByText('的中した馬')).toBeInTheDocument();
    expect(closed.getByText('480円')).toBeInTheDocument();
    expect(closed.getByText('240%')).toBeInTheDocument();
    // 試験中の連系は、単勝・複勝と分けて集計する
    expect(closed.getByText('0%').closest('p')).toHaveTextContent('試験中1点中 0点的中');
    expect(screen.queryByRole('heading', { name: '発走前' })).toBeNull();
  });

  it('公開用の画面を閲覧用のパスワードで開くと、候補だけが見える', async () => {
    remote.isRemote = true;
    vi.mocked(fetchHealth).mockResolvedValue({
      status: 'ok', version: '', db_path: '', role: 'viewer', synced_at: '2026-12-26T04:00:00Z',
    });
    renderBuy();
    expect(await screen.findByText('馬11')).toBeInTheDocument();
    expect(await screen.findByText(/2時間30分前に更新しました。PC が起動しているか/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /購入を記録/ })).toBeNull();
    expect(screen.queryByText('購入した馬券')).toBeNull();
    expect(fetchBets).not.toHaveBeenCalled();
  });
});
