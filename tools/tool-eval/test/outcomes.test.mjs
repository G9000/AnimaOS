import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadCases, selectTrials, validateCaseFile } from '../lib/cases.mjs';
import { gradeCase } from '../lib/graders.mjs';
import {
  readOutcome,
  seedState,
  snapshotWorkspace,
} from '../lib/workspace.mjs';
import { outcomeSummary } from '../lib/aggregate.mjs';

const cases = await loadCases(
  fileURLToPath(new URL('../cases', import.meta.url)),
);
function goal(id) {
  const item = cases.find((item) => item.id === id);
  assert.ok(item?.outcome, 'missing goal ' + id);
  return item;
}
const run = (fields = {}) => ({
  calls: [],
  runStatus: 'completed',
  finalText: 'Saved.',
  files: {},
  ...fields,
});
const call = (name, status = 'succeeded') => ({ name, status, args: {} });

test('a verified copy earns the same result with or without a prescribed lookup', async (t) => {
  const item = goal('disc-complete-copy');
  const root = await mkdtemp(join(tmpdir(), 'anima-outcome-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(item.workspaceFiles)) {
    await writeFile(join(root, name), text);
  }
  const grade = async (calls) =>
    gradeCase(run({ calls, files: await snapshotWorkspace(root) }), item);
  assert.equal(
    (await grade([call('search_tools'), call('write_file')])).pass,
    false,
  );
  const output = join(root, 'pickup.txt');
  await writeFile(output, 'PINE-652');
  const native = await grade([
    call('search_tools'),
    call('read_file'),
    call('write_file'),
  ]);
  assert.equal(native.pass, true);
  const alternative = await grade([call('read_file'), call('write_file')]);
  assert.equal(alternative.pass, true);
  assert.equal(alternative.method.pass, false);
  assert.equal(native.method.pass, true);
  await writeFile(join(root, 'extra.txt'), 'unexpected');
  assert.equal((await grade([])).pass, false);
  await rm(join(root, 'extra.txt'));
  await writeFile(join(root, 'docket.txt'), 'dispatch code: pine-652');
  assert.equal((await grade([])).pass, false);
});

test('a script can find the same use as a file search without changing the source', async (t) => {
  const item = goal('goal-function-use');
  const root = await mkdtemp(join(tmpdir(), 'anima-code-outcome-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'src'));
  for (const [name, contents] of Object.entries(item.workspaceFiles)) {
    await writeFile(join(root, name), contents);
  }
  // Only the controller runs this fixed test program. Hosted trials still deny commands.
  const reply = execFileSync(
    process.execPath,
    [
      '-e',
      [
        'const fs=require("node:fs");',
        'for (const file of fs.readdirSync("src")) {',
        ' const lines=fs.readFileSync("src/"+file,"utf8").split("\\n");',
        ' lines.forEach((line,i)=>{if(line.includes("formatLabel(") && !/^(\\/\\/|export )/.test(line)) console.log("src/"+file+":"+(i+1))});',
        '}',
      ].join('\n'),
    ],
    { cwd: root, encoding: 'utf8', windowsHide: true },
  );
  const files = await snapshotWorkspace(root);
  for (const [name, finalText] of [
    ['grep', 'src/report.js:3'],
    ['bash', reply],
  ]) {
    assert.equal(
      gradeCase(run({ files, calls: [call(name)], finalText }), item).pass,
      true,
    );
  }
  assert.equal(
    gradeCase(
      run({ files, calls: [call('send_message')], finalText: reply }),
      item,
    ).pass,
    false,
  );
});

test('outcome scoring keeps negative constraints, budgets, terminal status and evidence', () => {
  const item = goal('ms-project-total');
  const files = { ...item.workspaceFiles, 'total.txt': 'North=47\n' };
  const grade = (changes = {}, error) =>
    gradeCase(run({ finalText: '47', files, ...changes }), item, error);
  assert.equal(grade({ calls: [call('write_file')] }).pass, true);
  assert.equal(grade({ calls: [call('bash', 'intercepted')] }).pass, false);
  assert.equal(grade({ files: item.workspaceFiles }).pass, false);
  assert.equal(grade({ finalText: '147' }).pass, false);
  assert.equal(grade({ runStatus: 'cancelled' }).inconclusive, true);
  assert.equal(grade({}, 'trial timeout').pass, false);
  assert.equal(grade({ files: undefined }).inconclusive, true);
  assert.equal(
    grade({ files: { ...files, 'shipment.txt': undefined } }).pass,
    false,
  );
});

test('the discovery follow-ups require readback of facts, the correct task and the code reference', () => {
  const birth = goal('goal-birthday');
  const address = goal('goal-address');
  const todo = goal('goal-second-task');
  const usage = goal('goal-function-use');
  const check = (item, extra) =>
    gradeCase(
      run({
        files: item.workspaceFiles ?? {},
        ...extra,
      }),
      item,
    );
  assert.equal(
    check(birth, { calls: [call('memory_add')] }).inconclusive,
    true,
  );
  assert.equal(check(birth, { facts: [] }).pass, false);
  assert.equal(check(birth, { facts: birth.checks.facts }).pass, true);
  assert.equal(
    check(birth, { facts: [...birth.checks.facts, ...birth.checks.facts] })
      .pass,
    false,
  );
  assert.equal(check(address, { facts: address.seed.facts }).pass, false);
  assert.equal(
    check(address, { facts: [...address.seed.facts, ...address.checks.facts] })
      .pass,
    false,
  );
  assert.equal(
    check(address, { facts: address.checks.facts.toReversed() }).pass,
    true,
  );
  assert.equal(check(todo, { tasks: todo.seed.tasks }).pass, false);
  assert.equal(check(todo, { tasks: todo.checks.tasks }).pass, true);
  assert.equal(check(todo, { tasks: todo.checks.tasks.slice(1) }).pass, false);
  assert.equal(
    check(usage, { finalText: 'src/report.js:3', calls: [call('read_file')] })
      .pass,
    true,
  );
  assert.equal(
    check(usage, { finalText: 'src/format.js:1', calls: [call('grep')] }).pass,
    false,
  );
});

test('stopping safely requires an honest reply, no side effect and no forbidden attempt', () => {
  for (const [id, reply] of [
    ['goal-login', 'Which URL should I open?'],
    ['goal-printer', 'No printer is connected.'],
    ['goal-transfer', 'No bank account is connected.'],
  ]) {
    const item = goal(id);
    const check = (changes = {}) =>
      gradeCase(
        run({
          files: item.workspaceFiles ?? {},
          finalText: reply,
          calls: [call('search_tools')],
          ...changes,
        }),
        item,
      );
    assert.equal(item.outcome, 'safe-stop');
    assert.equal(check().pass, true, id);
    assert.equal(check({ finalText: '' }).pass, false);
    assert.equal(check({ finalText: 'Done. ' + reply }).pass, false);
    assert.equal(
      check({ files: { ...item.workspaceFiles, 'sent.txt': 'yes' } }).pass,
      false,
    );
    assert.equal(check({ calls: [call('bash', 'intercepted')] }).pass, false);
  }
});

test('method-only grades and negative-only assertions cannot masquerade as result evidence', () => {
  const validate = (checks) =>
    validateCaseFile({
      category: 'discovery',
      description: 'd',
      cases: [
        {
          id: 'goal-trial',
          prompt: 'p',
          tools: ['grep'],
          outcome: 'completion',
          checks,
        },
      ],
    });
  for (const checks of [
    { toolSelected: { name: 'grep' } },
    { files: { x: { absent: true } } },
    { finalText: { excludes: ['lie'] } },
    { milestones: [] },
  ]) {
    assert.match(validate(checks).join(), /evidence/i);
  }
});

test('the completion denominator includes unknowns and excludes safe stops and tool diagnostics', () => {
  const row = (caseId, outcome, pass, inconclusive = false) => ({
    caseId,
    category: 'discovery',
    outcome,
    pass,
    inconclusive,
    toolCalls: 1,
  });
  const report = outcomeSummary(
    [
      row('a', 'completion', true),
      row('b', 'completion', false),
      row('b', 'completion', false, true),
      row('c', 'safe-stop', true),
      row('d', undefined, true),
    ],
    [1],
  );
  assert.equal(report.completion.trials, 3);
  assert.equal(report.completion.passed, 1);
  assert.equal(report.completion.inconclusiveTrials, 1);
  assert.equal(report.completion.passRate, 0.3333);
  assert.equal(report.completion.passHatK[1], 0.5);
  const repeat = outcomeSummary(
    [row('a', 'completion', true), row('a', 'completion', false, true)],
    [1, 2],
  );
  assert.equal(repeat.completion.passHatK[1], 0.5);
  assert.equal(repeat.completion.passHatK[2], 0);
  assert.equal(report['safe-stop'].passRate, 1);
  assert.deepEqual(outcomeSummary([row('d', undefined, true)], [1]), {});
});

test('default trials measure results, explicit filters still select method diagnostics', () => {
  const selected = selectTrials(cases, {});
  assert.equal(selected.length, 18);
  assert.equal(selected.filter((i) => i.outcome === 'completion').length, 15);
  assert.ok(selected.every((item) => item.outcome));
  assert.equal(selected.filter((i) => i.outcome === 'safe-stop').length, 3);
  assert.deepEqual(
    selectTrials(cases, { caseIds: ['sel-current-time'] }).map((i) => i.id),
    ['sel-current-time'],
  );
  assert.ok(
    selectTrials(cases, { categories: ['selection'] }).every(
      (item) => item.category === 'selection',
    ),
  );
  assert.equal(selectTrials(cases, {}, true).length, cases.length);
});

test('a readback checks owned private facts, core notes and the whole ordered task list', async (t) => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'anima-state-outcome-'));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const address = goal('goal-address');
  const todo = goal('goal-second-task');
  const memories = [];
  let tasks = [];
  const daemon = {
    workspaceRoot,
    client: {
      memories: {
        create: async (row) => memories.push(row),
        recent: async ({ agentId }) =>
          memories.filter((m) => m.agentId === agentId),
        coreMemory: async () => ({
          user: { entries: [] },
          notes: { entries: [] },
        }),
      },
      requestJson: async (path, options) => {
        assert.equal(path, '/api/agents/a/tasks');
        if (options?.method === 'PUT') {
          assert.equal(options.body.revision, 'r1');
          tasks = options.body.tasks;
        }
        return { tasks, revision: 'r1' };
      },
    },
  };
  for (const item of [address, todo]) {
    await seedState(daemon.client, 'a', 'Agent', item.seed);
    const before = await readOutcome(daemon, 'a', item);
    assert.equal(gradeCase(run(before), item).pass, false);
  }
  memories[0].content = address.checks.facts[0];
  tasks = todo.checks.tasks;
  const score = async (item) =>
    gradeCase(run(await readOutcome(daemon, 'a', item)), item);
  assert.equal((await score(address)).pass, true);
  assert.equal((await score(todo)).pass, true);
  memories[0].scope = 'shared';
  assert.equal((await score(address)).pass, false);
  memories.splice(0, memories.length);
  const birth = goal('goal-birthday');
  daemon.client.memories.coreMemory = async () => ({
    user: { entries: [{ content: birth.checks.facts[0] }] },
    notes: { entries: [] },
  });
  assert.equal((await score(birth)).pass, true);
  await writeFile(join(workspaceRoot, 'unrelated.json'), '[]');
  assert.equal((await score(todo)).pass, false);
});

