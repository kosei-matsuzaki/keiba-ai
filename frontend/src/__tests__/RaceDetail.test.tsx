import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { RaceDetail } from '../routes/RaceDetail';
import type { JobAccepted, JobInfo, RaceDetail as RaceDetailType, PredictionResponse } from '../types/api';
import { edgeRunner } from './edgeFixture';

vi.mock('../lib/api', () => ({
  fetchEdgeRace: vi.fn(),
  // 「この予想の条件」バーが既定値の表示に使用する
  fetchSettings: vi.fn().mockResolvedValue({
    user_agent: 'test',
    rate_min_seconds: 3,
    rate_max_seconds: 6,
    night_min_seconds: 5,
    win_min_odds: 1.1, probability_model_path: null, place_min_confidence: 0.3,
    scraper_stopped: false,
    bankroll: 100000,
    kelly_fraction: 0.25,
    max_stake_per_race_pct: 0.05,
    enabled_bet_types: ['単勝', '複勝'],
  }),
  fetchRaceDetail: vi.fn(),
  fetchRacesByDate: vi.fn(),
  fetchPredictions: vi.fn(),
  fetchRecommendations: vi.fn(),
  fetchHorseHistory: vi.fn(),
  runShutubaScraper: vi.fn(),
  fetchJob: vi.fn(),
  createBet: vi.fn(),
  formatErrorMessage: vi.fn().mockResolvedValue('エラーが発生しました'),
  formatErrorMessageSync: vi.fn().mockReturnValue('エラーが発生しました'),
  isNotFoundError: vi.fn().mockReturnValue(false),
  isServiceUnavailableError: vi.fn().mockReturnValue(false),
}));

import {
  fetchEdgeRace,
  fetchHorseHistory,
  fetchRaceDetail,
  fetchRacesByDate,
  fetchPredictions,
  fetchRecommendations,
  runShutubaScraper,
  fetchJob,
  isNotFoundError,
} from '../lib/api';

const mockDayRaces = {
  races: [
    {
      race_id: '202406010101',
      date: '2024-06-01',
      course: '東京',
      surface: '芝',
      distance: 1600,
      race_class: '未勝利',
      n_runners: 16,
      name: '3歳未勝利',
    },
    {
      race_id: '202406010111',
      date: '2024-06-01',
      course: '東京',
      surface: '芝',
      distance: 2400,
      race_class: 'G1',
      n_runners: 18,
      name: '第91回日本ダービー(GI)',
    },
    {
      race_id: '202408020211',
      date: '2024-06-01',
      course: '京都',
      surface: 'ダ',
      distance: 1800,
      race_class: 'OP',
      n_runners: 15,
      name: '京都のオープン',
    },
  ],
};

const mockRace: RaceDetailType = {
  race_id: '202406010101',
  date: '2024-06-01',
  course: '東京',
  surface: '芝',
  distance: 2400,
  race_class: 'G1',
  n_runners: 2,
  name: '日本ダービー',
  weather: '晴',
  track_condition: '良',
  payout_win: 350,
  payout_place: null,
  entries: [
    {
      horse_id: '2019100001',
      horse_name: 'テスト馬A',
      post_position: 1,
      jockey_id: null,
      jockey_name: null,
      trainer_id: null,
      age: 5,
      sex: '牡',
      horse_weight: null,
      horse_weight_diff: null,
      odds_win: 3.5,
      popularity: 1,
      finish_position: 1,
    },
    {
      horse_id: '2019100002',
      horse_name: 'テスト馬B',
      post_position: 2,
      jockey_id: null,
      jockey_name: null,
      trainer_id: null,
      age: 4,
      sex: '牝',
      horse_weight: null,
      horse_weight_diff: null,
      odds_win: 8.0,
      popularity: 2,
      finish_position: 2,
    },
  ],
};

const mockRaceNoEntries: RaceDetailType = {
  ...mockRace,
  entries: [],
};

const mockPredictions: PredictionResponse = {
  race_id: '202406010101',
  model_id: 1,
  predictions: [
    { horse_id: '2019100001', score: 2.5, win_prob: 0.45, place_prob: 0.7, top_features: [] },
    { horse_id: '2019100002', score: 1.8, win_prob: 0.2, place_prob: 0.4, top_features: [] },
  ],
  combinations: null,
};

