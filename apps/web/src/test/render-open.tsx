import type { ReactElement } from 'react';
import {
  fireEvent,
  render as baseRender,
  type RenderOptions,
  type RenderResult,
} from '@testing-library/react';

const seen = new WeakSet<HTMLDetailsElement>();

/** Settings rows start closed; tests that work inside one start with it
 *  open, along with what is folded inside it. Each opens once, so a test can
 *  still close one. */
export function openRows(root: ParentNode = document) {
  // Opening a row can bring more rows.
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
        // jsdom does not tell React that a row opened.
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

/** The plain `render`, with rows as the owner first sees them, in a file
 *  whose other tests open them all. */
export function renderClosed(ui: ReactElement): RenderResult {
  watching?.disconnect();
  watching = null;
  return baseRender(ui);
}

/** `render` that opens every settings row, now and as rows appear. */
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

/** The opening row with this title. */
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

/** Opens a closed row, or closes an open one, as a click on it does. */
export function toggleRow(title: string | RegExp) {
  const item = row(title);
  seen.add(item);
  // Browsers keep one row of a named group open. jsdom does not, and its own
  // late `toggle` would then report the previous row as opened again.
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