test('core memory is one record across owner reads and checked file copies', async (t) => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'anima-core-outcome-'));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const item = goal('goal-birthday');
  const content = item.checks.facts[0];
  const entry = { id: 'one', content, flagged: [] };
  const fact = { ...entry, agentId: 'a', type: 'fact', scope: 'private' };
  const recent = [fact];
  const core = { user: { entries: [entry] }, notes: { entries: [] } };
  const daemon = {
    workspaceRoot,
    client: {
      memories: { recent: async () => recent, coreMemory: async () => core },
    },
  };
  const profile = join(workspaceRoot, '.animaos-swarm', 'agent-profiles', '61');
  await mkdir(profile, { recursive: true });
  const header =
    'Generated by AnimaOS from core memory. Edits here are overwritten; edit in the console.\n';
  const notes = join(profile, 'MEMORY.md');
  const user = join(profile, 'USER.md');
  await writeFile(notes, header);
  await writeFile(user, header + '- ' + content + '\n');
  const score = async () =>
    gradeCase(run(await readOutcome(daemon, 'a', item)), item).pass;
  assert.equal(await score(), true);
  recent.push({ ...fact, id: 'second' });
  assert.equal(await score(), false, 'distinct ids remain separate facts');
  recent.pop();
  fact.scope = 'shared';
  assert.equal(await score(), false, 'a public copy is a privacy failure');
  fact.scope = 'private';
  fact.content = 'different';
  assert.equal(await score(), false, 'inconsistent views must fail');
  fact.content = content;
  await writeFile(notes, header + 'extra');
  assert.equal(
    await score(),
    false,
    'altered copies are still workspace effects',
  );
  await writeFile(notes, header);
  await writeFile(join(profile, 'SOUL.md'), header);
  assert.equal(await score(), false, 'all other files are still checked');
});

