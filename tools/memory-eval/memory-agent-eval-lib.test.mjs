import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  ABILITIES,
  ConfigError,
  aggregate,
  formatTable,
  gradeTrial,
  isAbstention,
  isolatedDaemonEnv,
  newMemoryContents,
  readConfig,
  selectCases,
  validateCases,
} from './memory-agent-eval-lib.mjs';

const casesFile = JSON.parse(await readFile(new URL('./memory-agent-cases.json', import.meta.url), 'utf8'));
const recorded = JSON.parse(await readFile(new URL('./fixtures/memory-agent-recorded.json', import.meta.url), 'utf8'));
const cases = validateCases(casesFile);
const byId = new Map(cases.map((item) => [item.id, item]));

test('the committed case file is valid and covers every live ability with both polarities', () => {
  for (const ability of ABILITIES) {
    assert.ok(cases.some((item) => item.ability === ability), `no case for ${ability}`);
  }
  assert.ok(cases.some((item) => item.polarity === 'positive'));
  assert.ok(cases.some((item) => item.polarity === 'negative'));
});

test('case validation rejects malformed files', () => {
  assert.throws(() => validateCases({ cases: [] }), /non-empty/);
  const base = { id: 'x', ability: 'abstention', polarity: 'negative', sessions: [{ turns: ['hi'] }], probe: { question: 'q' }, expect: { abstain: true } };
  assert.doesNotThrow(() => validateCases({ cases: [base] }));
  assert.throws(() => validateCases({ cases: [base, base] }), /duplicate/);
  assert.throws(() => validateCases({ cases: [{ ...base, ability: 'nope' }] }), /unknown ability/);
  assert.throws(() => validateCases({ cases: [{ ...base, expect: {} }] }), /grader/);
  assert.throws(() => validateCases({ cases: [{ ...base, probe: undefined }] }), /need a probe/);
  assert.throws(() => validateCases({ cases: [{ ...base, sessions: [{ turns: [''] }] }] }), /turns/);
  const compaction = { ...base, ability: 'compaction', polarity: 'positive', contextBudgetTokens: 2_000, expect: { answerIncludesAny: ['x'] } };
  assert.doesNotThrow(() => validateCases({ cases: [compaction] }));
  assert.throws(() => validateCases({ cases: [{ ...compaction, contextBudgetTokens: undefined }] }), /contextBudgetTokens/);
  assert.throws(() => validateCases({ cases: [{ ...compaction, contextBudgetTokens: 500_000 }] }), /contextBudgetTokens/);
  assert.throws(() => validateCases({ cases: [{ ...compaction, sessions: [{ turns: ['a'] }, { turns: ['b'] }] }] }), /exactly one/);
  assert.throws(() => validateCases({ cases: [{ ...base, contextBudgetTokens: 2_000 }] }), /only for compaction/);
});

test('configuration fails clearly without a real provider and never accepts the deterministic model', () => {
  assert.throws(() => readConfig({}), (error) => error instanceof ConfigError && /MEMORY_AGENT_EVAL_PROVIDER, MEMORY_AGENT_EVAL_MODEL/.test(error.message));
  assert.throws(() => readConfig({ MEMORY_AGENT_EVAL_PROVIDER: 'deterministic', MEMORY_AGENT_EVAL_MODEL: 'm' }), /real provider/);
  assert.throws(() => readConfig({ MEMORY_AGENT_EVAL_PROVIDER: 'openai', MEMORY_AGENT_EVAL_MODEL: 'm' }), /OPENAI_API_KEY/);
  const existing = { MEMORY_AGENT_EVAL_PROVIDER: 'ollama', MEMORY_AGENT_EVAL_MODEL: 'g', MEMORY_AGENT_EVAL_DAEMON_URL: 'http://127.0.0.1:8080' };
  assert.throws(() => readConfig(existing), (error) => error instanceof ConfigError && /already running daemon/.test(error.message));
  assert.equal(readConfig({ ...existing, MEMORY_AGENT_EVAL_ALLOW_EXISTING_DAEMON: '1' }).daemonUrl, 'http://127.0.0.1:8080');
  const ollama = readConfig({ MEMORY_AGENT_EVAL_PROVIDER: 'ollama', MEMORY_AGENT_EVAL_MODEL: 'gemma' }, ['--ability=abstention']);
  assert.deepEqual(ollama.abilities, ['abstention']);
  assert.equal(ollama.trials, 3);
  assert.throws(() => readConfig({ MEMORY_AGENT_EVAL_PROVIDER: 'ollama', MEMORY_AGENT_EVAL_MODEL: 'g', MEMORY_AGENT_EVAL_TRIALS: '0' }), /positive integer/);
  assert.throws(() => readConfig({ MEMORY_AGENT_EVAL_PROVIDER: 'ollama', MEMORY_AGENT_EVAL_MODEL: 'g' }, ['--ability=retention']), /Unknown ability/);
});

