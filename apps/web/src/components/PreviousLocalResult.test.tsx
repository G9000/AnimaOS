import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { PreviousLocalResult } from './PreviousLocalResult';

const key = 'animaos.first-task.result.v1';

afterEach(() => {
  sessionStorage.removeItem(key);
  vi.restoreAllMocks();
});

it('does not show an entry on a new tab or when storage is unavailable', () => {
  const { container, unmount } = render(<PreviousLocalResult />);
  expect(container).toBeEmptyDOMElement();
  unmount();
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('Unavailable');
  });
  expect(render(<PreviousLocalResult />).container).toBeEmptyDOMElement();
});

it('shows the original result and evidence as inert text until the owner clears it', async () => {
  const user = userEvent.setup();
  const saved = JSON.stringify({
    markdown: 'Original answer <img src="https://example.test/tracker">',
    sources: [{ name: 'notes.txt', text: 'Saved text' }],
    reply: 'Unsent message',
  });
  sessionStorage.setItem(key, saved);
  const fetch = vi.spyOn(globalThis, 'fetch');
  const { container } = render(<PreviousLocalResult />);
  await user.click(screen.getByText('Previous local result from this tab'));
  expect(screen.getByText(/Original answer/)).toBeVisible();
  await user.click(screen.getByText('Saved details and sources'));
  expect(screen.getByText(/Saved text/)).toHaveTextContent('Unsent message');
  expect(container.querySelector('img, a, form')).toBeNull();
  expect(sessionStorage.getItem(key)).toBe(saved);
  await user.click(screen.getByRole('button', { name: 'Clear saved copy' }));
  expect(container).toBeEmptyDOMElement();
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});
