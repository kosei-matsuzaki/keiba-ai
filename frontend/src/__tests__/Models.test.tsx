import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { Models } from '../routes/Models';

vi.mock('../lib/api', () => ({
  fetchEdgeReport: vi.fn().mockRejectedValue(new Error('404')),
}));

describe('Models', () => {
  it('学習していないときは、その旨を表示する', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <Models />
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(await screen.findByText('Edge はまだ学習されていません')).toBeInTheDocument();
  });
});
