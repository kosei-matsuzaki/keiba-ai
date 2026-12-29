import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { QueryClientProvider, QueryClient } from '@tanstack/react-query';
import { App } from '../App';
import { fetchRacesByDate } from '../lib/api';
import { Models } from '../routes/Models';
import { Races } from '../routes/Races';
import { RaceDetail } from '../routes/RaceDetail';

// Mock entire API module so no real network calls are made
vi.mock('../lib/api', () => ({
  fetchBets: vi.fn().mockResolvedValue({ total: 0, items: [] }),
  fetchEdgeDay: vi.fn().mockRejectedValue(new Error('404')),
  fetchEdgeRace: vi.fn().mockRejectedValue(new Error('404')),
  fetchEdgeReport: vi.fn().mockRejectedValue(new Error('404')),
  // カレンダーと収録データが使用する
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
  fetchSchedule: vi.fn().mockResolvedValue({ days: [] }),
  // App シェルはマウント時に、ウォームアップとして fetchHealth() を呼び出す (応答は待たない)
  fetchHealth: vi.fn().mockResolvedValue({ status: 'ok', version: 'test', db_path: '' }),
  fetchUpcomingRaces: vi.fn().mockResolvedValue({ races: [] }),
  fetchRacesByDate: vi.fn().mockResolvedValue({ races: [] }),
  fetchRaceDetail: vi.fn().mockRejectedValue(new Error('404')),
  formatErrorMessage: vi.fn().mockResolvedValue('エラーが発生しました'),
  isNotFoundError: vi.fn().mockReturnValue(false),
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
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-08-24T10:00:00+09:00') });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) }));
});

afterEach(() => vi.useRealTimers());

describe('Routing', () => {
  it('最初に表示されるのは Race 画面 (/race)', async () => {
    renderAt('/race');
    // 見出しは選択中の日。初めは今日を開く。
    expect(await screen.findByRole('heading', { name: '8/24 (月)' })).toBeInTheDocument();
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
    ['/buy?date=2026-07-05', {}, '/race?date=2026-07-05'],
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

  it('存在しない URL は最初の画面へ送る (廃止した /settings のブックマークも含む)', async () => {
    const { router: appRouter } = await import('../router');
    const fallback = appRouter.routes[0].children?.find((r) => r.path === '*');
    const element = (fallback as { element?: unknown }).element as { props?: { to?: string } };
    expect(element.props?.to).toBe('/');
  });

  it('topbar contains all navigation links', async () => {
    renderAt('/');
    expect(await screen.findByRole('link', { name: 'レース' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '収支' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'モデル' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '設定' })).not.toBeInTheDocument();
  });
});

describe('最新の情報に更新', () => {
  it('開いている画面の情報を読み直す', async () => {
    renderAt('/race');
    await screen.findByRole('heading', { name: '8/24 (月)' });
    await waitFor(() => expect(fetchRacesByDate).toHaveBeenCalled());
    const before = vi.mocked(fetchRacesByDate).mock.calls.length;
    const button = screen.getByRole('button', { name: '最新の情報に更新' });
    await userEvent.click(button);
    expect(vi.mocked(fetchRacesByDate).mock.calls.length).toBeGreaterThan(before);
    await waitFor(() => expect(button).toBeEnabled());
  });
});
