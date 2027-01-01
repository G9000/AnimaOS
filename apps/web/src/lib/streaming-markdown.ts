import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';

export const markdownPlugins = [remarkGfm, remarkMath];
const parser = unified().use(remarkParse).use(markdownPlugins).freeze();

const prose = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath, { singleDollarTextMath: false })
  .freeze();

// Why: code samples and link targets must stay as written.
export function normalizeMath(text: string): string {
  if (!/\\[([]|\$(?:[ \t]*\d|[A-Z_])/.test(text)) return text;
  const ranges: { start: number; end: number }[] = [];
  visit(prose.parse(text), 'text', ({ position }, _, parent) => {
    const parentStart = parent?.position?.start.offset;
    if (
      parent?.type === 'link' &&
      parentStart != null &&
      text[parentStart] !== '['
    )
      return;
    const start = position?.start.offset;
    const end = position?.end.offset;
    if (start == null || end == null) return;
    // Why: Markdown emphasis can split a formula such as a*b*c.
    const last = ranges.at(-1);
    if (last && /^[*_~]*$/.test(text.slice(last.end, start))) last.end = end;
    else ranges.push({ start, end });
  });

  let result = '';
  let cursor = 0;
  let pairedUntil = -1;
  for (const { start, end } of ranges) {
    const raw = text.slice(start, end);
    const normalized = raw
      .replace(/(?<![\\$])\$(?!\$)/g, (marker, offset: number) => {
        const at = start + offset;
        if (at <= pairedUntil) return marker;
        const after = text.slice(at + 1);
        const pair = /^[^$\r\n]+(?<!\s)\$(?![\w$])/.exec(after);
        if (pair) {
          pairedUntil = at + pair[0].length;
          return marker;
        }
        return /^(?:[ \t]*\d|[A-Z_])/.test(after) ? '\\$' : marker;
      })
      .replace(/(?<!\\)\\\((.+?)\\\)/g, (_, body) => '$' + body + '$')
      .replace(
        /(?<!\\)\\\[([\s\S]+?)\\\]/g,
        (_, body: string) => '$$' + body.trim().replace(/\r?\n/g, ' ') + '$$',
      );
    if (normalized === raw) continue;
    result += text.slice(cursor, start) + normalized;
    cursor = end;
  }
  return result + text.slice(cursor);
}

interface MarkdownStream {
  source: string;
  blocks: { start: number; text: string }[];
}

export function splitStream(
  source: string,
  previous?: MarkdownStream,
): MarkdownStream {
  // Why: a definition can change links anywhere in the document.
  if (source.includes(']:') || source.includes('[^')) {
    return { source, blocks: [{ start: 0, text: source }] };
  }

  const append =
    previous && source.startsWith(previous.source) ? previous : null;
  const blocks = append ? append.blocks.slice(0, -1) : [];
  let start = append?.blocks.at(-1)?.start ?? 0;
  const tail = source.slice(start);
  if (
    source.includes('\n', append?.source.length) &&
    /\n[ \t]*\r?\n/.test(tail)
  ) {
    const base = start;
    const { children } = parser.parse(tail);
    for (let i = 1; i < children.length; i++) {
      const offset = children[i].position?.start.offset;
      const end = children[i - 1].position?.end.offset;
      if (offset == null || end == null) continue;
      // Why: a partial line such as "2" can still join the list above.
      if (!tail.includes('\n', offset)) break;
      if (!/\n[ \t]*\r?\n/.test(tail.slice(end, offset))) continue;
      const next = base + tail.lastIndexOf('\n', offset - 1) + 1;
      blocks.push({ start, text: source.slice(start, next) });
      start = next;
    }
  }
  blocks.push({ start, text: source.slice(start) });
  return { source, blocks };
}

export function isOpenFence(raw: string): boolean {
  const opener = /^(`{3,}|~{3,}|\${2,})/.exec(raw)?.[0];
  if (!opener) return false;
  const closer = /\n[ \t>]*(`+|~+|\$+)[ \t]*\r?$/.exec(raw)?.[1];
  return !closer?.startsWith(opener);
}
