import { isNeededComment } from './limits.mjs';

const token =
  /\/\/[^\n]*|\/\*|\b(?:br|cr|r)(#*)"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[^\n]{1,10}?|[^\\'\n])'/gu;
const rustdoc = /^(?:\/\/\/(?!\/)|\/\/!|\/\*\*(?![*/])|\/\*!)/;

function blockEnd(source, start) {
  const edge = /\/\*|\*\//g;
  edge.lastIndex = start;
  let depth = 0;
  for (let match = edge.exec(source); match; match = edge.exec(source)) {
    depth += match[0] === '/*' ? 1 : -1;
    if (depth === 0) return edge.lastIndex;
  }
  return source.length;
}

export function rustComments(source) {
  const blocks = [];
  const scan = new RegExp(token);
  let line = 1;
  let counted = 0;
  for (let match = scan.exec(source); match; match = scan.exec(source)) {
    const single = match[0].startsWith('//');
    if (!single && match[0] !== '/*') continue;
    const end = single ? scan.lastIndex : blockEnd(source, match.index);
    scan.lastIndex = end;
    const text = source.slice(match.index, end);
    if (rustdoc.test(text)) continue;
    line += source.slice(counted, match.index).split('\n').length - 1;
    counted = match.index;
    const body = single ? text.slice(2) : text.slice(2, -2);
    const previous = blocks.at(-1);
    const joins =
      single &&
      previous?.single &&
      previous.line + previous.count === line &&
      !source.slice(previous.end, match.index).trim();
    if (joins) {
      previous.text += `\n${body}`;
      previous.count += 1;
      previous.end = end;
    } else {
      blocks.push({
        single,
        line,
        count: text.split('\n').length,
        text: body,
        end,
      });
    }
  }
  return blocks
    .filter(({ text }) => !isNeededComment(text))
    .map(({ line: start, count }) => ({ line: start, count }));
}
