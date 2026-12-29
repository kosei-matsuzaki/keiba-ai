import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Races } from '../routes/Races';
import type { UpcomingRacesResponse } from '../types/api';
import { betOf, detailOf, RACE_DAY, raceOf } from './betFixture';
import { edgeRunner } from './edgeFixture';

// カレンダーで日を選ぶ 1 画面構成（今週末 / Past のタブは廃止した）。
vi.mock('../lib/api', () => ({
  deleteBets: vi.fn(),
  fetchBets: vi.fn(),
  fetchEdgeDay: vi.fn(),
  fetchHealth: vi.fn(),
  fetchRaceDetail: vi.fn(),
  fetchUpcomingRaces: vi.fn(),
  fetchRacesByDate: vi.fn(),
  fetchRacesCalendar: vi.fn(),
  fetchDataCoverage: vi.fn(),
  fetchSchedule: vi.fn(),
  isNotFoundError: vi.fn().mockReturnValue(false),
  formatErrorMessage: vi.fn().mockResolvedValue('エラーが発生しました'),
}));

const remote = vi.hoisted(() => ({ isRemote: false }));
vi.mock('../lib/remote', () => remote);

import {
  fetchBets,
  fetchEdgeDay,
  fetchHealth,
  fetchRaceDetail,
  fetchUpcomingRaces,
  fetchRacesByDate,
  fetchRacesCalendar,
  fetchDataCoverage,
  fetchSchedule,
} from '../lib/api';

const WEEKEND_DATE = '2099-06-06';

const mockWeekend: UpcomingRacesResponse = {
  races: [
    {
      race_id: '209906010101',
      date: WEEKEND_DATE,
      course: '東京',
      surface: '芝',
      distance: 2400,
      race_class: 'G1',
      n_runners: 18,
      name: '日本ダービー',
    },
  ],
};

const mockDayRaces: UpcomingRacesResponse = {
  races: [
    {
      race_id: '209906010101',
      date: WEEKEND_DATE,
      course: '東京',
      surface: '芝',
      distance: 2400,
      race_class: 'G1',
      n_runners: 18,
      name: '日本ダービー',
    },
    {
      race_id: '209906010102',
      date: WEEKEND_DATE,
      course: '阪神',
      surface: 'ダート',
      distance: 1800,
      race_class: null,
      n_runners: 16,
      name: null,
    },
  ],
};

