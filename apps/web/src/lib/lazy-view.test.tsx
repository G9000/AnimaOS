import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { lazyView } from './lazy-view';

const Page = ({ name }: { name: string }) => <p>{name}</p>;

it('shares one pending import and renders only the current selection', async () => {
  let finish!: (view: typeof Page) => void;
  const load = vi.fn(
    () =>
      new Promise<typeof Page>((resolve) => {
        finish = resolve;
      }),
  );
  const View = lazyView(load);
  const first = render(<View name="first" />);
  expect(screen.getByRole('status')).toBeVisible();
  first.unmount();
  const next = render(<View name="second" />);
  next.rerender(<View name="third" />);
  finish(Page);
  expect(await screen.findByText('third')).toBeVisible();
  next.unmount();
  render(<View name="fourth" />);
  expect(screen.getByText('fourth')).toBeVisible();
  expect(load).toHaveBeenCalledTimes(1);
});

it('keeps the failure in the affected view when an import fails', async () => {
  const View = lazyView(() => Promise.reject(new Error('missing chunk')));
  render(<View />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Reload Anima');
});
