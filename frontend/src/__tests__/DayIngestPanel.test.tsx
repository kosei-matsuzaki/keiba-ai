import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DayIngestPanel } from '../components/DayIngestPanel';
import type { ScraperStatus } from '../types/api';

// 取り込み操作は「出馬表・オッズ」と「結果」の 2 つに統一し、いずれも
// 選択中の日を対象とする（旧: 今週末の取得 / 再取込 / 結果ダイアログ / 単日 ingest）。
vi.mock('../lib/api', () => ({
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
  fetchScraperStatus,
  discoverTodayRaceIds,
  runShutubaScraper,
  runResultsScraper,
  runScraper,
  updateSettings,
} from '../lib/api';

const PAST_DATE = '2020-06-06';
const FUTURE_DATE = '2099-06-06';
/** 当日は「出馬表」と「結果」の両方が必要（朝は出馬表、レース後は結果）。 */
const TODAY = (() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
})();

const mockStatus: ScraperStatus = {
  stopped: false,
  last_fetched_date: '2026-08-22',
  missing_dates_count: null,
  current_job_id: null,
};

const mockJob = { job_id: 'job-1', status: 'running', started_at: '2026-08-23T04:00:00Z' };

function renderPanel(date: string, raceCount = 0) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DayIngestPanel date={date} raceCount={raceCount} hasResults={raceCount > 0} />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchScraperStatus).mockResolvedValue(mockStatus);
  vi.mocked(discoverTodayRaceIds).mockResolvedValue({
    race_ids: ['202006010101'],
    discovered_at: '2026-08-23T00:00:00Z',
  });
  vi.mocked(runShutubaScraper).mockResolvedValue(mockJob);
  vi.mocked(runResultsScraper).mockResolvedValue(mockJob);
  vi.mocked(runScraper).mockResolvedValue(mockJob);
});

describe('DayIngestPanel', () => {
  it('未取得の日は「レース情報を取り込む」を表示する', async () => {
    renderPanel(FUTURE_DATE, 0);
    expect(await screen.findByRole('button', { name: 'レース情報を取り込む' })).toBeInTheDocument();
    expect(screen.getByText('未取得')).toBeInTheDocument();
  });

  it('取り込み済みなら「レース情報を更新」と件数を表示する', async () => {
    renderPanel(FUTURE_DATE, 36);
    expect(
      await screen.findByRole('button', { name: 'レース情報を更新' })
    ).toBeInTheDocument();
    expect(screen.getByText('36 R 取込済み')).toBeInTheDocument();
  });

  it('結果の取り込みボタンは過去日にのみ表示する（未来のレースには着順がない）', async () => {
    renderPanel(FUTURE_DATE, 36);
    await screen.findByRole('button', { name: 'レース情報を更新' });
    expect(screen.queryByRole('button', { name: '結果を取り込む' })).not.toBeInTheDocument();
  });

  it('過去日には「結果を取り込む」を表示する', async () => {
    renderPanel(PAST_DATE, 36);
    expect(await screen.findByRole('button', { name: '結果を取り込む' })).toBeInTheDocument();
  });

  it('過去日には出馬表ボタンを表示しない（結果の取り込みが上位互換）', async () => {
    // 結果ページには単勝オッズも掲載されており、単日 ingest が出走馬・オッズ・着順・払戻を
    // まとめて取り込むため、過去日に出馬表を再取得する意味がない。
    renderPanel(PAST_DATE, 36);
    await screen.findByRole('button', { name: '結果を取り込む' });
    expect(
      screen.queryByRole('button', { name: /出馬表/ })
    ).not.toBeInTheDocument();
  });

  it('当日は出馬表と結果の両方を表示する', async () => {
    // 朝は出馬表、レース終了後は結果を取り込む。当日を過去日と同様に扱わないと、
    // 当日に終了したレースの結果を翌日まで取り込めなくなる。
    renderPanel(TODAY, 36);
    expect(
      await screen.findByRole('button', { name: 'レース情報を更新' })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '結果を取り込む' })).toBeInTheDocument();
  });

  it('選択中の日の race_id を取得してからレース情報を取り込む', async () => {
    const user = userEvent.setup();
    renderPanel(TODAY, 0);
    await user.click(await screen.findByRole('button', { name: 'レース情報を取り込む' }));

    await waitFor(() => {
      expect(vi.mocked(discoverTodayRaceIds)).toHaveBeenCalledWith(TODAY);
    });
    await waitFor(() => {
      expect(vi.mocked(runShutubaScraper)).toHaveBeenCalledWith({
        race_ids: ['202006010101'],
      });
    });
  });

  it('レースが取得済みなら、結果の取り込みはその日 1 日分を対象とする', async () => {
    const user = userEvent.setup();
    renderPanel(PAST_DATE, 36);
    await user.click(await screen.findByRole('button', { name: '結果を取り込む' }));

    await waitFor(() => {
      expect(vi.mocked(runResultsScraper)).toHaveBeenCalledWith({
        from: PAST_DATE,
        to: PAST_DATE,
      });
    });
  });

  it('レースが未取得なら、結果の取り込みは単日 ingest で行う', async () => {
    const user = userEvent.setup();
    renderPanel(PAST_DATE, 0);
    await user.click(await screen.findByRole('button', { name: '結果を取り込む' }));

    await waitFor(() => {
      expect(vi.mocked(runScraper)).toHaveBeenCalledWith({ date: PAST_DATE });
    });
  });

  it('停止中は取り込みを無効にし、再開ボタンを表示する', async () => {
    vi.mocked(fetchScraperStatus).mockResolvedValue({ ...mockStatus, stopped: true });
    renderPanel(PAST_DATE, 36);

    expect(
      await screen.findByRole('button', { name: 'スクレイパーを再開' })
    ).toBeInTheDocument();
    // 過去日のため出馬表ボタンはない。結果の取り込みボタンが無効になっていればよい。
    expect(screen.getByRole('button', { name: '結果を取り込む' })).toBeDisabled();
  });

  it('再開ボタンで停止フラグを解除する（旧 OPS タブの代替）', async () => {
    vi.mocked(fetchScraperStatus).mockResolvedValue({ ...mockStatus, stopped: true });
    const user = userEvent.setup();
    renderPanel(PAST_DATE, 36);

    await user.click(await screen.findByRole('button', { name: 'スクレイパーを再開' }));

    await waitFor(() => {
      expect(vi.mocked(updateSettings)).toHaveBeenCalledWith({ scraper_stopped: false });
    });
  });
});
