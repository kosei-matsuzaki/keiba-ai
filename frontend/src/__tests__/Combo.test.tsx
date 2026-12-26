import { expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';

import { Combo } from '../components/Combo';

const titles = () => [...screen.getByRole('img').querySelectorAll('[title]')].map((e) => e.getAttribute('title'));

it('馬番を枠の色で並べ、着順どおりに当てる券種には矢印を入れる', () => {
  const { container, rerender } = render(<Combo type="馬連" combo="1-16" runners={16} />);
  expect(titles()).toEqual(['1枠 白 / 1番', '8枠 桃 / 16番']);
  expect(container.querySelector('svg')).toBeNull();
  rerender(<Combo type="三連単" combo="5→1→8" runners={14} />);
  expect(titles()).toHaveLength(3);
  expect(container.querySelectorAll('svg')).toHaveLength(2);
});

it('枠連の数字は、頭数によらず枠番の色にする', () => {
  render(<Combo type="枠連" combo="3-8" runners={16} />);
  expect(titles().map((t) => t?.slice(0, 2))).toEqual(['3枠', '8枠']);
});
