import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Settings } from '../routes/Settings';

vi.mock('../lib/api', () => ({
  fetchSettings: vi.fn(),
  updateSettings: vi.fn(),
  formatErrorMessage: vi.fn().mockResolvedValue('エラー'),
}));

import { fetchSettings, updateSettings } from '../lib/api';

const saved = { rate_min_seconds: 3, rate_max_seconds: 6, night_min_seconds: 5 };

function renderSettings() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Settings />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchSettings).mockResolvedValue(saved);
  vi.mocked(updateSettings).mockResolvedValue(saved);
});

describe('Settings', () => {
  it('保存されている取得間隔を表示し、変更するまで保存できない', async () => {
    renderSettings();
    expect(await screen.findByLabelText('最短の間隔')).toHaveValue(3);
    expect(screen.getByLabelText('最長の間隔')).toHaveValue(6);
    expect(screen.getByRole('button', { name: '変更を保存' })).toBeDisabled();
  });

  it('変更した取得間隔を保存する', async () => {
    const user = userEvent.setup();
    renderSettings();
    const min = await screen.findByLabelText('最短の間隔');
    await user.clear(min);
    await user.type(min, '4');
    await user.click(screen.getByRole('button', { name: '変更を保存' }));
    await waitFor(() =>
      expect(vi.mocked(updateSettings)).toHaveBeenCalledWith({ ...saved, rate_min_seconds: 4 })
    );
  });

  it.each([
    ['最短の間隔', '1', '3 秒以上にしてください'],
    ['最短の間隔', '8', '最短の間隔以上にしてください'],
  ])('%s を %s 秒にすると保存しない', async (label, value, message) => {
    const user = userEvent.setup();
    renderSettings();
    const input = await screen.findByLabelText(label);
    await user.clear(input);
    await user.type(input, value);
    await user.click(screen.getByRole('button', { name: '変更を保存' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(vi.mocked(updateSettings)).not.toHaveBeenCalled();
  });

  it('読み込めなければエラーを表示する', async () => {
    vi.mocked(fetchSettings).mockRejectedValue(new Error('500'));
    renderSettings();
    expect(await screen.findByText('設定を読み込めませんでした')).toBeInTheDocument();
  });
});