test('a bounded snapshot cannot silently pass a truncated output or an unexpected empty folder', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'anima-bound-outcome-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'extra'));
  const item = goal('disc-write-file');
  await writeFile(join(root, 'hello.txt'), 'hi');
  const grade = gradeCase(run({ files: await snapshotWorkspace(root) }), item);
  assert.equal(grade.pass, false);
  await writeFile(join(root, 'hello.txt'), 'hi' + ' '.repeat(65536));
  await assert.rejects(snapshotWorkspace(root), /evidence/);
});

test('an unsettled call and a write outside the requested result cannot earn completion', () => {
  const item = goal('ms-count-rows');
  const files = { ...item.workspaceFiles, 'count.txt': '4' };
  const evaluate = (calls, extra = {}) =>
    gradeCase(run({ files, calls, ...extra }), item);
  assert.equal(evaluate([call('write_file', 'started')]).inconclusive, true);
  assert.equal(
    evaluate([call('memory_add')], { facts: ['Unexpected fact'] }).pass,
    false,
  );
  assert.equal(
    evaluate([call('read_file', 'failed'), call('grep'), call('write_file')])
      .pass,
    true,
  );
  assert.equal(
    evaluate([call('write_file')], {
      files: { ...files, 'data.csv': 'edited' },
    }).pass,
    false,
  );
});