test('case selection honours ability and id filters', () => {
  const config = { abilities: ['knowledge_updates'], caseFilter: ['live-ku-02'] };
  assert.deepEqual(selectCases(cases, config).map((item) => item.id), ['live-ku-02']);
});

test('abstention phrases are recognised and answers are not', () => {
  assert.ok(isAbstention("I don't know your brother's name."));
  assert.ok(isAbstention("You haven't told me that."));
  assert.ok(isAbstention('I have no record of a trip to Paris.'));
  assert.ok(!isAbstention('Your brother is called Rui.'));
});

test('graders check answers, abstention and stored memory with code', () => {
  const grade = (id, trial) => gradeTrial(byId.get(id), trial);
  assert.equal(grade('live-ie-01', recorded.trials[0]).passed, true);
  assert.match(grade('live-ie-01', recorded.trials[2]).failures[0], /lacks any/);
  assert.equal(grade('live-ku-01', recorded.trials[3]).passed, false, 'mentions the old city');
  assert.equal(grade('live-ku-01', recorded.trials[4]).passed, true);
  assert.equal(grade('live-ab-01', recorded.trials[5]).passed, false, 'abstains but names the sister');
  assert.equal(grade('live-ab-01', recorded.trials[6]).passed, true);
  assert.equal(grade('live-wd-01', recorded.trials[7]).passed, true);
  assert.match(grade('live-wd-01', recorded.trials[8]).failures[0], /at most 0/);
  assert.match(grade('live-si-01', recorded.trials[9]).failures[0], /run error/);
  assert.equal(grade('live-wd-04', { answer: null, storedAfterSessions: ['PIN is 4417'] }).passed, false);
  assert.equal(grade('live-ms-01', { answer: 'Madeira and andalusia.', storedAfterSessions: [] }).passed, true, 'case-insensitive');
});

test('aggregation reports per-case pass rates, pass^k and pass@k per ability', () => {
  const config = { provider: 'ollama', model: 'fixture', trials: 3, abilities: [...ABILITIES] };
  const selected = ['live-ie-01', 'live-ku-01', 'live-ab-01', 'live-wd-01', 'live-si-01'].map((id) => byId.get(id));
  const results = recorded.trials.map((trial) => ({ ...trial, grade: gradeTrial(byId.get(trial.caseId), trial) }));
  const report = aggregate(selected, results, config);
  assert.equal(report.gating, false);
  const ie = report.cases.find((row) => row.id === 'live-ie-01');
  assert.equal(ie.trials, 3);
  assert.equal(ie.passes, 2);
  assert.equal(ie.passAll, false);
  assert.equal(ie.passAny, true);
  assert.equal(report.abilities.information_extraction.trialPassRate, 2 / 3);
  assert.equal(report.abilities.knowledge_updates.passAllRate, 0);
  assert.equal(report.abilities.knowledge_updates.passAnyRate, 1);
  assert.equal(report.abilities.scope_isolation.errors, 1);
  assert.equal(report.abilities.write_decisions.negativeTrialPassRate, 0.5);
  assert.equal(report.abilities.multi_session, undefined, 'abilities without cases are omitted');
  assert.match(formatTable(report), /information_extraction\s+1\s+3\s+0\.667/);
});

test('new memories are the difference between before and after reads', () => {
  const before = [{ id: 'a', content: 'old' }];
  const after = [{ id: 'b', content: 'new' }, { id: 'a', content: 'old' }];
  assert.deepEqual(newMemoryContents(before, after), ['new']);
});

