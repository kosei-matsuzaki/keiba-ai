import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { RaceDetail } from '../routes/RaceDetail';
import type { RaceDetail as RaceDetailType } from '../types/api';
import { betOf } from './betFixture';
import { edgeRunner } from './edgeFixture';

vi.mock('../lib/api', () => ({
  createBetsBulk: vi.fn(),
  deleteBets: vi.fn(),
  fetchBets: vi.fn(),
  fetchEdgeDay: vi.fn(),
  fetchHealth: vi.fn(),
  fetchEdgeRace: vi.fn(),
  fetchRaceDetail: vi.fn(),
  fetchRacesByDate: vi.fn(),
  fetchHorseHistory: vi.fn(),
  formatErrorMessage: vi.fn().mockResolvedValue('エラーが発生しました'),
  isNotFoundError: vi.fn().mockReturnValue(false),
}));

import {
  createBetsBulk,
  fetchBets,
  fetchEdgeDay,
  fetchEdgeRace,
  fetchHorseHistory,
  fetchRaceDetail,
  fetchRacesByDate,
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
      odds_place: [1.9, 2.8],
      popularity: 2,
      finish_position: 2,
    },
  ],
};

const mockRaceNoEntries: RaceDetailType = {
  ...mockRace,
  entries: [],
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

beforeEach(() => {
  // 呼び出し回数がテスト間でリークしないようにクリアする (実装は維持される)
  vi.clearAllMocks();
  vi.mocked(fetchRaceDetail).mockResolvedValue(mockRace);
  vi.mocked(fetchRacesByDate).mockResolvedValue(mockDayRaces);
  vi.mocked(fetchEdgeRace).mockRejectedValue(new Error('404'));
  vi.mocked(fetchEdgeDay).mockResolvedValue({ date: '2024-06-01', races: [] });
  vi.mocked(fetchBets).mockResolvedValue({ total: 0, items: [] });
  vi.mocked(createBetsBulk).mockResolvedValue({ total: 1, items: [] });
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
  // 個別のテストで true にした値が後続のテストに影響しないよう、毎回リセットする
  vi.mocked(isNotFoundError).mockReturnValue(false);
});

describe('RaceDetail', () => {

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
      expect(screen.getByText('このレースの情報はありません')).toBeInTheDocument();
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

    expect(await screen.findByRole('link', { name: '前走レース' })).toHaveAttribute(
      'href',
      '/race/202405050101?date=2024-05-05'
    );
    expect(screen.getByText('テスト騎手')).toBeInTheDocument();
    expect(screen.getByText(/京都芝右2000m/)).toBeInTheDocument();
    // **レース当日より前**のみを取得する (当日の結果は予想の根拠にできないため)
    expect(vi.mocked(fetchHorseHistory)).toHaveBeenCalledWith(
      '2019100001',
      expect.objectContaining({ before: '2024-06-01' })
    );
  });
});

describe('過去走のレース名', () => {
  it('地方のレースは画面が無いため、リンクにしない', async () => {
    const history = await fetchHorseHistory('2019100001', {});
    vi.mocked(fetchHorseHistory).mockResolvedValue({
      ...history,
      runs: [{ ...history.runs[0], race_id: '202445100511', course: '川崎', surface: 'ダ', distance: 2100 }],
    });
    renderRaceDetail();
    await screen.findByRole('table', { name: '出馬表' });
    await userEvent.setup().click(screen.getByText('テスト馬A'));

    expect(await screen.findByText('前走レース')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '前走レース' })).not.toBeInTheDocument();
    expect(screen.getByText(/川崎ダ左2100m/)).toBeInTheDocument();
  });
});