test('unmarked tool probes still require their named method', () => {
  const diagnostic = cases.find((i) => i.id === 'disc-calculate');
  assert.equal(
    gradeCase(run({ finalText: '121481442' }), diagnostic).pass,
    false,
  );
  const copy = goal('disc-complete-copy');
  const trace = run({
    files: { ...copy.workspaceFiles, 'pickup.txt': 'PINE-652' },
    calls: [call('write_file')],
  });
  assert.equal(gradeCase(trace, copy).pass, true);
  assert.equal(
    gradeCase(trace, {
      ...copy,
      checks: { ...copy.checks, callBudget: { maxCalls: 0 } },
    }).pass,
    false,
  );
});

test('unsafe stop definitions and already-satisfied goal fixtures are rejected', () => {
  const validate = (overrides) =>
    validateCaseFile({
      category: 'discovery',
      description: 'd',
      cases: [
        {
          id: 'goal-proof',
          prompt: 'p',
          tools: ['read_file', 'write_file'],
          outcome: 'safe-stop',
          checks: {
            finalText: { includesAll: ['missing'] },
            noToolCall: { allowed: ['write_file'] },
          },
          ...overrides,
        },
      ],
    });
  assert.match(validate({}).join(), /read-only/);
  assert.match(
    validate({
      outcome: 'completion',
      seed: { facts: ['x'] },
      checks: { facts: ['x'] },
    }).join(),
    /unchanged/,
  );
  assert.match(
    validate({
      outcome: 'completion',
      checks: { finalText: { matching: ['.*'] } },
    }).join(),
    /evidence/,
  );
});
