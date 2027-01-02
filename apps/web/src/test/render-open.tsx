import type { ReactElement } from 'react';
import {
  fireEvent,
  render as baseRender,
  type RenderOptions,
  type RenderResult,
} from '@testing-library/react';

const seen = new WeakSet<HTMLDetailsElement>();

export function openRows(root: ParentNode = document) {
  for (let more = true; more;) {
    more = false;
    root
      .querySelectorAll<HTMLDetailsElement>('.sk-more details')
      .forEach((row) => {
        if (seen.has(row)) return;
        seen.add(row);
        more = true;
        if (row.open) return;
        row.open = true;
        // Why: jsdom does not tell React that a row opened.
        fireEvent(row, new Event('toggle'));
      });
  }
}

let watching: MutationObserver | null = null;
function watchRows() {
  if (watching) return;
  watching = new MutationObserver(() => openRows());
  watching.observe(document.body, { childList: true, subtree: true });
}

export function renderClosed(ui: ReactElement): RenderResult {
  watching?.disconnect();
  watching = null;
  return baseRender(ui);
}

export function render(
  ui: ReactElement,
  options?: RenderOptions,
): RenderResult {
  watchRows();
  const view = baseRender(ui, options);
  openRows();
  const rerender = view.rerender;
  view.rerender = (next) => {
    rerender(next);
    openRows();
  };
  return view;
}

export function row(title: string | RegExp): HTMLDetailsElement {
  const rows = [
    ...document.querySelectorAll<HTMLDetailsElement>('.sk-more > details'),
  ];
  const found = rows.find((item) => {
    const text = item.querySelector(
      ':scope > summary .sk-row-title',
    )?.textContent;
    return typeof title === 'string' ? text === title : title.test(text ?? '');
  });
  if (!found)
    throw new Error(
      `No row "${title}" among: ${rows.map((item) => item.querySelector('summary')?.textContent).join(' | ')}`,
    );
  return found;
}

export function toggleRow(title: string | RegExp) {
  const item = row(title);
  seen.add(item);
  // Why: jsdom keeps every row of a named group open, unlike browsers.
  if (!item.open && item.hasAttribute('name'))
    document
      .querySelectorAll<HTMLDetailsElement>('.sk-more > details[open]')
      .forEach((other) => {
        if (other.getAttribute('name') !== item.getAttribute('name')) return;
        seen.add(other);
        other.open = false;
      });
  item.open = !item.open;
  fireEvent(item, new Event('toggle'));
}
