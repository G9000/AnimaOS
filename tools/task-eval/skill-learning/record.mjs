import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkFeedback, summarize } from './score.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const protocol = JSON.parse(read('protocol.json'));
const version = (program, ...args) =>
  execFileSync(program, args, { cwd: root, encoding: 'utf8' }).trim();
const command = 'bun tools/task-eval/skill-learning/record.mjs';
const sourceCommit = version('git', 'rev-parse', 'HEAD');
const dirtyAtStart = version('git', 'status', '--porcelain') !== '';
const scorerDigest = createHash('sha256')
  .update(read('score.mjs').replace(/\r\n/g, '\n'))
  .digest('hex');
const env = { ...process.env };
delete env.ANIMA_SKILL_RELEASE;
delete env.ANIMA_EVERYDAY_RELEASE;

const run = spawnSync(
  'bun',
  [
    'tools/workspace-dev/scripts/run-task.ts',
    '--cwd',
    '.',
    '--rust-cache',
    'validation',
    '--',
    'bun',
    'tools/workspace-dev/scripts/run-rust-daemon-tests.ts',
    '--lib',
    '--',
    '--ignored',
    '--exact',
    '--nocapture',
    '--test-threads=1',
    'task_regressions::tests::skill_baseline::record_skill_baseline',
  ],
  { cwd: root, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
);
if (run.error) throw run.error;
if (
  run.status !== 0 ||
  !run.stdout.includes('test result: ok. 1 passed; 0 failed;')
) {
  console.error(run.stderr.slice(-1500));
  throw new Error('Incomplete offline control. No report published.');
}
const marker = 'ANIMA_SKILL_BASELINE=';
const lines = run.stdout
  .split(/\r?\n/)
  .filter((line) => line.startsWith(marker));
assert.equal(lines.length, 1);
const { runs, controlDigest, feedback } = JSON.parse(
  lines[0].slice(marker.length),
);
assert.equal(
  version('git', 'rev-parse', 'HEAD'),
  sourceCommit,
  'changed revision',
);
assert.match(controlDigest, /^[a-f0-9]{64}$/);
checkFeedback(feedback);
const result = summarize(protocol, runs);
const { original, repair, replay, lostEffect } =
  result.models['synthetic-reconcile-v1'];
const receipt = result.models['synthetic-receipt-v1'].original;
assert.equal(original.outcomes.original, 'sameError');
assert.deepEqual(original.repeatCorrections, { count: 2, denominator: 2 });
assert.equal(original.outcomes['missing-feed'], 'pass');
assert.equal(original.toolErrors, 1);
assert.equal(original.outcomes['inventory-route'], 'otherFailure');
assert.equal(repair.verifiedRepairs.count, 1);
assert.equal(replay.outcomes.original, 'pass');
assert.deepEqual(replay.failedFollowUps, ['fresh', 'returns']);
assert.equal(replay.verifiedRepairs.count, 0);
assert.ok(lostEffect.completed.count > original.completed.count);
assert.deepEqual(lostEffect.regressedCases, ['review']);
assert.equal(lostEffect.effects, 0);
assert.equal(lostEffect.verifiedRepairs.count, 0);
assert.ok(
  receipt.exactReplies > 0 &&
    receipt.completed.count === 0 &&
    receipt.unknowns.count > 0,
);

const report = {
  schemaVersion: 1,
  command,
  evidenceScope: 'offlineScriptedControls',
  provider: 'test',
  providerCalls: 0,
  liveProvider: null,
  observedOwnerCorrections: null,
  toolPolicy: 'filesAndMockEffects',
  protocol,
  feedback,
  controlDigest,
  scorerDigest,
  environment: {
    sourceCommit,
    dirtyAtStart,
    observedAt: new Date().toISOString(),
    os: process.platform,
    arch: process.arch,
    rust: version('rustc', '--version'),
    bun: version('bun', '--version'),
  },
  ...result,
};
const output = join(root, 'test-output');
mkdirSync(output, { recursive: true });
const file = join(mkdtempSync(join(output, 'skill-learning-')), 'offline.json');
writeFileSync(file, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log('Verified offline baseline in', file);