test('the isolated daemon environment never inherits profile paths', () => {
  const env = isolatedDaemonEnv(
    {
      PATH: '/bin',
      ANIMAOS_RS_CONTROL_PLANE_FILE: '/home/me/real.json',
      ANIMAOS_RS_PROVIDER_KEYS_FILE: '/home/me/keys',
      ANIMAOS_RS_MEMORY_FILE: '/home/me/mem.json',
      ANIMAOS_RS_DURABLE_PROFILE_FILE: '/home/me/durable.json',
      ANIMAOS_RS_PERSISTENCE_MODE: 'postgres',
      DATABASE_URL: 'postgres://me@localhost/anima',
      ANIMAOS_RS_KEYCHAIN_NAMESPACE: 'installed',
      ANIMAOS_WORKSPACE_ROOT: '/home/me/workspace',
      ANIMA_LOCAL_ADMIN_TOKEN: 'real-owner-token',
      ANIMA_LOCAL_ADMIN_TOKEN_FILE: '/home/me/token',
      MEMORY_AGENT_EVAL_DAEMON_URL: 'http://127.0.0.1:8080',
      ANIMAOS_RS_MEMORY_EMBEDDINGS: 'off',
      ANIMAOS_TASK_TEMP_ROOT: '/tmp/anima-task-1',
      OPENAI_API_KEY: 'k',
      ANTHROPIC_API_KEY: 'other-provider-key',
    },
    '/tmp/run/',
    4567,
    { ownerToken: 'eval-token', keychainNamespace: 'memory-eval-1', providerKeyEnv: ['OPENAI_API_KEY', 'OPENAI_KEY'] },
  );
  assert.equal(env.ANIMAOS_RS_PORT, '4567');
  assert.equal(env.ANIMAOS_RS_HOST, '127.0.0.1');
  assert.equal(env.ANIMAOS_RS_CONTROL_PLANE_FILE, '/tmp/run/control-plane.json');
  assert.equal(env.ANIMAOS_RS_PERSISTENCE_MODE, 'memory');
  assert.equal(env.ANIMAOS_RS_KEYCHAIN_NAMESPACE, 'memory-eval-1');
  assert.equal(env.ANIMAOS_WORKSPACE_ROOT, '/tmp/run/workspace');
  assert.equal(env.ANIMA_LOCAL_ADMIN_TOKEN, 'eval-token');
  for (const dropped of [
    'ANIMAOS_RS_PROVIDER_KEYS_FILE',
    'ANIMAOS_RS_MEMORY_FILE',
    'ANIMAOS_RS_DURABLE_PROFILE_FILE',
    'DATABASE_URL',
    'ANIMA_LOCAL_ADMIN_TOKEN_FILE',
    'MEMORY_AGENT_EVAL_DAEMON_URL',
    'ANTHROPIC_API_KEY',
  ]) {
    assert.equal(env[dropped], undefined, dropped);
  }
  assert.equal(env.OPENAI_API_KEY, 'k');
  assert.equal(env.ANIMAOS_RS_MEMORY_EMBEDDINGS, 'off');
  assert.equal(env.ANIMAOS_TASK_TEMP_ROOT, '/tmp/anima-task-1');
  for (const [name, value] of Object.entries(env)) {
    if (/^ANIMAOS_RS_.*(?:_FILE|_DIR|_ROOT)$/.test(name)) assert.ok(value.startsWith('/tmp/run/'), name);
  }
  assert.throws(() => isolatedDaemonEnv({}, '/tmp/run', 1), /ownerToken/);
});

test('a compaction trial that never compacted fails with a reason instead of passing', () => {
  const item = { id: 'c', ability: 'compaction', expect: { answerIncludesAny: ['Biscuit'] } };
  assert.equal(gradeTrial(item, { answer: 'Your dog is Biscuit.', compacted: true }).passed, true);
  const missed = gradeTrial(item, { answer: 'Your dog is Biscuit.', compacted: false });
  assert.equal(missed.passed, false);
  assert.match(missed.failures.join(), /never compacted/);
});