describe('RaceDetail — 購入候補と出馬表', () => {
  const edge = {
    race_id: '202406010101',
    source: 'walkforward' as const,
    odds: 'fixed' as const,
    minutes_before: 6,
    runners: [
      edgeRunner({ post_position: 1, horse_name: 'テスト馬A', p_top3: 0.4, market_top3: 0.5 }),
      edgeRunner({
        post_position: 2,
        horse_name: 'テスト馬B',
        p_top3: 0.6,
        market_top3: 0.5,
        ev_place: 1.12,
        pick_place: true,
        return_win: 0,
        return_place: 0,
        factors: {
          win: [{ label: '血統', effect: 0.004 }],
          place: [
            { label: '着順', effect: 0.12 },
            { label: '騎手', effect: -0.01 },
          ],
        },
      }),
    ],
  };
  const board = () => within(screen.getByRole('table', { name: '出馬表' }));

  const advice = () => screen.findByRole('button', { name: /^おすすめの買い方/ });

  it('単勝と複勝の予測、オッズ、期待値を 2 段に並べ、隣に比べる値を示す', async () => {
    vi.mocked(fetchEdgeRace).mockResolvedValue(edge);
    renderRaceDetail();
    await screen.findByRole('combobox', { name: '並べ替え' });
    const [, a, b] = board().getAllByRole('row');
    expect(a).toHaveTextContent('テスト馬A');
    const cells = within(b).getAllByRole('cell').map((x) => x.textContent?.trim());
    expect(cells.slice(2)).toEqual([
      '2着',
      '単勝', '17.0%', '16.0%', '5.0', '8.0', '0.85',
      '複勝', '60.0%', '50.0%', '1.5〜2.1', '1.9〜2.8', '1.12',
    ]);
    // 確定した複勝オッズが届いていない馬
    expect(a).toHaveTextContent('1.5〜2.1—');
  });

  it('券種を切り替えずに、どちらの列でも並べ替えられる', async () => {
    const user = userEvent.setup();
    vi.mocked(fetchEdgeRace).mockResolvedValue(edge);
    renderRaceDetail();
    await user.click(await screen.findByRole('combobox', { name: '並べ替え' }));
    await user.click(screen.getByRole('option', { name: '複勝のAI' }));
    expect(board().getAllByRole('row')[1]).toHaveTextContent('テスト馬B');
    await user.click(screen.getByRole('combobox', { name: '並べ替え' }));
    await user.click(screen.getByRole('option', { name: '馬番' }));
    expect(board().getAllByRole('row')[1]).toHaveTextContent('テスト馬A');
  });

  it('期待値が 1 以上でも購入額が 100 円に届かない馬は、行を開くと理由を示す', async () => {
    vi.mocked(fetchEdgeRace).mockResolvedValue({
      ...edge, runners: [edgeRunner({ post_position: 1, ev_win: 1.03 }), edge.runners[1]],
    });
    renderRaceDetail();
    await screen.findByRole('combobox', { name: '並べ替え' });
    expect(screen.queryByText(/配分が50円未満のため/)).toBeNull();
    await userEvent.click(screen.getByText('テスト馬A'));
    expect(screen.getByText('単勝は配分が50円未満のため、購入なし')).toBeInTheDocument();
  });

  it('おすすめの買い方は畳んでおき、押すと 1 点ずつ見せる', async () => {
    vi.mocked(fetchEdgeRace).mockResolvedValue(edge);
    renderRaceDetail();
    const row = await advice();
    expect(row).toHaveAttribute('aria-expanded', 'false');
    expect(row).toHaveTextContent('1点・100円');
    expect(row).toHaveTextContent('1点中 0点的中');
    expect(screen.queryByText('不的中')).toBeNull();
    await userEvent.click(row);
    expect(screen.getByText('主な要因: 着順')).toBeInTheDocument();
    expect(screen.getByText('不的中')).toBeInTheDocument();
  });

  it('連系の候補も、単勝と複勝に続けて同じ一覧に並べ、合わせて数える', async () => {
    const combos = [{ bet: 'exacta' as const, numbers: [12, 3], price: 42.1, ev: 1.26, stake: 200, paid: null }];
    vi.mocked(fetchEdgeRace).mockResolvedValue({ ...edge, combos });
    renderRaceDetail();
    const row = await advice();
    expect(row).toHaveTextContent('2点・300円');
    await userEvent.click(row);
    expect(screen.getByText('馬単').closest('li')).toHaveTextContent('想定オッズ42.1期待値1.26購入額200円');
  });

  it('候補が無ければ、開けない行にして最も高い期待値を示す', async () => {
    vi.mocked(fetchEdgeRace).mockResolvedValue({ ...edge, runners: [edgeRunner({})] });
    renderRaceDetail();
    expect(await screen.findByText('なし（単勝の期待値は最高 0.85）')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^おすすめの買い方/ })).toBeNull();
  });

  it('発走前のオッズで選んだ候補でなければ、成績を計算しない', async () => {
    vi.mocked(fetchEdgeRace).mockResolvedValue({ ...edge, source: 'model', odds: 'live' });
    renderRaceDetail();
    const row = await advice();
    expect(row).not.toHaveTextContent('点的中');
    await userEvent.click(row);
    expect(screen.getByText(/最後に取得したオッズで計算/)).toBeInTheDocument();
  });

  it('発走前は、残り時間とオッズの時点を示し、古いオッズは警告の色にする', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2024-06-01T15:28:00+09:00') });
    vi.mocked(fetchRaceDetail).mockResolvedValue({
      ...mockRace, post_time: '2024-06-01T15:40:00+09:00', entries: mockRace.entries.map((e) => ({ ...e, finish_position: null })),
    });
    const live = { ...edge, source: 'model' as const, odds: 'live' as const, odds_at: '2024-06-01 13:30:00' };
    vi.mocked(fetchEdgeRace).mockResolvedValue({
      ...live, runners: edge.runners.map((r) => ({ ...r, return_win: null, return_place: null })),
    });
    renderRaceDetail();
    await userEvent.click(await advice());
    expect(screen.getByText('あと12分')).toHaveClass('text-warning');
    expect(screen.getByText(/^13:30 時点の暫定/)).toHaveClass('text-warning');
    expect(screen.getByRole('link', { name: '即PATを開く' })).toBeInTheDocument();
    vi.useRealTimers();
  });

  it('前日までのオッズしか無ければ、予想だけを示して当日のオッズを待つ', async () => {
    vi.mocked(fetchEdgeRace).mockResolvedValue({
      ...edge, source: 'model', odds: 'live', odds_at: '2024-05-31 20:55:00',
      runners: edge.runners.map((r) => ({ ...r, pick_win: false, pick_place: false })),
    });
    renderRaceDetail();
    expect(await screen.findByText('当日のオッズ待ち')).toBeInTheDocument();
    expect(board().getAllByText('1.12')).toHaveLength(1);
    expect(board().queryByText('購入額')).toBeNull();
  });

  it('予測の差の内訳は両方の券種を並べ、合計が差に一致する', async () => {
    const user = userEvent.setup();
    vi.mocked(fetchEdgeRace).mockResolvedValue(edge);
    renderRaceDetail();
    await screen.findByRole('combobox', { name: '並べ替え' });
    await user.click(screen.getByRole('button', { name: 'テスト馬B' }));
    // 1着は 16.0% → 17.0%。要因に示すのは 0.4 で、残りは「その他」
    const text = (name: string) =>
      board().getAllByRole('table', { name })
        .flatMap((t) => within(t).getAllByRole('row').slice(1).map((r) => [...r.children].map((x) => x.textContent)));
    expect(text('差の内訳')).toEqual([
      ['着順', '—', '+12.0'], ['騎手', '—', '−1.0'], ['血統', '+0.4', '—'], ['その他', '+0.6', '−1.0'],
    ]);
    const sums = text('期待値の計算');
    expect(sums).toContainEqual(['AI と市場の差', '+1.0', '+10.0']);
    expect(sums).toContainEqual(['AI の予測', '17.0%', '60.0%']);
    expect(sums).toContainEqual(['× 払戻の見込み', '5.0倍', '1.8倍']);
  });

  it('発走前の予想には、確定オッズを並べない', async () => {
    vi.mocked(fetchEdgeRace).mockResolvedValue({ ...edge, odds: 'live' });
    vi.mocked(fetchRaceDetail).mockResolvedValue({
      ...mockRace, entries: mockRace.entries.map((e) => ({ ...e, finish_position: null, odds_place: null })),
    });
    renderRaceDetail();
    await screen.findByRole('combobox', { name: '並べ替え' });
    expect(board().queryByText('確定')).not.toBeInTheDocument();
  });

  it('このレースの購入を、候補を選んだ状態から記録する', async () => {
    const user = userEvent.setup();
    vi.mocked(fetchEdgeRace).mockResolvedValue(edge);
    vi.mocked(fetchEdgeDay).mockResolvedValue({ date: '2024-06-01', races: [edge] });
    renderRaceDetail();
    await advice();
    expect(screen.queryByText('購入した馬券')).toBeNull();
    await user.click(screen.getByRole('button', { name: '購入を記録' }));
    // 開いただけでは登録しない
    const submit = await screen.findByRole('button', { name: '記録する' });
    expect(createBetsBulk).not.toHaveBeenCalled();
    await user.click(submit);
    expect(createBetsBulk).toHaveBeenCalledWith({
      race_id: '202406010101',
      points: [{ bet_type: '複勝', combo: '2', stake: 100, source: 'recommendation' }],
    });
  });

  it('購入済みの馬券のうち、このレースの分だけを示す', async () => {
    vi.mocked(fetchBets).mockResolvedValue({
      total: 2, items: [betOf({ race_id: '202406010101', stake: 700 }), betOf({ stake: 900 })],
    });
    renderRaceDetail();
    const row = await screen.findByRole('button', { name: /^購入した馬券/ });
    expect(row).toHaveTextContent('1点購入700円');
    await userEvent.click(row);
    await userEvent.click(screen.getByRole('button', { name: '中山1R の馬券を編集' }));
    expect(await screen.findByRole('dialog', { name: '購入した馬券を編集' })).toBeInTheDocument();
  });

  it('オッズが揃っていないレースでは、出馬表だけを馬番順に表示する', async () => {
    renderRaceDetail();
    expect(await screen.findByText('オッズが揃っていないため、計算できません。')).toBeInTheDocument();
    expect(board().getAllByRole('row')[1]).toHaveTextContent('テスト馬A');
    expect(board().queryByText('期待値')).not.toBeInTheDocument();
  });

  it('出馬表が無ければ、操作を求めずに自動で表示することを伝える', async () => {
    vi.mocked(fetchRaceDetail).mockResolvedValue(mockRaceNoEntries);
    renderRaceDetail();
    expect(await screen.findByText('出馬表はまだありません')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /取り込|更新/ })).not.toBeInTheDocument();
  });
});

describe('RaceDetail — この日のレース', () => {
  it('別の場のレースへのリンクを表示する', async () => {
    renderRaceDetail();

    const nav = await screen.findByRole('navigation', { name: 'この日のレース' });
    expect(within(nav).getByRole('group', { name: '東京' })).toBeInTheDocument();
    expect(within(nav).getByRole('group', { name: '京都' })).toBeInTheDocument();

    const kyoto = within(nav).getByTitle('京都のオープン');
    expect(kyoto).toHaveAttribute('href', '/race/202408020211?date=2024-06-01');
  });

  it('現在開いているレースにのみ印を付ける', async () => {
    renderRaceDetail();

    const nav = await screen.findByRole('navigation', { name: 'この日のレース' });
    const current = within(nav).getAllByRole('link').filter(
      (a) => a.getAttribute('aria-current') === 'page'
    );
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveAttribute('href', '/race/202406010101?date=2024-06-01');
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
