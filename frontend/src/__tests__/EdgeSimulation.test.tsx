import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EdgeSimulation } from '../components/EdgeSimulation';
import { fetchEdgeSimulation } from '../lib/api';
import { simulationData } from './edgeFixture';

vi.mock('../lib/api', () => ({ fetchEdgeSimulation: vi.fn() }));

const show = async () => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <EdgeSimulation />
    </QueryClientProvider>
  );
  await screen.findByText('累計収支');
};
const group = (name: string) => within(screen.getByRole('group', { name }));
const valueOf = (label: string) =>
  screen.getAllByText(label).find((x) => x.tagName === 'DT')!.nextElementSibling!.textContent;

describe('EdgeSimulation', () => {
  beforeEach(() => vi.mocked(fetchEdgeSimulation).mockResolvedValue(simulationData));

  it('最初は、採用中の基準で選んだ単勝の成績を表示する', async () => {
    await show();
    expect(valueOf('回収率')).toBe('800.0%');
    expect(valueOf('収支')).toBe('+700円');
    expect(valueOf('点数')).toBe('1');
    expect(screen.getByText('単勝 / Edge の購入候補 / 期待値は採用中の基準')).toBeInTheDocument();
    expect(screen.getByText(/参考値です/)).toBeInTheDocument();
  });

  it('券種を加え、内訳の行を押すと絞り込み、リセットで戻る', async () => {
    const user = userEvent.setup();
    await show();
    await user.click(group('券種').getByRole('button', { name: '複勝' }));
    expect(valueOf('点数')).toBe('4');
    await user.click(group('集計の単位').getByRole('button', { name: '競馬場' }));
    await user.click(screen.getByRole('button', { name: /^中山 回収率/ }));
    expect(valueOf('点数')).toBe('1');
    expect(group('競馬場').getByRole('button', { name: '中山' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^東京 回収率/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '条件をリセット' }));
    expect(valueOf('点数')).toBe('1');
  });

  it('条件に合う馬券が無ければ、次にする操作を示す', async () => {
    const user = userEvent.setup();
    await show();
    await user.click(group('競馬場').getByRole('button', { name: '東京' }));
    await user.click(group('クラス').getByRole('button', { name: 'G1' }));
    expect(screen.getByText('条件に合う馬券がありません')).toBeInTheDocument();
  });

  it('期待値で選ばない購入方法では、期待値の下限を操作できない', async () => {
    const user = userEvent.setup();
    await show();
    await user.click(group('購入方法').getByRole('button', { name: '1番人気' }));
    expect(screen.getByRole('slider')).toBeDisabled();
  });
});
