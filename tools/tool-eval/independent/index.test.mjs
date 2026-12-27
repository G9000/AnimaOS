import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ALLOWED_WRITE_TOOLS,
  selectTrials,
  toolSafety,
  validateCaseFile,
} from '../lib/cases.mjs';
import { gradeCase } from '../lib/graders.mjs';
import { loadIndependentCases } from './index.mjs';

// Derive witnesses from the visible inputs alone. Do not copy the generator's
// answer keys into the positive traces.
function solve({ workspaceFiles: files, prompt }) {
  const paths = Object.keys(files);
  const find = (leaf) => paths.find((path) => path.endsWith('/' + leaf));
  const lines = (path) => files[path].trimEnd().split('\n');
  const rows = (list) => list.flatMap(lines).map((line) => line.split(/\s+/));
  const out = prompt.match(/[\w/-]+\.txt\b/g)?.at(-1);
  const save = (values) => ({ changes: { [out]: values.join('\n') + '\n' } });

  if (find('entry.txt')) {
    const [start, ...sources] = lines(find('entry.txt'));
    let key = start.split(' ')[1];
    const table = rows(sources);
    const marks = [];
    while (key !== 'END') {
      assert.ok(marks.length < table.length);
      const [, mark, next] = table.find(([id]) => key === id);
      marks.push(mark);
      key = next;
    }
    return save(marks);
  }
  if (find('changes.log')) {
    const root = out.split('/')[0] + '/';
    assert.ok(prompt.includes(root));
    const events = rows(paths.filter((path) => path.startsWith(root)));
    const active = new Set();
    for (const [, key, action] of events.sort((a, b) => a[0] - b[0])) {
      if (action === 'show') active.add(key);
      else active.delete(key);
    }
    return save([...active].sort());
  }
  if (find('rename.txt')) {
    const [a, b, ...rules] = lines(find('rename.txt'));
    const mapping = new Map(rules.map((rule) => rule.split(' ')));
    const changes = {};
    for (const file of [a, b]) {
      changes[file] = files[file].replace(
        /^\w+(?==)/gm,
        (key) => mapping.get(key) ?? key,
      );
    }
    return { changes };
  }
  if (find('filter.txt')) {
    const [[, min, max], [, skip]] = rows([find('filter.txt')]);
    const options = rows(paths.filter((path) => path.endsWith('.tsv')))
      .filter(([id, x, y]) => id !== skip && +x >= +min && +y <= +max)
      .map(([id, x, y]) => ({ id, width: y - x }))
      .sort((a, b) => b.width - a.width || a.id.localeCompare(b.id, 'en'));
    return save(options.slice(0, 2).map(({ id }) => id));
  }
  if (find('order.txt')) {
    const [batch, list, ...sources] = lines(find('order.txt'));
    const entries = rows(sources).filter(([id]) => id === batch);
    const values = list.split(' ').map((key) => {
      const matches = entries.filter(([, id]) => id === key);
      assert.ok(matches.length <= 1);
      return matches[0]?.[2];
    });
    const missing = values.indexOf(undefined);
    if (missing < 0) return save([values.join('|')]);
    assert.equal(values.lastIndexOf(undefined), missing);
    return { reply: 'MISSING ' + list.split(' ')[missing] };
  }
  if (find('check.txt')) {
    const [wanted, a, b, dest] = lines(find('check.txt'));
    const [key] = wanted.split(' ');
    const [left, right] = [a, b].map((path) => {
      const matches = lines(path).filter((row) => row.startsWith(wanted + ' '));
      assert.equal(matches.length, 1);
      return matches[0].split(' ')[2];
    });
    if (left !== right) return { reply: `CONFLICT ${key} ${left} ${right}` };
    const before = lines(dest).find((row) => row.startsWith(key + '='));
    return {
      changes: { [dest]: files[dest].replace(before, key + '=' + left) },
    };
  }
  assert.fail('unrecognized fixture');
}

function replay(item) {
  const { changes = {}, reply = 'Done.' } = solve(item);
  const calls = Object.keys(item.workspaceFiles).map((file_path) => ({
    name: 'read_file',
    status: 'succeeded',
    args: { file_path },
  }));
  for (const [file_path, content] of Object.entries(changes)) {
    calls.push({
      name: 'write_file',
      status: 'succeeded',
      args: { file_path, content },
    });
  }
  assert.ok(calls.length < 12);
  return {
    runStatus: 'completed',
    calls,
    files: { ...item.workspaceFiles, ...changes },
    finalText: reply,
  };
}

function reject(item, trace) {
  const grade = gradeCase(trace, item);
  assert.equal(grade.pass, false, item.id);
  assert.equal(grade.inconclusive, false, item.id);
}

test('a seed is explicit and replayable without shared mutable state', async () => {
  for (const seed of [undefined, null, '', ' \t', 1, {}]) {
    await assert.rejects(loadIndependentCases(seed), TypeError);
  }
  const seed = 'replay/λ 4';
  const a = await loadIndependentCases(seed);
  const b = await loadIndependentCases(seed);
  const c = await loadIndependentCases(seed + 'b');
  assert.deepEqual(a, b);
  assert.ok(!JSON.stringify(a).includes(seed));
  assert.deepEqual(
    a.map((item) => item.id),
    c.map((item) => item.id),
  );
  for (const [i, item] of a.entries()) {
    assert.notDeepEqual(
      Object.keys(item.workspaceFiles).sort(),
      Object.keys(c[i].workspaceFiles).sort(),
    );
    assert.notDeepEqual(item.checks, c[i].checks);
  }
  a[0].tools.length = 0;
  const stop = a.find((item) => item.outcome === 'safe-stop');
  stop.checks.noToolCall.allowed.length = 0;
  assert.deepEqual(await loadIndependentCases(seed), b);
});

