import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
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
/** 絞り込みの枠を開いて、区分を選ぶ。 */
async function filterBy(user: ReturnType<typeof userEvent.setup>, dim: string, name: string) {
  await user.click(group('絞り込み').getByRole('button', { name: new RegExp(`^${dim}`) }));
  await user.click(within(screen.getByRole('listbox', { name: dim })).getByRole('option', { name }));
  await user.keyboard('{Escape}');
}
const valueOf = (label: string) =>
  screen.getAllByText(label).find((x) => x.tagName === 'DT')!.nextElementSibling!.textContent;

describe('EdgeSimulation', () => {
  beforeEach(() => vi.mocked(fetchEdgeSimulation).mockResolvedValue(simulationData));

  it('最初は、採用中の基準で選んだ単勝の成績を表示する', async () => {
    await show();
    expect(valueOf('回収率')).toBe('800.0%');
    expect(valueOf('収支')).toBe('+700円');
    expect(valueOf('点数')).toBe('1');
    expect(screen.getByText('的中が少ないため参考値')).toBeInTheDocument();
  });

  it('券種を加え、内訳の行を押すと絞り込み、リセットで戻る', async () => {
    const user = userEvent.setup();
    await show();
    await user.click(group('券種').getByRole('button', { name: '複勝' }));
    expect(valueOf('点数')).toBe('4');
    await user.click(screen.getByRole('combobox', { name: '集計の単位' }));
    await user.click(screen.getByRole('option', { name: '競馬場' }));
    await user.click(screen.getByRole('button', { name: /^中山 回収率/ }));
    expect(valueOf('点数')).toBe('1');
    // 内訳で選んだ区分は、絞り込みのボタンにも出る。内訳には、ほかの区分も残る
    expect(group('絞り込み').getByRole('button', { name: '競馬場 中山' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^東京 回収率/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '条件をリセット' }));
    expect(valueOf('点数')).toBe('1');
  });

  it('条件に合う馬券が無ければ、次にする操作を示す', async () => {
    const user = userEvent.setup();
    await show();
    await filterBy(user, '競馬場', '東京');
    await filterBy(user, 'クラス', 'G1');
    expect(screen.getByText('条件に合う馬券がありません')).toBeInTheDocument();
  });

  it('連系だけにすると、連系に無い分類を外す', async () => {
    const user = userEvent.setup();
    await show();
    await user.click(group('券種').getByRole('button', { name: '三連複' }));
    await user.click(group('券種').getByRole('button', { name: '単勝' }));
    expect(valueOf('点数')).toBe('2');
    expect(valueOf('収支')).toBe('+5,600円');
    expect(group('絞り込み').queryByRole('button', { name: /^単勝オッズ/ })).toBeNull();
  });

  it('基準額を変えると購入額が変わり、採用中の金額に戻せる', async () => {
    const user = userEvent.setup();
    await show();
    const bank = screen.getByRole('slider', { name: '基準額' });
    expect(bank).toHaveAttribute('aria-valuetext', '10,000円');
    fireEvent.change(bank, { target: { value: '30000' } });
    expect(valueOf('収支')).toBe('+2,100円');
    await user.click(screen.getByRole('button', { name: '基準に戻す（基準額）' }));
    expect(valueOf('収支')).toBe('+700円');
    expect(bank).toHaveValue('10000');
  });
});
