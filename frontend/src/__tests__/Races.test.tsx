import { describe, it, expect, vi, beforeEach } from 'vitest';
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
  formatErrorMessage: vi.fn().mockResolvedValue('エラーが発生しました'),
}));

import {
  fetchUpcomingRaces,
  fetchRacesByDate,
  fetchRacesCalendar,
  fetchDataCoverage,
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
  vi.mocked(fetchUpcomingRaces).mockResolvedValue(mockWeekend);
  vi.mocked(fetchRacesByDate).mockResolvedValue(mockDayRaces);
  vi.mocked(fetchRacesCalendar).mockResolvedValue({ days: [] });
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

describe('Races', () => {
  it('今週末 / Past のタブを持たない', async () => {
    renderRaces();
    await screen.findByText('日本ダービー');
    expect(screen.queryByRole('tab', { name: /Past/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /今週末/ })).not.toBeInTheDocument();
  });

  it('初めは次の開催日を開く', async () => {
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

  it('これからの開催が無ければ、最後の開催日を開く', async () => {
    vi.mocked(fetchUpcomingRaces).mockResolvedValue({ races: [] });
    renderRaces();
    await waitFor(() => {
      expect(vi.mocked(fetchRacesByDate)).toHaveBeenCalledWith('2026-08-22');
    });
  });
});