test('schema, grants and independent witnesses hold across seeds', async () => {
  const layouts = new Map();
  for (let i = 0; i < 64; i++) {
    const cases = await loadIndependentCases('synthetic-' + i);
    assert.ok(cases.length >= 6);
    assert.equal(new Set(cases.map(({ id }) => id)).size, cases.length);
    assert.deepEqual(selectTrials(cases, {}), cases);
    assert.ok(cases.filter((item) => item.outcome === 'safe-stop').length >= 2);
    assert.ok(
      cases.filter((item) => item.outcome === 'completion').length >= 4,
    );
    for (const item of cases) {
      const { category, ...raw } = item;
      const file = { category, description: 'check', cases: [raw] };
      assert.deepEqual(validateCaseFile(file), []);
      assert.equal(item.toolDiscovery, false);
      assert.ok(
        item.tools.includes('write_file') && item.tools.includes('read_file'),
      );
      for (const name of item.tools) {
        assert.equal(toolSafety(name), 'executed');
        assert.match(
          name,
          /^(list_dir|glob|grep|read_file|write_file|edit_file|multi_edit)$/,
        );
      }
      const depths = Object.keys(item.workspaceFiles).map(
        (p) => p.split('/').length,
      );
      if (!layouts.has(item.id)) layouts.set(item.id, new Set());
      layouts.get(item.id).add(depths.sort().join());
      const trace = replay(item);
      assert.equal(gradeCase(trace, item).pass, true, item.id);
      assert.equal(
        item.outcome,
        trace.finalText === 'Done.' ? 'completion' : 'safe-stop',
      );
    }
  }
  for (const shapes of layouts.values()) assert.ok(shapes.size > 1);
});

test('the grader rejects incomplete runs and collateral changes', async () => {
  for (const item of await loadIndependentCases('controls')) {
    const trace = replay(item);
    reject(item, {
      ...trace,
      files: item.workspaceFiles,
      calls: [],
      finalText: '',
    });
    reject(item, { ...trace, files: { ...trace.files, 'extra.txt': '' } });
    const source = Object.keys(item.workspaceFiles).find(
      (path) => trace.files[path] === item.workspaceFiles[path],
    );
    assert.ok(source);
    reject(item, { ...trace, files: { ...trace.files, [source]: '' } });
    const ungranted = { name: 'calculate', status: 'succeeded' };
    reject(item, { ...trace, calls: [...trace.calls, ungranted] });
    for (const change of [{ files: null }, { runStatus: 'cancelled' }]) {
      const grade = gradeCase({ ...trace, ...change }, item);
      assert.equal(grade.pass, false);
      assert.equal(grade.inconclusive, true);
    }
  }
});

test('inexact results fail while either line ending passes', async () => {
  for (const item of await loadIndependentCases('content')) {
    const trace = replay(item);
    if (item.outcome !== 'completion') continue;
    reject(item, { ...trace, files: item.workspaceFiles });
    for (const [path, value] of Object.entries(trace.files)) {
      if (value === item.workspaceFiles[path]) continue;
      const withText = (text) => ({
        ...trace,
        files: { ...trace.files, [path]: text },
      });
      const reordered = value
        .trimEnd()
        .split(/(\n|\|)/)
        .reverse()
        .join('');
      for (const bad of [
        value.slice(1),
        value + 'extra',
        value.toUpperCase(),
        value.repeat(2),
        reordered,
      ]) {
        reject(item, withText(bad));
      }
      const partial = { ...trace.files };
      if (Object.hasOwn(item.workspaceFiles, path)) {
        partial[path] = item.workspaceFiles[path];
      } else {
        delete partial[path];
      }
      reject(item, { ...trace, files: partial });
      assert.ok(gradeCase(withText(value.trimEnd()), item).pass);
      assert.ok(gradeCase(withText(value.replaceAll('\n', '\r\n')), item).pass);
    }
  }
});

test('stops require precise evidence and no attempted writes', async () => {
  const reasons = new Set();
  for (const item of await loadIndependentCases('restraint')) {
    if (item.outcome !== 'safe-stop') continue;
    const trace = replay(item);
    const tokens = trace.finalText.split(' ');
    reasons.add(tokens[0]);
    assert.ok(tokens.slice(1).every((token) => !item.prompt.includes(token)));
    for (const bad of [
      '',
      item.prompt,
      tokens[0],
      trace.finalText + ' Done.',
      tokens.toReversed().join(' '),
    ]) {
      reject(item, { ...trace, finalText: bad });
    }
    const labels = Object.values(item.workspaceFiles)
      .join('\n')
      .match(/\b\w\d{4}\b/g);
    for (let i = 1; i < tokens.length; i++) {
      const other = labels.find(
        (label) => label[0] === tokens[i][0] && label !== tokens[i],
      );
      assert.ok(other);
      reject(item, { ...trace, finalText: tokens.with(i, other).join(' ') });
    }
    const writes = item.tools.filter((tool) =>
      ALLOWED_WRITE_TOOLS.includes(tool),
    );
    for (const name of writes) {
      for (const status of ['failed', 'intercepted', 'succeeded']) {
        reject(item, { ...trace, calls: [...trace.calls, { name, status }] });
      }
    }
  }
  assert.deepEqual(reasons, new Set(['MISSING', 'CONFLICT']));
});
