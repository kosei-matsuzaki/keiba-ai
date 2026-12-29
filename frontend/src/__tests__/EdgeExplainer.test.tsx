import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import { EdgeExplainer } from '../components/EdgeExplainer';
import { exampleRunners } from '../lib/edge';
import { edgeReport, edgeRunner } from './edgeFixture';

vi.mock('../lib/api', () => ({ fetchEdgeRace: vi.fn() }));
import { fetchEdgeRace } from '../lib/api';

const longshot = edgeRunner({
  post_position: 17, horse_name: '割安な馬', win_odds: 28.5, p_win: 0.05, market_win: 0.041,
  ev_win: 1.43, pick_win: true, stake_win: 200, finish_position: 2,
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
    race_id: '202609050407', source: 'walkforward', odds: 'fixed', minutes_before: 6,
    runners: [favorite, longshot],
  });
});

describe('EdgeExplainer', () => {
  it('開くと、購入額の決め方を API の値で説明する', () => {
    open();
    expect(screen.getByText(/基準額 10,000円 ×/)).toBeInTheDocument();
    expect(screen.getByText(/1点の上限は 500円/)).toBeInTheDocument();
  });

  it('例の表に、割安な馬の購入額と本命の見送りを並べる', async () => {
    open();
    const table = await screen.findByRole('table', { name: '単勝の計算の例' });
    const pick = within(table).getByText('割安な馬').closest('tr')!;
    expect(within(pick).getByText('1.43')).toBeInTheDocument();
    expect(within(pick).getAllByText('200円')).not.toHaveLength(0);
    const top = within(table).getByText('本命の馬').closest('tr')!;
    expect(within(top).getAllByText('見送り')).not.toHaveLength(0);
  });

  it('市場の予測と AI の予測の違いを並べる', () => {
    open();
    const table = screen.getByRole('table', { name: '市場の予測と AI の予測の違い' });
    const row = within(table).getByText('使用するデータ').closest('tr')!;
    expect(within(row).getByText('オッズのみ')).toBeInTheDocument();
    expect(within(row).getByText(/過去走・騎手/)).toBeInTheDocument();
  });

  it('例のレースを読めないときは、例だけを省く', async () => {
    vi.mocked(fetchEdgeRace).mockRejectedValue(new Error('404'));
    open();
    expect(await screen.findByText('購入方法ごとの回収率')).toBeInTheDocument();
    expect(screen.queryByText('計算の例')).not.toBeInTheDocument();
  });

  it('購入方法ごとの回収率に、購入した点数を添える', () => {
    open();
    for (const m of edgeReport.methods.win) {
      expect(screen.getAllByText(`${m.bets.toLocaleString('ja-JP')}点`).length).toBeGreaterThan(0);
    }
  });

  it('期待値の帯ごとに、見込みと実際の回収率を並べる', () => {
    open();
    const table = screen.getByRole('table', { name: '単勝の期待値と回収率' });
    const [, low, middle, high] = within(table).getAllByRole('row');
    expect(low).toHaveTextContent('0.6 未満5,00053.0%55.0%');
    expect(middle).toHaveTextContent('1.0〜1.1');
    expect(high).toHaveTextContent('1.1 以上');
  });

  it('判断した後のオッズの変動を、購入候補と全体で並べる', () => {
    open();
    const table = screen.getByRole('table', { name: '判断した後のオッズの変動' });
    expect(within(table).getByText('単勝オッズ').closest('tr')).toHaveTextContent('−3.2%+0.4%±12%');
  });

  it('連系は、検証済みのときだけ、近年の成績と並べて示す', () => {
    open();
    const table = screen.getByRole('table', { name: '連系の成績' });
    expect(within(table).getByText('馬単').closest('tr')).toHaveTextContent('110.0%102%〜118%105.0%98.0%');
    expect(within(table).getAllByRole('row')).toHaveLength(5);
    cleanup();
    open({ ...edgeReport, combos: undefined });
    expect(screen.queryByRole('table', { name: '連系の成績' })).toBeNull();
  });

  it('候補の無いオッズ帯は回収率を出さない', () => {
    open();
    const table = screen.getByRole('table', { name: '単勝オッズごとの購入候補と回収率' });
    const row = within(table).getByText('5〜100倍').closest('tr')!;
    expect(within(row).getAllByText('—')).toHaveLength(2);
    expect(within(table).getByText('100倍以上')).toBeInTheDocument();
  });
});

describe('exampleRunners', () => {
  it('同じ馬を 2 度並べない', () => {
    const rows = exampleRunners([favorite, longshot]);
    expect(rows.map((r) => r.role)).toEqual(['期待値が最も高い', 'AI の本命']);
    expect(exampleRunners([])).toEqual([]);
  });
});
