import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import { EdgeExplainer } from '../components/EdgeExplainer';
import { exampleRunners } from '../lib/edge';
import { edgeReport, edgeRunner } from './edgeFixture';

vi.mock('../lib/api', () => ({ fetchEdgeRace: vi.fn() }));
import { fetchEdgeRace } from '../lib/api';

const longshot = edgeRunner({
  post_position: 17, horse_name: '割安な馬', win_odds: 28.5, p_win: 0.05, market_win: 0.041,
  ev_win: 1.43, pick_win: true, finish_position: 2,
});
const favorite = edgeRunner({
  post_position: 12, horse_name: '本命の馬', win_odds: 3.2, p_win: 0.24, market_win: 0.23,
  ev_win: 0.77, finish_position: 1,
});

function open(report = edgeReport) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <EdgeExplainer report={report} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const toggle = screen.getByRole('button', { name: 'Edge の仕組み' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText('購入候補を決定する流れ')).not.toBeInTheDocument();
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

beforeEach(() => {
  vi.mocked(fetchEdgeRace).mockReset().mockResolvedValue({
    race_id: '202609050407', source: 'walkforward', variant: 'win_place', odds: 'fixed', minutes_before: 6,
    runners: [favorite, longshot],
  });
});

describe('EdgeExplainer', () => {
  it('開くと、購入の基準を検証結果の値で説明する', () => {
    open();
    expect(screen.getByText(/単勝で 1\.10 以上、複勝で 1\.05/)).toBeInTheDocument();
    expect(screen.getByText(/単勝オッズが 60 倍以上の馬は除外します/)).toBeInTheDocument();
  });

  it('例の表に、割安な馬の候補と本命の見送りを並べる', async () => {
    open();
    const table = await screen.findByRole('table', { name: '単勝の計算の例' });
    const pick = within(table).getByText('割安な馬').closest('tr')!;
    expect(within(pick).getByText('1.43')).toBeInTheDocument();
    expect(within(pick).getAllByText('候補')).not.toHaveLength(0);
    const top = within(table).getByText('本命の馬').closest('tr')!;
    expect(within(top).getAllByText('見送り')).not.toHaveLength(0);
  });

  it('市場の予測と AI の予測の違いを並べる', () => {
    open();
    const table = screen.getByRole('table', { name: '市場の予測と AI の予測の違い' });
    const row = within(table).getByText('使用するデータ').closest('tr')!;
    expect(within(row).getByText('オッズのみ')).toBeInTheDocument();
    expect(within(row).getByText(/過去走・騎手/)).toBeInTheDocument();
    expect(screen.getByText(/60 倍以上の馬は、確率のわずかな誤差/)).toBeInTheDocument();
  });

  it('例のレースを読めないときは、例だけを省く', async () => {
    vi.mocked(fetchEdgeRace).mockRejectedValue(new Error('404'));
    open();
    expect(await screen.findByText('購入方法ごとの回収率')).toBeInTheDocument();
    expect(screen.queryByText('計算の例')).not.toBeInTheDocument();
  });

  it('購入候補を選ぶ時点ごとに、点数と回収率を並べる', () => {
    open();
    const example = screen.getByRole('table', { name: 'オッズが下がった場合の計算の例' });
    expect(within(example).getByText('1.15')).toBeInTheDocument();
    expect(within(example).getByText('0.92')).toBeInTheDocument();
    const list = screen.getByRole('list', { name: '複勝の購入候補を選ぶ時点と回収率' });
    const [early, chosen, closed] = within(list).getAllByRole('listitem');
    expect(early).toHaveTextContent('発走の約 11 分前400点');
    expect(chosen).toHaveTextContent('発走の約 6 分前（採用）200点');
    expect(chosen).toHaveTextContent('102.0%');
    expect(closed).toHaveTextContent('確定オッズ（購入には使用できない）');
  });

  it('三連複は、検証済みのときだけ試験中として成績を示す', () => {
    const result = { bets: 100, roi: 1.24, ci: [1.05, 1.43] as [number, number], hit_rate: 0.03 };
    open({
      ...edgeReport,
      trio: {
        rule: 1.2, max_odds: 100, first_year: 2019, later_from: 2023, days: 50, chosen: result,
        later: { ...result, roi: 0.98 }, drift: [{ sigma: 0.05, ...result }, { sigma: 0.1, ...result }],
      },
    });
    const table = screen.getByRole('table', { name: '三連複の成績' });
    expect(within(table).getByText('2023年以降のみ').closest('tr')).toHaveTextContent('98.0%');
    expect(within(table).getAllByRole('row')).toHaveLength(4); // 見出し、全期間、2023年以降、±10%
  });

  it('候補の無いオッズ帯は回収率を出さない', () => {
    open();
    const table = screen.getByRole('table', { name: '単勝オッズごとの購入候補と回収率' });
    const row = within(table).getByText('5〜60倍').closest('tr')!;
    expect(within(row).getAllByText('—')).toHaveLength(2);
  });
});

describe('exampleRunners', () => {
  it('同じ馬を 2 度並べず、単勝の割合は合計 1 になるように計算する', () => {
    const rows = exampleRunners([favorite, longshot]);
    expect(rows.map((r) => r.role)).toEqual(['期待値が最も高い', 'AI の本命']);
    expect(rows[0].share + rows[1].share).toBeCloseTo(1);
    expect(exampleRunners([])).toEqual([]);
  });
});