function renderRaces(path = '/race') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/race" element={<Races />} />
          <Route path="/race/:race_id" element={<div data-testid="race-detail" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  remote.isRemote = false;
  vi.mocked(fetchBets).mockResolvedValue({ total: 0, items: [] });
  vi.mocked(fetchEdgeDay).mockRejectedValue(new Error('404'));
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${WEEKEND_DATE}T10:00:00+09:00`) });
  vi.mocked(fetchUpcomingRaces).mockResolvedValue(mockWeekend);
  vi.mocked(fetchRacesByDate).mockResolvedValue(mockDayRaces);
  vi.mocked(fetchRacesCalendar).mockResolvedValue({ days: [] });
  vi.mocked(fetchSchedule).mockResolvedValue({ days: [] });
  vi.mocked(fetchDataCoverage).mockResolvedValue({
    first_date: '2015-01-04',
    last_date: '2026-08-22',
    race_count: 38289,
    result_count: 38151,
    entry_count: 535841,
    recent_days_with_data: 17,
    recent_days_span: 90,
  });
});

afterEach(() => vi.useRealTimers());

describe('Races', () => {
  it('今週末 / Past のタブを持たない', async () => {
    renderRaces();
    await screen.findByText('日本ダービー');
    expect(screen.queryByRole('tab', { name: /Past/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /今週末/ })).not.toBeInTheDocument();
  });

  it('初めは今日を開く', async () => {
    renderRaces();
    await waitFor(() => {
      expect(vi.mocked(fetchRacesByDate)).toHaveBeenCalledWith(WEEKEND_DATE);
    });
    expect(await screen.findByRole('heading', { name: '6/6 (土)' })).toBeInTheDocument();
  });

  it('?date= があればその日を優先する', async () => {
    renderRaces('/race?date=2026-07-05');
    await waitFor(() => {
      expect(vi.mocked(fetchRacesByDate)).toHaveBeenCalledWith('2026-07-05');
    });
  });

  it('開催場ごとにレース表を表示する', async () => {
    renderRaces();
    expect(await screen.findByText('東京')).toBeInTheDocument();
    expect(screen.getByText('阪神')).toBeInTheDocument();
  });

  it('格を印で示し、名前だけでクラスが分かるレースには付けない', async () => {
    vi.mocked(fetchRacesByDate).mockResolvedValue({
      races: [
        { ...mockDayRaces.races[0], name: '第1回見本記念(GII)', race_class: 'G2' },
        { ...mockDayRaces.races[1], name: '飛翼特別(2勝)', race_class: '2勝クラス' },
        { ...mockDayRaces.races[1], race_id: '209906010103', name: '2歳未勝利', race_class: '未勝利' },
      ],
    });
    renderRaces();
    expect(await screen.findByText('G2')).toHaveClass('bg-destructive');
    expect(screen.getByText('第1回見本記念')).toBeInTheDocument();
    expect(screen.getByText('飛翼特別').previousElementSibling).toHaveTextContent('2勝');
    expect(screen.queryByText('未勝利')).toBeNull();
  });

  it('レースを押すと詳細へ遷移する', async () => {
    const user = userEvent.setup();
    renderRaces();
    await user.click(await screen.findByRole('link', { name: /日本ダービー/ }));
    expect(await screen.findByTestId('race-detail')).toBeInTheDocument();
  });

  it('取り込みは自動で行うため、操作のボタンを置かない', async () => {
    renderRaces();
    await screen.findByText('日本ダービー');
    expect(screen.queryByRole('button', { name: /取り?込|更新|取得/ })).not.toBeInTheDocument();
  });

  describe('開催日', () => {
    const races = [raceOf(1, '10:05'), raceOf(12, '16:20'), raceOf(11, '15:40')];
    const picksFor = (race_id: string) => ({
      race_id,
      source: 'model' as const,
      odds: 'live' as const,
      odds_at: '2026-12-26 15:05:00',
      runners: [edgeRunner({ post_position: 5, pick_place: true, stake_place: 300 })],
    });
    const next = async () => within(await screen.findByRole('region', { name: '次のレース' }));

    beforeEach(() => {
      vi.setSystemTime(new Date('2026-12-26T15:30:00+09:00'));
      vi.mocked(fetchUpcomingRaces).mockResolvedValue({ races });
      vi.mocked(fetchDataCoverage).mockResolvedValue({ last_date: RACE_DAY } as never);
      vi.mocked(fetchRacesByDate).mockResolvedValue({ races });
      vi.mocked(fetchRaceDetail).mockImplementation(async (id) => detailOf(races.find((r) => r.race_id === id)!, 6));
      vi.mocked(fetchEdgeDay).mockResolvedValue({ date: RACE_DAY, races: [picksFor(races[2].race_id)] });
    });

    it('次に発走するレースと、残り時間、購入候補の点数を大きく示す', async () => {
      renderRaces();
      const top = await next();
      const [first, second] = top.getAllByRole('link');
      expect(first).toHaveAttribute('href', `/race/${races[2].race_id}?date=${RACE_DAY}`);
      expect(first).toHaveTextContent('発走まで10分');
      expect(first).toHaveTextContent('15:40中山11R');
      await waitFor(() => expect(first).toHaveTextContent('購入候補 1点・300円'));
      expect(second).toHaveTextContent('16:20中山12R');
      expect(top.getAllByRole('link')).toHaveLength(2);
      expect(screen.getByText('候補 1点')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: '即PATを開く' })).toBeInTheDocument();
    });

    it('その日のレースがすべて発走したら、次のレースと即PATを出さない', async () => {
      vi.setSystemTime(new Date('2026-12-26T17:00:00+09:00'));
      renderRaces();
      expect(await screen.findByText('11番目のレース')).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: '次のレース' })).toBeNull();
      expect(screen.queryByRole('link', { name: '即PATを開く' })).toBeNull();
    });

    it('この日に購入した馬券だけを、畳んだ行にまとめる', async () => {
      vi.mocked(fetchBets).mockResolvedValue({
        total: 2, items: [betOf({ stake: 300 }), betOf({ race_id: '202606050711', paid: 0 })],
      });
      renderRaces();
      const row = await screen.findByRole('button', { name: /^購入した馬券/ });
      expect(row).toHaveTextContent('1レース・1点購入300円');
      expect(screen.getByText('購入済')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: '中山11R' })).toBeNull();
      await userEvent.click(row);
      expect(screen.getByRole('link', { name: '中山11R' })).toBeInTheDocument();
    });

    it('結果が出たら、購入候補の成績を連系と分けて示す', async () => {
      vi.mocked(fetchEdgeDay).mockResolvedValue({
        date: RACE_DAY,
        races: [{
          ...picksFor(races[0].race_id), source: 'walkforward', odds: 'fixed',
          runners: [edgeRunner({ post_position: 5, pick_place: true, stake_place: 200, return_win: 0, return_place: 240 })],
          combos: [{ bet: 'trifecta', numbers: [5, 1, 2], price: 90, ev: 1.1, stake: 100, paid: 0 }],
        }],
      });
      renderRaces();
      expect(await screen.findByText('購入候補の成績')).toBeInTheDocument();
      expect(screen.getByText('240%')).toBeInTheDocument();
      expect(screen.getByText('0%').closest('p')).toHaveTextContent('試験中1点中 0点的中');
    });

    it('開催の無い日の記録は、最後の開催日で開く', async () => {
      vi.setSystemTime(new Date('2026-12-29T10:00:00+09:00'));
      vi.mocked(fetchUpcomingRaces).mockResolvedValue({ races: [] });
      vi.mocked(fetchRacesByDate).mockImplementation(async (date) => ({ races: date === '2026-12-29' ? [] : races }));
      renderRaces();
      await userEvent.click(await screen.findByRole('button', { name: '購入を記録' }));
      expect(await screen.findByRole('button', { name: '開催日 2026/12/26 (土)' })).toBeInTheDocument();
    });

    it('出馬表のある次の開催日へ、ボタンで移り、今日へ戻れる', async () => {
      vi.setSystemTime(new Date('2026-12-25T10:00:00+09:00'));
      vi.mocked(fetchRacesByDate).mockImplementation(async (date) => ({ races: date === RACE_DAY ? races : [] }));
      renderRaces();
      await userEvent.click(await screen.findByRole('button', { name: '12/26 (土)' }));
      expect(await screen.findByText('11番目のレース')).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: '次のレース' })).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: '12/25 (金)' }));
      expect(await screen.findByRole('heading', { name: '12/25 (金)' })).toBeInTheDocument();
    });

    it('公開用の画面を閲覧用のパスワードで開くと、購入の記録を出さず、更新が止まっていれば知らせる', async () => {
      remote.isRemote = true;
      vi.mocked(fetchHealth).mockResolvedValue({
        status: 'ok', version: '', db_path: '', role: 'viewer', synced_at: '2026-12-26T04:00:00Z',
      });
      renderRaces();
      expect(await screen.findByText(/2時間30分前に更新しました。PC が起動しているか/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '購入を記録' })).toBeNull();
      expect(fetchBets).not.toHaveBeenCalled();
    });
  });

  describe('レースの無い日', () => {
    const graded = (race_id: string, name: string, course: string) => ({ race_id, name, race_class: 'G1', course });
    const day = (date: string, extra: object = {}) => ({
      date, race_count: 24, result_count: 24, courses: ['中山', '阪神'], graded: [],
      highlight_race_id: null, highlight_name: null, highlight_class: null, ...extra,
    });

    beforeEach(() => {
      vi.mocked(fetchRacesByDate).mockResolvedValue({ races: [] });
      vi.mocked(fetchSchedule).mockResolvedValue({
        days: [
          { date: '2099-01-04', courses: ['中山', '京都'], graded: [{ name: '中山金杯', grade: 'GIII', course: '中山' }] },
          { date: '2099-01-10', courses: ['中山'], graded: [{ name: '見本ステークス', grade: 'GIII', course: '中山' }] },
        ],
      });
      vi.mocked(fetchRacesCalendar).mockImplementation(async (from) => ({
        days: from === '2098-12-01'
          ? [day('2098-12-20'), day('2098-12-27', { graded: [graded('209806050811', '第1回有馬記念(GI)', '中山')] })]
          : [],
      }));
    });

    it('次の開催と、このあとの重賞、直近の開催を示す', async () => {
      const user = userEvent.setup();
      renderRaces('/race?date=2098-12-28');
      expect(await screen.findByText('次の開催')).toBeInTheDocument();
      expect(screen.getByText('1/4 (日)')).toBeInTheDocument();
      expect(screen.getByText('中山・京都')).toBeInTheDocument();
      expect(screen.getByText('見本ステークス')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'レースを見る' })).not.toBeInTheDocument(); // 出馬表がまだ無い
      expect(screen.getByRole('link', { name: '第1回有馬記念' })).toHaveAttribute(
        'href', '/race/209806050811?date=2098-12-27'
      );
      await user.click(screen.getByRole('button', { name: '全レース' }));
      expect(await screen.findByRole('heading', { name: '12/27 (土)' })).toBeInTheDocument();
    });

    it('日を指定しなければ、開催の無い今日を開いて次の開催を示す', async () => {
      vi.setSystemTime(new Date('2098-12-28T10:00:00+09:00'));
      renderRaces();
      expect(await screen.findByRole('heading', { name: '12/28 (日)' })).toBeInTheDocument();
      expect(await screen.findByText('次の開催')).toBeInTheDocument();
      expect(screen.getByText('あと 7 日')).toBeInTheDocument();
    });

    it('間の日からは、次の開催のレースへ移れる', async () => {
      const user = userEvent.setup();
      renderRaces('/race?date=2098-12-23');
      await user.click(await screen.findByRole('button', { name: 'レースを見る' }));
      expect(await screen.findByRole('heading', { name: '12/27 (土)' })).toBeInTheDocument();
    });

    it('開催予定の日は、出馬表の発表前であることを示す', async () => {
      renderRaces('/race?date=2099-01-04');
      expect(await screen.findByText('出馬表の発表前')).toBeInTheDocument();
      expect(screen.getByText('中山金杯')).toBeInTheDocument();
    });

    it('日程も過去の開催も無ければ、開催のない日とだけ示す', async () => {
      vi.mocked(fetchSchedule).mockResolvedValue({ days: [] });
      vi.mocked(fetchRacesCalendar).mockResolvedValue({ days: [] });
      renderRaces('/race?date=2098-12-28');
      expect(await screen.findByText('開催のない日')).toBeInTheDocument();
    });
  });
});
