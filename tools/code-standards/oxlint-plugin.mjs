import {
  countPrefix,
  countingRoot,
  isNeededComment,
  readBaseline,
  repoPath,
} from './limits.mjs';

const baseline = readBaseline();
const effects = new Set(['useEffect', 'useLayoutEffect', 'useInsertionEffect']);
const directive =
  /^[\s*]*(?:(?:oxlint|eslint)-(?:disable|enable)|@ts-|@vite-ignore|@vitest-environment|@jsx|[@#]__PURE__|@license|prettier-ignore|\/\s*<reference)/;

function enforce(context, kind, found, advice) {
  const count = found.reduce((sum, item) => sum + item.count, 0);
  const limit = baseline[kind][repoPath(context.filename)] ?? 0;
  const lines = found.map(({ loc }) => loc.start.line).join(', ');
  if (countingRoot) {
    if (count) {
      context.report({
        loc: found[0].loc,
        message: `${countPrefix}${count}:${lines}`,
      });
    }
    return;
  }
  if (count <= limit) return;
  if (limit === 0) {
    for (const { loc } of found) context.report({ loc, message: advice });
    return;
  }
  context.report({
    loc: found.at(-1).loc,
    message: `${advice} This file has ${count} and may keep ${limit}. Found on lines ${lines}.`,
  });
}

const noUseEffect = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const found = [];
    const add = (node) => found.push({ loc: node.loc, count: 1 });
    return {
      CallExpression(node) {
        const { callee } = node;
        const name =
          callee.type === 'MemberExpression'
            ? callee.property.name
            : callee.name;
        if (effects.has(name)) add(node);
      },
      ImportSpecifier(node) {
        const { name } = node.imported;
        if (effects.has(name) && node.local.name !== name) add(node);
      },
      'Program:exit'() {
        enforce(
          context,
          'effects',
          found,
          'Do not add React effects. Derive during render, act in the event handler, or use useSyncExternalStore, a ref callback or a key.',
        );
      },
    };
  },
};

function commentBlocks(sourceCode) {
  const blocks = [];
  for (const comment of sourceCode.getAllComments()) {
    if (comment.type === 'Shebang' || directive.test(comment.value)) continue;
    const previous = blocks.at(-1);
    const joins =
      previous?.single &&
      comment.type === 'Line' &&
      comment.loc.start.line === previous.loc.end.line + 1 &&
      !sourceCode.text.slice(previous.end, comment.range[0]).trim();
    if (joins) {
      previous.text += `\n${comment.value}`;
      previous.end = comment.range[1];
      previous.loc = { start: previous.loc.start, end: comment.loc.end };
    } else {
      blocks.push({
        single: comment.type === 'Line',
        doc: comment.type === 'Block' && comment.value.startsWith('*'),
        text: comment.value,
        end: comment.range[1],
        loc: comment.loc,
      });
    }
  }
  return blocks;
}

const noComments = {
  meta: { type: 'suggestion', schema: [] },
  create(context) {
    return {
      'Program:exit'() {
        const publicApi = repoPath(context.filename).startsWith('packages/');
        const found = commentBlocks(context.sourceCode)
          .filter(
            ({ doc, text }) => !(doc && publicApi) && !isNeededComment(text),
          )
          .map(({ loc }) => ({
            loc,
            count: loc.end.line - loc.start.line + 1,
          }));
        enforce(
          context,
          'comments',
          found,
          'Remove this comment or make the code say it. If the reason cannot live in code, write "Why: ..." in at most two lines and 160 characters.',
        );
      },
    };
  },
};

export default {
  meta: { name: 'anima' },
  rules: { 'no-use-effect': noUseEffect, 'no-comments': noComments },
};
