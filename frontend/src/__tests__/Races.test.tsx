import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Races } from '../routes/Races';
import type { UpcomingRacesResponse, BulkPredictionsResponse } from '../types/api';
import { edgeRunner } from './edgeFixture';

// カレンダーで日を選ぶ 1 画面構成（今週末 / Past のタブは廃止した）。
vi.mock('../lib/api', () => ({
  fetchEdgeDay: vi.fn(),
  fetchThisWeekendRaces: vi.fn(),
  fetchRacesByDate: vi.fn(),
  fetchBulkPredictions: vi.fn(),
  fetchRacesCalendar: vi.fn(),
  fetchDataCoverage: vi.fn(),
  fetchScraperStatus: vi.fn(),
  discoverTodayRaceIds: vi.fn(),
  runShutubaScraper: vi.fn(),
  runResultsScraper: vi.fn(),
  runScraper: vi.fn(),
  stopScraper: vi.fn(),
  updateSettings: vi.fn(),
  fetchJob: vi.fn(),
  formatErrorMessage: vi.fn().mockResolvedValue('エラーが発生しました'),
}));

import {
  fetchEdgeDay,
  fetchThisWeekendRaces,
  fetchRacesByDate,
  fetchBulkPredictions,
  fetchRacesCalendar,
  fetchDataCoverage,
  fetchScraperStatus,
  discoverTodayRaceIds,
  runShutubaScraper,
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

const mockPredictions: BulkPredictionsResponse = {
  predictions: {
    '209906010101': {
      top_horses: [
        { post_position: 6, horse_name: 'テスト馬A', win_prob: 0.4, odds_win: 3.5, win_ev: 1.4 },
      ],
    },
    '209906010102': { top_horses: [] },
  },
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
  vi.mocked(fetchThisWeekendRaces).mockResolvedValue(mockWeekend);
  vi.mocked(fetchRacesByDate).mockResolvedValue(mockDayRaces);
  vi.mocked(fetchBulkPredictions).mockResolvedValue(mockPredictions);
  vi.mocked(fetchEdgeDay).mockResolvedValue({ date: WEEKEND_DATE, races: [] });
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
  vi.mocked(fetchScraperStatus).mockResolvedValue({
    stopped: false,
    last_fetched_date: '2026-08-22',
    missing_dates_count: null,
    current_job_id: null,
  });
  vi.mocked(discoverTodayRaceIds).mockResolvedValue({
    race_ids: ['209906010101'],
    discovered_at: '2026-08-23T00:00:00Z',
  });
});

describe('Races', () => {
  it('今週末 / Past のタブを持たない', async () => {
    renderRaces();
    await screen.findByText('日本ダービー');
    expect(screen.queryByRole('tab', { name: /Past/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /今週末/ })).not.toBeInTheDocument();
  });

  it('初期表示で今週末の開催日が選択される', async () => {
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

  it('一覧では AI 予想を実行しない（レース詳細で手動実行する）', async () => {
    renderRaces();
    await screen.findByText('日本ダービー');
    // 1 レースに十数秒かかるため、一覧では実行せず、ボタンも表示しない。
    expect(vi.mocked(fetchBulkPredictions)).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /AI 予想/ })).not.toBeInTheDocument();
    expect(screen.queryByText('買い')).not.toBeInTheDocument();
  });

  it('その日の買い候補を先頭に並べ、確定済みなら回収率を示す', async () => {
    vi.mocked(fetchEdgeDay).mockResolvedValue({
      date: WEEKEND_DATE,
      races: [
        {
          race_id: '209906010101',
          source: 'walkforward',
          variant: 'full',
          odds: 'confirmed',
          runners: [
            edgeRunner({ post_position: 6, horse_name: '割安な馬', pick_place: true, return_place: 240 }),
            edgeRunner({ post_position: 7, horse_name: '候補外の馬' }),
          ],
        },
      ],
    });
    renderRaces();
    expect(await screen.findByText('割安な馬')).toBeInTheDocument();
    expect(screen.queryByText('候補外の馬')).not.toBeInTheDocument();
    expect(screen.getByText('240%')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '東京1R 日本ダービー' })).toHaveAttribute(
      'href',
      `/race/209906010101?date=${WEEKEND_DATE}`
    );
  });

  it('レースを押すと詳細へ遷移する', async () => {
    const user = userEvent.setup();
    renderRaces();
    await user.click(await screen.findByRole('link', { name: /日本ダービー/ }));
    expect(await screen.findByTestId('race-detail')).toBeInTheDocument();
  });

  it('取り込みは日付を基準とする操作にまとまっている', async () => {
    renderRaces();
    await screen.findByText('日本ダービー');
    // 旧「再取込」「今週末のレースを取得」は無い
    expect(screen.queryByRole('button', { name: '再取込' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '今週末のレースを取得' })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'レース情報を更新' })
    ).toBeInTheDocument();
  });

  it('出馬表は、選択中の日の race_id を特定してから取得する', async () => {
    const user = userEvent.setup();
    renderRaces();
    await user.click(await screen.findByRole('button', { name: 'レース情報を更新' }));

    await waitFor(() => {
      expect(vi.mocked(discoverTodayRaceIds)).toHaveBeenCalledWith(WEEKEND_DATE);
    });
    await waitFor(() => {
      expect(vi.mocked(runShutubaScraper)).toHaveBeenCalledWith({
        race_ids: ['209906010101'],
      });
    });
  });

  it('未来の日には「結果を取り込む」を表示しない', async () => {
    renderRaces();
    await screen.findByText('日本ダービー');
    expect(screen.queryByRole('button', { name: '結果を取り込む' })).not.toBeInTheDocument();
  });

  it('今週末のレースが取り込まれていなければ、取り込みを行うこの画面で知らせる', async () => {
    // 以前はモデル画面 (当時の `/`) に表示していたが、「レース一覧へ」から移動し、日を選んで
    // 取り込む流れで、動線が長かった。この画面なら、知らせからそのまま取り込み操作に進める。
    vi.mocked(fetchThisWeekendRaces).mockResolvedValue({ races: [] });
    renderRaces();
    expect(await screen.findByText('今週末の出馬表は未取得です')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /を開く$/ })).toBeInTheDocument();
  });

  it('今週末のレースを取り込み済みなら、知らせを表示しない', async () => {
    renderRaces();
    await screen.findByText('日本ダービー');
    expect(screen.queryByText('今週末の出馬表は未取得です')).not.toBeInTheDocument();
  });
});