const mockRecommendations = {
  race_id: '202406010101',
  race_budget: 5_000,
  odds_source: 'unknown' as const,
  candidates: [
    {
      bet_type: '単勝',
      combo: '1',
      pattern: 'box',
      confidence: 0.4,
      est_odds: 10.0,
      ev: 4.0,
      stake: 500,
      post_positions: [1],
    },
  ],
};

const mockJobAccepted: JobAccepted = {
  job_id: 'job-001',
  status: 'running',
  started_at: '2026-05-05T10:00:00Z',
};

const mockJobRunning: JobInfo = {
  job_id: 'job-001',
  type: 'ingest_shutuba',
  status: 'running',
  started_at: '2026-05-05T10:00:00Z',
  finished_at: null,
  error: null,
};

const mockJobCompleted: JobInfo = {
  ...mockJobRunning,
  status: 'completed',
  finished_at: '2026-05-05T10:01:00Z',
};

function renderRaceDetail(raceId = '202406010101', search = '') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const path = `/races/${raceId}${search}`;
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/races/:race_id" element={<RaceDetail />} />
          <Route path="/upcoming" element={<div>Upcoming Races</div>} />
          <Route path="/past" element={<div data-testid="past-races">Past Races</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

/** これまでのモデルの予想を開き、出走馬の表が出るまで待つ。 */
async function openPreviousModel() {
  fireEvent.click(await screen.findByRole('button', { name: '予想を見る' }));
  await screen.findByRole('table', { name: '出走馬' });
}

beforeEach(() => {
  // 呼び出し回数がテスト間でリークしないようにクリアする (実装は維持される)
  vi.clearAllMocks();
  vi.mocked(fetchRaceDetail).mockResolvedValue(mockRace);
  vi.mocked(fetchRacesByDate).mockResolvedValue(mockDayRaces);
  vi.mocked(fetchEdgeRace).mockRejectedValue(new Error('404'));
  vi.mocked(fetchPredictions).mockResolvedValue(mockPredictions);
  vi.mocked(fetchRecommendations).mockResolvedValue(mockRecommendations);
  vi.mocked(fetchHorseHistory).mockResolvedValue({
    horse_id: '2019100001',
    before: '2024-06-01',
    runs: [
      {
        race_id: '202405050101',
        date: '2024-05-05',
        course: '京都',
        race_name: '前走レース',
        race_class: '1勝クラス',
        surface: '芝',
        distance: 2000,
        track_condition: '良',
        n_runners: 14,
        post_position: 3,
        finish_position: 2,
        odds_win: 4.2,
        popularity: 2,
        jockey_name: 'テスト騎手',
        weight_carried: 55,
        horse_weight: 480,
        finish_time: 119.4,
        agari_3f: 34.8,
        agari_rank: 1,
        passing: '5-5-4',
        margin: 'クビ',
      },
    ],
  });
  vi.mocked(runShutubaScraper).mockResolvedValue(mockJobAccepted);
  vi.mocked(fetchJob).mockResolvedValue(mockJobCompleted);
  // 個別のテストで true にした値が後続のテストに影響しないよう、毎回リセットする
  vi.mocked(isNotFoundError).mockReturnValue(false);
});

describe('RaceDetail — 答え合わせ', () => {
  // 推奨は単勝 1 点 (500 円) + 複勝 1 点 (500 円) + ワイド 2 点 (各 100 円)。
  // payouts は単勝的中 (350 円/100 円) と ワイド 1 点的中 (900 円/100 円)。
  const recs = {
    ...mockRecommendations,
    stake_unit: 100,
    candidates: [
      { ...mockRecommendations.candidates[0], bet_type: '単勝', combo: '1', stake: 500 },
      { ...mockRecommendations.candidates[0], bet_type: '複勝', combo: '1', stake: 500 },
      {
        ...mockRecommendations.candidates[0],
        bet_type: 'ワイド',
        combo: '1-2',
        stake: 100,
        post_positions: [1, 2],
      },
      {
        ...mockRecommendations.candidates[0],
        bet_type: 'ワイド',
        combo: '1-3',
        stake: 100,
        post_positions: [1, 3],
      },
    ],
  };
  const paid: RaceDetailType = {
    ...mockRace,
    payouts: [
      { bet_type: '単勝', combo: '1', amount: 350, popularity: 1 },
      { bet_type: '複勝', combo: '1', amount: 150, popularity: 1 },
      { bet_type: 'ワイド', combo: '1-2', amount: 900, popularity: 4 },
    ],
  };

  it('推奨買目をすべて買った場合の収支を券種別に表示する', async () => {
    const user = userEvent.setup();
    vi.mocked(fetchRaceDetail).mockResolvedValue(paid);
    vi.mocked(fetchRecommendations).mockResolvedValue(recs);
    renderRaceDetail();
    await screen.findByRole('table', { name: '出馬表' });
    await user.click(screen.getByRole('button', { name: '予想を見る' }));

    // 答え合わせは推奨買目のタブの一つ (買い目と同じ場所で結果を確認する)
    const tab = await screen.findByRole('tab', { name: '答え合わせ' });
    await user.click(tab);

    const table = await screen.findByRole('table', { name: '券種別の答え合わせ' });
    // 投資 1,200 円 / 払戻 = 単勝 1,750 + 複勝 750 + ワイド 900 = 3,400 → 283% (+2,200 円)
    expect(within(table).getByText('ワイド')).toBeInTheDocument();
    expect(screen.getByText('283%')).toBeInTheDocument();
    expect(screen.getByText('+2,200 円')).toBeInTheDocument();
    expect(screen.getByText('1,200 円')).toBeInTheDocument();
    expect(screen.getAllByText('3,400 円').length).toBeGreaterThan(0);
    // 的中は 3 点 (単勝・複勝・ワイド 1-2) / 全 4 点
    expect(screen.getAllByText('3 / 4').length).toBeGreaterThan(0);
  });

  it('外れた買い目は払戻 0 として数える', async () => {
    const user = userEvent.setup();
    vi.mocked(fetchRaceDetail).mockResolvedValue({ ...paid, payouts: [] });
    vi.mocked(fetchRecommendations).mockResolvedValue(recs);
    renderRaceDetail();
    await screen.findByRole('table', { name: '出馬表' });
    await user.click(screen.getByRole('button', { name: '予想を見る' }));
    await screen.findByText('推奨買目');
    // 払戻が 1 行も無ければ未確定のため、答え合わせタブ自体を表示しない
    await waitFor(() => {
      expect(screen.queryByRole('tab', { name: '答え合わせ' })).not.toBeInTheDocument();
    });
  });
});

describe('RaceDetail', () => {

  it('renders unified entry+prediction table with horse names', async () => {
    renderRaceDetail();
    await screen.findByRole('table', { name: '出馬表' });
    expect(screen.getByText('テスト馬A')).toBeInTheDocument();
    expect(screen.getByText('テスト馬B')).toBeInTheDocument();
  });

  it('unified table contains prediction score column after running AI', async () => {
    renderRaceDetail();
    await openPreviousModel();
    expect(screen.getByRole('columnheader', { name: 'スコア' })).toBeInTheDocument();
    expect(await screen.findByText('2.500')).toBeInTheDocument();
    expect(screen.getByText('1.800')).toBeInTheDocument();
  });

  it('does not fetch predictions automatically on mount', async () => {
    renderRaceDetail();
    await screen.findByRole('table', { name: '出馬表' });
    expect(vi.mocked(fetchPredictions)).not.toHaveBeenCalled();
    expect(vi.mocked(fetchRecommendations)).not.toHaveBeenCalled();
  });

  it('unified table contains win_prob and place_prob columns', async () => {
    renderRaceDetail();
    await openPreviousModel();
    expect(screen.getByRole('columnheader', { name: '1着確率' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: '3着内率' })).toBeInTheDocument();
  });

  it('shows horse post_position in unified table', async () => {
    renderRaceDetail();
    await screen.findByText('テスト馬A');
    // post_position 1 and 2 appear as table cells
    const cells = screen.getAllByRole('cell');
    const postPositions = cells.filter((c) => c.textContent === '1' || c.textContent === '2');
    expect(postPositions.length).toBeGreaterThan(0);
  });

  it('hides the 着順 column before the race is run', async () => {
    // 着順が 1 頭も確定していなければレース前とみなし、「—」のみの列は表示しない。
    const preRace: RaceDetailType = {
      ...mockRace,
      payout_win: null,
      payout_place: null,
      entries: mockRace.entries.map((e) => ({ ...e, finish_position: null })),
    };
    vi.mocked(fetchRaceDetail).mockResolvedValue(preRace);

    renderRaceDetail();
    await screen.findByRole('table', { name: '出馬表' });
    expect(screen.queryByRole('columnheader', { name: /着順/ })).not.toBeInTheDocument();
    // 払戻も未確定のため、概要カードには行ごと表示しない
    expect(screen.queryByText('単勝払戻')).not.toBeInTheDocument();
    expect(screen.queryByText('複勝払戻')).not.toBeInTheDocument();
  });

  it('shows the 着順 column once results exist', async () => {
    renderRaceDetail();
    await screen.findByRole('table', { name: '出馬表' });
    expect(screen.getByRole('columnheader', { name: /着順/ })).toBeInTheDocument();
  });

  it('結論 → 根拠 (確率) → 事実 の順に並べ、EV は根拠の最後に表示する', async () => {
    renderRaceDetail();
    await openPreviousModel();
    const table = within(screen.getByRole('table', { name: '出走馬' }));
    const headers = table.getAllByRole('columnheader').map((t) => t.textContent ?? '');
    const winProb = headers.findIndex((t) => t.includes('1着確率'));
    const ev = headers.findIndex((t) => t.includes('参考EV'));
    const odds = headers.findIndex((t) => t.includes('単勝オッズ'));
    // 根拠 (確率 → スコア → 参考EV) → 事実 (オッズ) の順。買う順序は確率で決まる
    expect(winProb).toBeGreaterThanOrEqual(0);
    expect(winProb).toBeLessThan(ev);
    expect(ev).toBeLessThan(odds);
  });

  it('BUY バッジは表示しない (買うのは常にモデル1位の 1 頭で、列を設ける意味がない)', async () => {
    const user = userEvent.setup();
    renderRaceDetail();
    await screen.findByRole('table', { name: '出馬表' });
    await user.click(screen.getByRole('button', { name: '予想を見る' }));
    await screen.findByText('2.500');
    expect(screen.queryByText('BUY')).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: '推奨' })).not.toBeInTheDocument();
  });


  it('renders back link pointing to the race list (/race) for the race day even without a date param', async () => {
    renderRaceDetail();
    await screen.findByRole('heading', { name: '出馬表' });
    const backLink = screen.getByRole('link', { name: 'レース一覧へ戻る' });
    expect(backLink).toBeInTheDocument();
    expect(backLink).toHaveAttribute('href', '/race?date=2024-06-01');
  });

  it('renders back link with date param preserved', async () => {
    renderRaceDetail('202406010101', '?date=2024-06-01');
    await screen.findByRole('heading', { name: '出馬表' });
    const backLink = screen.getByRole('link', { name: 'レース一覧へ戻る' });
    expect(backLink).toHaveAttribute('href', '/race?date=2024-06-01');
  });

  it('shows 404 empty state when race is not found', async () => {
    vi.mocked(fetchRaceDetail).mockRejectedValue(
      Object.assign(new Error('404 Not Found'), { status: 404 })
    );
    // isNotFoundError もモックのため、404 の判定を明示的に返す
    vi.mocked(isNotFoundError).mockReturnValue(true);
    renderRaceDetail('99999');
    await waitFor(() => {
      expect(screen.getByText('このレースは取り込まれていません')).toBeInTheDocument();
    });
    expect(screen.getByRole('link', { name: 'レース一覧へ戻る' })).toBeInTheDocument();
  });

  it('shows generic error state when API fails', async () => {
    vi.mocked(fetchRaceDetail).mockRejectedValue(new Error('network error'));
    renderRaceDetail();
    await waitFor(() => {
      expect(screen.getByText('レースを読み込めませんでした')).toBeInTheDocument();
    });
  });

  it('does not render RecommendationsCard until AI is run', async () => {
    renderRaceDetail();
    await screen.findByRole('table', { name: '出馬表' });
    expect(screen.queryByText('推奨買目')).not.toBeInTheDocument();
  });

  it('renders RecommendationsCard section after running AI', async () => {
    const user = userEvent.setup();
    renderRaceDetail();
    await screen.findByRole('table', { name: '出馬表' });
    await user.click(screen.getByRole('button', { name: '予想を見る' }));
    expect(await screen.findByText('推奨買目')).toBeInTheDocument();
  });

  it('shows recommendation candidates from API after running AI', async () => {
    const user = userEvent.setup();
    renderRaceDetail();
    await screen.findByRole('table', { name: '出馬表' });
    await user.click(screen.getByRole('button', { name: '予想を見る' }));
    // 既定のタブは出馬表のため、買い目のタブを開く
    await user.click(await screen.findByRole('tab', { name: '1 点ずつ' }));
    await screen.findByText('推奨買目');
    // 「単勝」は条件バーの券種チップにも表示されるため、買い目の combo で特定する
    expect(await screen.findByTitle('1')).toBeInTheDocument();
  });

  it('column header click toggles sort direction', async () => {
    renderRaceDetail();
    await openPreviousModel();

    const oddsHeader = screen.getByRole('columnheader', { name: /単勝オッズ/ });

    // テスト馬A: odds_win=3.5, テスト馬B: odds_win=8.0
    // desc → B(8.0) first; asc → A(3.5) first
    // header は 2 行 (実績/AI 予想グループ行 + カラム行) あるため slice(2) で除く
    const rows = () => within(screen.getByRole('table', { name: '出走馬' })).getAllByRole('row').slice(2);
    // 既定の並び順はスコアの高い順 → A first
    expect(rows()[0]).toHaveTextContent('テスト馬A');

    // Click odds_win: first click → desc → B first
    fireEvent.click(oddsHeader);
    expect(rows()[0]).toHaveTextContent('テスト馬B');

    // Second click → asc → A first
    fireEvent.click(oddsHeader);
    expect(rows()[0]).toHaveTextContent('テスト馬A');
  });

  it('null finish_position rows sort to the bottom in asc order', async () => {
    const raceWithNullFinish: RaceDetailType = {
      ...mockRace,
      entries: [
        { ...mockRace.entries[0], finish_position: null, post_position: 2 },
        { ...mockRace.entries[1], finish_position: 1, post_position: 1 },
      ],
    };
    vi.mocked(fetchRaceDetail).mockResolvedValue(raceWithNullFinish);

    renderRaceDetail();
    await openPreviousModel();

    const finishHeader = within(screen.getByRole('table', { name: '出走馬' })).getByRole('columnheader', { name: /着順/ });
    // First click → desc (non-null 1着 first)
    fireEvent.click(finishHeader);
    // Second click → asc (1着 first, null last)
    fireEvent.click(finishHeader);

    // header は 2 行 (グループ行 + カラム行) あるため slice(2) で除く
    const rows = within(screen.getByRole('table', { name: '出走馬' })).getAllByRole('row').slice(2);
    // テスト馬B has finish_position=1, should be first in asc
    expect(rows[0]).toHaveTextContent('テスト馬B');
    // テスト馬A has null finish_position, should be last
    expect(rows[rows.length - 1]).toHaveTextContent('テスト馬A');
  });


  it('買い方の説明は 1 箇所にまとめ、既定では折り畳んでおく', async () => {
    // EV / 期待値 / 確信度 の注記が画面の各所に分散し、肝心の買い目が
    // 見つけにくくなっていた。推奨買目の下の折り畳み 1 つに集約する。
    const user = userEvent.setup();
    renderRaceDetail();
    await screen.findByRole('table', { name: '出馬表' });
    // 予想を実行する前は、買い方の説明自体を表示しない
    expect(screen.queryByText(/券種ごとの条件と点数/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '予想を見る' }));
    const summary = await screen.findByText(/券種ごとの条件と点数/);
    // 折り畳んだ状態で表示する (毎回読むものではないため)
    expect(summary.closest('details')).not.toHaveAttribute('open');
    expect(screen.getByRole('columnheader', { name: '買う条件' })).toBeInTheDocument();
    expect(screen.getByText(/モデル1位。オッズ/)).toBeInTheDocument();
    // **券種ごとの説明が 1 行で完結すること。** 確信度の定義も点数の式も券種で異なり、
    // 別の場所に表示すると、対応関係を確認しながら読むことになる。
    // 「確信度」は推奨買目の表にもある見出しのため、説明パネル内に限定して探す
    const panel = within(summary.closest('details') as HTMLElement);
    expect(panel.getByRole('columnheader', { name: /確信度/ })).toBeInTheDocument();
    expect(panel.getByRole('columnheader', { name: /1 点 = 100 円/ })).toBeInTheDocument();
    // 全券種を 1 行ずつ表示する。下限も数え方も券種で異なるため、まとめると
    // 表の外に説明を書くことになる
    expect(panel.getByText('1着だった割合')).toBeInTheDocument();
    expect(panel.getByText('3着以内だった割合')).toBeInTheDocument();
    expect(panel.getByText('1-2着がこの2頭')).toBeInTheDocument();
    expect(panel.getByText('3着以内にこの2頭')).toBeInTheDocument();
    expect(panel.getByText('1-2-3着がこの順')).toBeInTheDocument();
    // 連系は 5 券種を 1 行ずつ。下限は「買う条件」の列に表示し、表の外に別の行を設けない
    for (const bt of ['馬連', 'ワイド', '馬単', '三連複', '三連単']) {
      expect(panel.getByRole('cell', { name: bt })).toBeInTheDocument();
    }
    expect(panel.queryByText(/^連系の下限：/)).not.toBeInTheDocument();
    expect(panel.getByText(/5 ×（確信度 ÷ 25%）²/)).toBeInTheDocument();
  });

  it('shows race name in PageHeader title when name is set', async () => {
    renderRaceDetail();
    // PageHeader title should be the race name (日本ダービー), not "東京 G1"
    expect(await screen.findByRole('heading', { name: /日本ダービー/ })).toBeInTheDocument();
  });


  it('falls back to "course race_class" in title when name is null', async () => {
    const raceNoName: RaceDetailType = { ...mockRace, name: null };
    vi.mocked(fetchRaceDetail).mockResolvedValue(raceNoName);
    renderRaceDetail();
    expect(await screen.findByRole('heading', { name: /東京 G1/ })).toBeInTheDocument();
  });

  // ── Shutuba fetch (button-driven) ─────────────────────────────────────────





  it('出走馬の行を開くと、そのレース日より前の過去走が表示される', async () => {
    const user = userEvent.setup();
    renderRaceDetail();
    await screen.findByRole('table', { name: '出馬表' });

    // 開く前は過去走を取得しない (先に 18 頭分を取得すると処理が重くなるため)
    expect(vi.mocked(fetchHorseHistory)).not.toHaveBeenCalled();

    await user.click(screen.getByText('テスト馬A'));

    expect(await screen.findByText('前走レース')).toBeInTheDocument();
    // **レース当日より前**のみを取得する (当日の結果は予想の根拠にできないため)
    expect(vi.mocked(fetchHorseHistory)).toHaveBeenCalledWith(
      '2019100001',
      expect.objectContaining({ before: '2024-06-01' })
    );
  });
});

