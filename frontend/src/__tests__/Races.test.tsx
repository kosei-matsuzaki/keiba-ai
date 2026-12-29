import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Races } from '../routes/Races';
import type { UpcomingRacesResponse } from '../types/api';

// カレンダーで日を選ぶ 1 画面構成（今週末 / Past のタブは廃止した）。
vi.mock('../lib/api', () => ({
  fetchUpcomingRaces: vi.fn(),
  fetchRacesByDate: vi.fn(),
  fetchRacesCalendar: vi.fn(),
  fetchDataCoverage: vi.fn(),
  fetchSchedule: vi.fn(),
  isNotFoundError: vi.fn().mockReturnValue(false),
  formatErrorMessage: vi.fn().mockResolvedValue('エラーが発生しました'),
}));

import {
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

  it('購入候補は一覧に載せず、購入画面へのリンクを示す', async () => {
    renderRaces();
    await screen.findByText('日本ダービー');
    expect(screen.queryByText(/期待値/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'この日の購入候補' })).toHaveAttribute('href', `/buy?date=${WEEKEND_DATE}`);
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
