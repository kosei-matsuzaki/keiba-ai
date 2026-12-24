import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { QueryClientProvider, QueryClient } from '@tanstack/react-query';
import { App } from '../App';
import { Models } from '../routes/Models';
import { Races } from '../routes/Races';
import { RaceDetail } from '../routes/RaceDetail';
import { Settings } from '../routes/Settings';

// Mock entire API module so no real network calls are made
vi.mock('../lib/api', () => ({
  fetchEdgeDay: vi.fn().mockRejectedValue(new Error('404')),
  fetchEdgeRace: vi.fn().mockRejectedValue(new Error('404')),
  fetchEdgeReport: vi.fn().mockRejectedValue(new Error('404')),
  // カレンダー / 取り込み状況 / 取り込みパネルが使用する
  fetchDataCoverage: vi.fn().mockResolvedValue({
    first_date: '2015-01-04',
    last_date: '2026-08-22',
    race_count: 38289,
    result_count: 38151,
    entry_count: 535841,
    recent_days_with_data: 17,
    recent_days_span: 90,
  }),
  fetchRacesCalendar: vi.fn().mockResolvedValue({ days: [] }),
  fetchJob: vi.fn(),
  // App シェルはマウント時に、ウォームアップとして fetchHealth() を呼び出す (応答は待たない)
  fetchHealth: vi.fn().mockResolvedValue({ status: 'ok', version: 'test', db_path: '' }),
  fetchMetricsSummary: vi.fn().mockResolvedValue({}),
  fetchUpcomingRaces: vi.fn().mockResolvedValue({ races: [] }),
  // UpcomingRaces (useThisWeekendRaces) が使用する
  fetchThisWeekendRaces: vi.fn().mockResolvedValue({ races: [] }),
  fetchRacesByDate: vi.fn().mockResolvedValue({ races: [] }),
  fetchRaceDetail: vi.fn().mockRejectedValue(new Error('404')),
  fetchPredictions: vi.fn().mockRejectedValue(new Error('503')),
  fetchRecommendations: vi.fn().mockRejectedValue(new Error('503')),
  createBet: vi.fn().mockResolvedValue({ id: 1 }),
  fetchModels: vi.fn().mockResolvedValue([]),
  activateModel: vi.fn().mockResolvedValue({}),
  trainModel: vi.fn().mockResolvedValue({ job_id: 'x', status: 'accepted', started_at: '' }),
  fetchScraperStatus: vi.fn().mockResolvedValue({ stopped: true, last_fetched_date: null, missing_dates_count: null, current_job_id: null }),
  runScraper: vi.fn().mockResolvedValue({ job_id: 'x', status: 'accepted', started_at: '' }),
  runShutubaScraper: vi.fn().mockResolvedValue({ job_id: 'x', status: 'accepted', started_at: '' }),
  stopScraper: vi.fn().mockResolvedValue({ stopped: true }),
  fetchSettings: vi.fn().mockResolvedValue({ user_agent: 'Mozilla/5.0', rate_min_seconds: 3, rate_max_seconds: 10, night_min_seconds: 30, win_min_odds: 1.1, probability_model_path: null, place_min_confidence: 0.3, scraper_stopped: false,
    race_budget: 5000,
    stake_unit: 100, enabled_bet_types: ['単勝', '複勝'] }),
  updateSettings: vi.fn().mockResolvedValue({}),
  formatErrorMessage: vi.fn().mockResolvedValue('エラーが発生しました'),
  formatErrorMessageSync: vi.fn().mockReturnValue('エラーが発生しました'),
  isNotFoundError: vi.fn().mockReturnValue(false),
  isServiceUnavailableError: vi.fn().mockReturnValue(false),
}));

// Suppress console.error from React Query error boundaries during tests
vi.spyOn(console, 'error').mockImplementation(() => {});

function makeRouter(initialPath: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: <App />,
        children: [
          { path: 'race', element: <Races /> },
          { path: 'race/:race_id', element: <RaceDetail /> },
          { path: 'models', element: <Models /> },
          { path: 'settings', element: <Settings /> },
        ],
      },
    ],
    { initialEntries: [initialPath] }
  );

  return { router, client };
}

function renderAt(path: string) {
  const { router, client } = makeRouter(path);
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}

// Mock fetch so React Query queries don't throw unhandled errors
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) }));
});

describe('Routing', () => {
  it('最初に表示されるのは Race 画面 (/race)', async () => {
    renderAt('/race');
    // 見出しは選択中の日。今週末のレースが無ければ、最後に取り込んだ開催日を開く。
    expect(await screen.findByRole('heading', { name: '8/22 (土)' })).toBeInTheDocument();
  });

  it('renders Models at /models', async () => {
    renderAt('/models');
    expect(await screen.findByRole('heading', { name: 'モデル' })).toBeInTheDocument();
  });

  it('renders RaceDetail at /races/:id', async () => {
    renderAt('/race/202406010101');
    expect(await screen.findByRole('heading', { name: 'レース詳細' })).toBeInTheDocument();
  });

  it.each(['upcoming', 'past', 'ingest'])('旧 /%s は /race へリダイレクトする (ブックマークとの互換性を保つ)', async (path) => {
    // ここではテスト用に複製したルートではなく、実際のルート定義を検証する。
    const { router: appRouter } = await import('../router');
    const child = appRouter.routes[0].children?.find((r) => r.path === path);
    expect(child).toBeDefined();
    const element = (child as { element?: unknown }).element as
      | { props?: { to?: string; replace?: boolean } }
      | undefined;
    expect(element?.props?.to).toBe('/race');
    expect(element?.props?.replace).toBe(true);
  });

  it.each([
    ['/races?date=2026-07-05', {}, '/race?date=2026-07-05'],
    ['/races', {}, '/race'],
    ['/races/202406010101?date=2024-06-01', { race_id: '202406010101' },
      '/race/202406010101?date=2024-06-01'],
  ])('旧 %s は %s へリダイレクトする (?date= と race_id を保持する)', async (from, params, to) => {
    // <Navigate to="/race"> だけではクエリが失われ、選択していた日が引き継がれない。
    const { racesToRaceLoader } = await import('../router');
    const res = racesToRaceLoader({ request: new Request(`http://localhost${from}`), params });
    expect((res as Response).headers.get('Location')).toBe(to);
  });

  it('/ は /race へリダイレクトする (同じ画面に 2 つの呼び名を付けない)', async () => {
    const { router: appRouter } = await import('../router');
    const index = appRouter.routes[0].children?.find((r) => r.index);
    const element = (index as { element?: unknown }).element as
      | { props?: { to?: string; replace?: boolean } }
      | undefined;
    expect(element?.props?.to).toBe('/race');
    expect(element?.props?.replace).toBe(true);
  });

  it('/style は Topbar に表示しない (日常的に使用する画面ではない)', async () => {
    const { router: appRouter } = await import('../router');
    expect(appRouter.routes[0].children?.some((r) => r.path === 'style')).toBe(true);
    renderAt('/race');
    expect(await screen.findByRole('link', { name: 'レース' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /STYLE/i })).not.toBeInTheDocument();
  });

  it('renders Settings at /settings', async () => {
    renderAt('/settings');
    expect(await screen.findByRole('heading', { name: '設定' })).toBeInTheDocument();
  });

  it('topbar contains all navigation links', async () => {
    renderAt('/');
    expect(await screen.findByRole('link', { name: 'レース' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '収支' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'モデル' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '設定' })).toBeInTheDocument();
  });
});