describe('RaceDetail — 割安度', () => {
  const edge = {
    race_id: '202406010101',
    source: 'walkforward' as const,
    variant: 'full' as const,
    odds: 'confirmed' as const,
    runners: [
      edgeRunner({ post_position: 1, horse_name: 'テスト馬A', p_top3: 0.4, market_top3: 0.5 }),
      edgeRunner({
        post_position: 2,
        horse_name: 'テスト馬B',
        p_top3: 0.6,
        market_top3: 0.5,
        ev_place: 1.12,
        pick_place: true,
        return_place: 0,
        reasons: [
          { label: '過去走', effect: 0.2 },
          { label: '騎手', effect: -0.01 },
        ],
      }),
    ],
  };
  const board = () => within(screen.getByRole('table', { name: '出馬表' }));

  it('AI の見立てが高い順に並べ、買い候補に印を付ける', async () => {
    vi.mocked(fetchEdgeRace).mockResolvedValue(edge);
    renderRaceDetail();
    await screen.findByText('買い');
    const rows = board().getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('テスト馬B');
    expect(rows[0]).toHaveTextContent('1.12');
    expect(within(rows[0]).getByRole('img')).toHaveAccessibleName('AI 60.0%、市場 50.0%');
    expect(screen.getByText('過去走を市場より高く評価')).toBeInTheDocument();
    expect(screen.getByText('はずれ')).toBeInTheDocument();
  });

  it('単勝に切り替えると、単勝の見立てとオッズになる', async () => {
    const user = userEvent.setup();
    vi.mocked(fetchEdgeRace).mockResolvedValue(edge);
    renderRaceDetail();
    await user.click(await screen.findByRole('button', { name: '1着（単勝）' }));
    expect(board().getAllByRole('img')[0]).toHaveAccessibleName('AI 17.0%、市場 16.0%');
    expect(board().queryByText('買い')).not.toBeInTheDocument();
  });

  it('馬番で並べ替えられる', async () => {
    const user = userEvent.setup();
    vi.mocked(fetchEdgeRace).mockResolvedValue(edge);
    renderRaceDetail();
    await screen.findByText('買い');
    await user.click(board().getByRole('button', { name: '番' }));
    expect(board().getAllByRole('row')[1]).toHaveTextContent('テスト馬A');
  });

  it('オッズが揃っていないレースでは、出馬表だけを馬番順に表示する', async () => {
    renderRaceDetail();
    expect(await screen.findByText(/割安な馬を計算できません/)).toBeInTheDocument();
    expect(board().getAllByRole('row')[1]).toHaveTextContent('テスト馬A');
    expect(board().queryByRole('img')).not.toBeInTheDocument();
  });

  it('出馬表が無ければ、ボタンを押したときだけ取り込む', async () => {
    const user = userEvent.setup();
    vi.mocked(fetchRaceDetail).mockResolvedValue(mockRaceNoEntries);
    renderRaceDetail();
    const button = await screen.findByRole('button', { name: '出馬表を取り込む' });
    expect(vi.mocked(runShutubaScraper)).not.toHaveBeenCalled();
    await user.click(button);
    expect(vi.mocked(runShutubaScraper)).toHaveBeenCalledWith({ race_ids: ['202406010101'] });
    // 取り込みが終わったら、出馬表を読み直す
    await waitFor(() => {
      expect(vi.mocked(fetchRaceDetail).mock.calls.length).toBeGreaterThan(1);
    });
  });
});

