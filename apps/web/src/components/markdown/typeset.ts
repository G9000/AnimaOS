import { render } from 'katex';
import 'katex/dist/katex.min.css';

export function typeset(
  target: HTMLElement,
  source: string,
  displayMode: boolean,
) {
  const output = document.createElement('span');
  let blocked = false;
  render(source, output, {
    displayMode,
    trust: () => {
      blocked = true;
      return false;
    },
    strict: 'error',
    throwOnError: true,
    maxExpand: 500,
    maxSize: 12,
  });
  // KaTeX otherwise replaces a rejected command with just its name.
  if (blocked) return;
  target.replaceChildren(...Array.from(output.childNodes));
}