describe('RaceDetail — この日のレース', () => {
  // この行は場をまたいで移動できる唯一の導線。前後移動は race_id の末尾を ±1
  // するのみで、同じ開催の中でしか移動できず、京都のレースへ移動する手段はほかに無い。
  //
  // 以前は vi.mock の factory に fetchRacesByDate が無く、queryFn が undefined を
  // 呼び出し、picker はエラーを表示せずに null を返していた。テストは 32 件すべて
  // 成功していたが、この部品は一度も描画されていなかった。

  it('別の場のレースへのリンクを表示する', async () => {
    renderRaceDetail();

    const nav = await screen.findByRole('navigation', { name: 'この日のレース' });
    expect(within(nav).getByText('東京')).toBeInTheDocument();
    expect(within(nav).getByText('京都')).toBeInTheDocument();

    const kyoto = within(nav).getByTitle('京都のオープン');
    expect(kyoto).toHaveAttribute('href', '/races/202408020211?date=2024-06-01');
  });

  it('現在開いているレースにのみ印を付ける', async () => {
    renderRaceDetail();

    const nav = await screen.findByRole('navigation', { name: 'この日のレース' });
    const current = within(nav).getAllByRole('link').filter(
      (a) => a.getAttribute('aria-current') === 'page'
    );
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveAttribute('href', '/races/202406010101?date=2024-06-01');
  });

  it('レース番号は先頭の 0 を省いて表示する', async () => {
    renderRaceDetail();

    const nav = await screen.findByRole('navigation', { name: 'この日のレース' });
    expect(within(nav).getByTitle('3歳未勝利')).toHaveTextContent('1');
    expect(within(nav).getByTitle('第91回日本ダービー(GI)')).toHaveTextContent('11');
  });

  it('その日のレースを取得できていなければ、行ごと表示しない', async () => {
    vi.mocked(fetchRacesByDate).mockResolvedValue({ races: [] });
    renderRaceDetail();

    await screen.findByRole('heading', { name: /日本ダービー/ });
    expect(screen.queryByRole('navigation', { name: 'この日のレース' })).toBeNull();
  });
});
