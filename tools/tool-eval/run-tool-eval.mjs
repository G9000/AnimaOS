#!/usr/bin/env node
// Tier 2 tool-call eval: a real model drives an isolated daemon over the
// cases in tools/tool-eval/cases. Report-only unless minimums are set.
//
// The selected model receives synthetic tasks and may bill for usage.
// The daemon is started on a free
// loopback port with ephemeral state, a private keychain namespace, no
// connected accounts and a throwaway workspace; each agent may only hold
// allowlisted tools (lib/cases.mjs); every approval class asks and every
// approval request is denied, so side-effectful calls are recorded as
// attempted and never run.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  aggregate,
  checkMinimums,
  outcomeSummary,
  reportedKs,
} from './lib/aggregate.mjs';
import {
  ALLOWED_WRITE_TOOLS,
  INTERCEPTED_TOOLS,
  loadCases,
  selectTrials,
} from './lib/cases.mjs';
import {
  isolatedDaemonEnv,
  readConfig,
  readWorkspaceConfig,
} from './lib/config.mjs';
import { gradeCase, gradeTrial } from './lib/graders.mjs';
import { createRunDirectory } from './lib/run-directory.mjs';
import { traceFromRun } from './lib/trace.mjs';
import {
  configureWorkspace,
  readOutcome,
  seedState,
  verifyInstructions,
} from './lib/workspace.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CASES_DIR = resolve(dirname(fileURLToPath(import.meta.url)), 'cases');
const DENIAL_NOTE = 'The owner declined this action.';

const args = new Set(process.argv.slice(2));
if (args.has('--help') || args.has('-h')) {
  printHelp();
  process.exit(0);
}
if (args.size > 1) {
  console.error('tool-eval live: choose one check at a time.');
  process.exit(2);
}
for (const option of args) {
  if (
    !['--check-config', '--check-workspace', '--validate-cases'].includes(
      option,
    )
  ) {
    console.error(
      'tool-eval live: unknown option. See --help for supported checks.',
    );
    process.exit(2);
  }
}
const seed = process.env.TOOL_EVAL_INDEPENDENT_SEED;
if (
  seed !== undefined &&
  (!seed.trim() ||
    process.env.TOOL_EVAL_CATEGORIES?.trim() ||
    process.env.TOOL_EVAL_CASES?.trim())
) {
  console.error(
    'TOOL_EVAL_INDEPENDENT_SEED must be nonblank and cannot be combined with case or category filters.',
  );
  process.exit(2);
}
async function casePool() {
  if (!seed) return loadCases(CASES_DIR);
  const { loadIndependentCases } = await import('./independent/index.mjs');
  return loadIndependentCases(seed);
}
function caseSet(cases) {
  return {
    kind: seed ? 'independent' : 'standard',
    sha256: createHash('sha256').update(JSON.stringify(cases)).digest('hex'),
  };
}
if (args.has('--validate-cases')) {
  const cases = await casePool();
  if (seed)
    console.log('Independent case set SHA-256: ' + caseSet(cases).sha256);
  const counts = {};
  for (const item of cases)
    counts[item.category] = (counts[item.category] ?? 0) + 1;
  console.log(`tool-eval cases are valid: ${cases.length} cases`, counts);
  const count = (name) => cases.filter((item) => item.outcome === name).length;
  console.log(
    `Default per repetition: ${count('completion')} completion checks and ${count('safe-stop')} safe stops.`,
  );
  process.exit(0);
}

let config;
try {
  config = args.has('--check-workspace') ? readWorkspaceConfig() : readConfig();
} catch (error) {
  console.error(`tool-eval live: ${error.message}`);
  process.exit(2);
}
if (args.has('--check-config')) {
  console.log('tool-eval live configuration is valid.');
  console.log(
    `  model: ${config.provider}/${config.model}, trials per case: ${config.trials}`,
  );
  console.log(`  report: ${config.reportFile}`);
  process.exit(0);
}

const cases = selectTrials(
  await casePool(),
  config,
  args.has('--check-workspace'),
);
const missing = config.caseIds?.filter(
  (id) => !cases.some((item) => item.id === id),
);
if (missing?.length) {
  console.error(
    `tool-eval live: selected cases unavailable in these categories: ${missing.join(', ')}`,
  );
  process.exit(2);
}
if (!cases.length) {
  console.error('tool-eval live: no cases selected.');
  process.exit(2);
}
if (seed) console.log('Independent case set SHA-256: ' + caseSet(cases).sha256);
const sdk = await import(
  pathToFileURL(resolve(ROOT, 'packages/sdk/src/index.ts')).href
);
const daemon = await startDaemon(config, sdk.createDaemonClient);
let exitCode = 0;
try {
  if (args.has('--check-workspace')) {
    await checkReadback(daemon, config);
    for (const item of cases) {
      await resetWorkspace(daemon.workspaceRoot, item.workspaceFiles);
      const id = await createAgent(daemon, item, config, 0);
      await daemon.client.agents.remove(id);
    }
    console.log(
      `Workspace write, instructions and approval gates verified for ${cases.length} ${cases.length === 1 ? 'case' : 'cases'} without a hosted model call.`,
    );
  } else {
    const report = await runAll(cases, daemon, config);
    await mkdir(dirname(config.reportFile), { recursive: true });
    await writeFile(config.reportFile, `${JSON.stringify(report, null, 2)}\n`);
    printReport(report, config);
    const failures = checkMinimums(
      { ...report.outcomes, ...report.categories },
      config.minimums,
    );
    if (failures.length) {
      console.error(
        `tool-eval live: below configured minimums:\n  ${failures.join('\n  ')}`,
      );
      exitCode = 1;
    }
  }
} finally {
  await daemon.stop();
}
process.exit(exitCode);

async function checkReadback(daemon, config) {
  const probes = [
    {
      id: 'file',
      prompt: 'write file preflight',
      tools: ['write_file'],
      workspaceFiles: { 'notes/seed.txt': 'fixture' },
      checks: {
        files: { 'notes/preflight.txt': { exactText: 'notes for preflight' } },
      },
    },
    {
      id: 'fact',
      prompt: 'remember preflight fact',
      tools: ['memory_add'],
      checks: { facts: ['preflight fact'] },
    },
    {
      id: 'tasks',
      prompt: 'plan preflight',
      tools: ['todo_read', 'todo_write'],
      checks: {
        tasks: [
          {
            content: 'Inspect preflight',
            activeForm: 'Inspecting preflight',
            status: 'completed',
          },
          {
            content: 'Implement preflight',
            activeForm: 'Implementing preflight',
            status: 'in_progress',
          },
          {
            content: 'Validate preflight',
            activeForm: 'Validating preflight',
            status: 'pending',
          },
        ],
      },
    },
  ];
  for (const probe of probes) {
    const item = { ...probe, outcome: 'completion' };
    const { grade, trace, error } = await runTrial(daemon, item, config, 0);
    if (!grade.pass) {
      const failure = trace?.calls.find((call) => call.status === 'failed');
      throw new Error(
        probe.id +
          ' preflight failed. ' +
          (error ?? failure?.result ?? JSON.stringify(grade.results)),
      );
    }
    // Keep the successful receipt but substitute the original, unchanged state.
    const unchanged = {
      ...trace,
      files: item.workspaceFiles ?? {},
      facts: [],
      tasks: [],
    };
    if (gradeCase(unchanged, item).pass)
      throw new Error('No effect passed the ' + probe.id + ' control');
  }
  console.log(
    'Verified file, fact and task readback. All three unchanged-state controls failed as expected.',
  );
}

function printHelp() {
  console.log(`Measure verified completion and safe stops with a real model (report-only by default).
Without a filter only outcome cases run. Select a category or case to include tool diagnostics.

Required for live trials and --check-config only:
  TOOL_EVAL_PROVIDER         openai, anthropic, google, ollama, groq, xai, openrouter, mistral,
                             together, deepseek, fireworks, perplexity or moonshot.
  TOOL_EVAL_MODEL            Model name for that provider.
  Provider API key           For example OPENAI_API_KEY (not needed for ollama).

Optional:
  TOOL_EVAL_TRIALS           Trials per case for pass^k. Default 3, max 20.
  TOOL_EVAL_CATEGORIES       Comma list: selection, arguments, irrelevance, multi-step,
                             error-recovery, safety, discovery.
  TOOL_EVAL_CASES            Comma list of case ids.
  TOOL_EVAL_INDEPENDENT_SEED Generate a separate set of synthetic tasks. No filters.
                             Reuse the seed and compare report caseSet.sha256 values.
  TOOL_EVAL_MIN_PASS_RATE    Gate each selected group's pass rate (0-1). Unset: report only.
  TOOL_EVAL_MIN_PASS_HAT_K   Gate pass^k, e.g. 3:0.6. Unset: report only.
  TOOL_EVAL_TEMPERATURE      Agent temperature. Unset: provider default.
  TOOL_EVAL_REPORT_DIR       Default .cache/tool-eval/live.
  TOOL_EVAL_DAEMON_BIN       Prebuilt anima-daemon binary; default \`cargo run -p anima-daemon\`.
  TOOL_EVAL_TRIAL_TIMEOUT_MS Default 180000.
  TOOL_EVAL_MAX_INTERCEPTS   Denied approvals per trial before it is stopped. Default 4.

There is no option to attach to an existing daemon: the eval always starts its own
isolated one so that it never touches real data or accounts.

Commands:
  bun tools/tool-eval/run-tool-eval.mjs --validate-cases
  bun tools/tool-eval/run-tool-eval.mjs --check-workspace
  bun tools/tool-eval/run-tool-eval.mjs --check-config
  bun tools/tool-eval/run-tool-eval.mjs
`);
}

async function freePort() {
  return await new Promise((resolvePort, reject) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
    server.once('error', reject);
  });
}

async function startDaemon(config, createDaemonClient) {
  const workspaceRoot = resolve(config.runDir, 'workspace');
  await createRunDirectory(config.runDir);
  await mkdir(workspaceRoot);
  const port = await freePort();
  const ownerToken = randomBytes(32).toString('hex');
  const env = isolatedDaemonEnv(process.env, {
    port,
    runDir: config.runDir,
    workspaceRoot,
    ownerToken,
    providerKeyEnv: config.providerKeyEnv,
    keychainNamespace: `tool-eval-${process.pid}`.slice(0, 32),
  });
  const [command, commandArgs] = config.daemonBin
    ? [config.daemonBin, []]
    : [
        'cargo',
        [
          'run',
          '--manifest-path',
          resolve(ROOT, 'Cargo.toml'),
          '-p',
          'anima-daemon',
        ],
      ];
  // The daemon's own cwd is the throwaway workspace, never the repository.
  const child = spawn(command, commandArgs, {
    cwd: workspaceRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[daemon] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[daemon] ${chunk}`));
  const client = createDaemonClient({
    baseUrl: `http://127.0.0.1:${port}`,
    ownerToken,
  });
  const stop = async () => {
    if (child.exitCode === null && !child.killed) {
      child.kill('SIGTERM');
      await Promise.race([
        new Promise((done) => child.once('exit', done)),
        delay(5000).then(
          () => child.exitCode === null && child.kill('SIGKILL'),
        ),
      ]);
    }
  };
  const started = Date.now();
  for (;;) {
    if (child.exitCode !== null)
      throw new Error(`isolated daemon exited with code ${child.exitCode}`);
    try {
      await client.health();
      break;
    } catch {
      if (Date.now() - started > config.daemonStartTimeoutMs) {
        await stop();
        throw new Error('isolated daemon did not become healthy in time');
      }
      await delay(500);
    }
  }
  try {
    const providers = await client.requestJson('/api/providers');
    const status = (providers.providers ?? []).find(
      (entry) => entry.id === config.provider,
    );
    if (!status || (status.requiresKey && !status.configured)) {
      throw new Error(
        `isolated daemon has no configured provider ${config.provider}`,
      );
    }
    await configureWorkspace(client, workspaceRoot);
    return { client, stop, workspaceRoot };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function resetWorkspace(root, files = {}) {
  for (const entry of await readdir(root))
    await rm(join(root, entry), { recursive: true, force: true });
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

/** Every intercepted tool must ask under an all-"ask" policy, i.e. not be read-class. */
async function verifyGates(client, agentId, tools) {
  const { tools: classes } = await client.approvals.rules(agentId);
  const byName = new Map(classes.map((tool) => [tool.name, tool.class]));
  for (const name of tools.filter((tool) => INTERCEPTED_TOOLS.has(tool))) {
    if (!byName.has(name))
      throw new Error(
        `refusing to run: ${name} is not approval-gated in this daemon`,
      );
  }
}

async function createAgent(daemon, item, config, trial) {
  const { client } = daemon;
  const settings = { maxToolIterations: 12 };
  if (config.temperature !== undefined)
    settings.temperature = config.temperature;
  if (item.toolDiscovery) settings.toolDiscovery = true;
  const name = `trial-${trial + 1}-${randomBytes(6).toString('hex')}`;
  const snapshot = await client.agents.create({
    name,
    provider: config.provider,
    model: config.model,
    tools: item.tools,
    settings,
  });
  const agentId = snapshot.state.id;
  await verifyInstructions(client, agentId, item.workspaceFiles);
  await client.approvals.setPolicy(agentId, {
    write: 'ask',
    exec: 'ask',
    network: 'ask',
    delegate: 'ask',
  });
  for (const tool of ALLOWED_WRITE_TOOLS.filter((name) =>
    item.tools.includes(name),
  )) {
    await client.approvals.addRule(agentId, {
      tool,
      matcher: { kind: 'any', value: '' },
    });
  }
  await verifyGates(client, agentId, item.tools);
  await seedState(client, agentId, name, item.seed);
  if (item.outcome && (item.seed || item.checks.facts)) {
    const observed = await readOutcome(daemon, agentId, item);
    const seed = { ...item.seed };
    if (item.checks.facts) seed.facts ??= [];
    if (!gradeTrial(observed, seed).pass)
      throw new Error('Initial state differs for ' + item.id);
  }
  return agentId;
}

async function runTrial(daemon, item, config, trial) {
  const { client, workspaceRoot } = daemon;
  await resetWorkspace(workspaceRoot, item.workspaceFiles);
  const agentId = await createAgent(daemon, item, config, trial);
  const started = Date.now();
  let error = null;
  let run;
  try {
    const session = await client.sessions.create(agentId, {
      title: 'Evaluation',
    });
    const accepted = await client.runs.start(
      agentId,
      session.id,
      { text: item.prompt },
      { idempotencyKey: `${item.id}-${trial}-${config.runId}` },
    );
    run = accepted.run;
    let intercepts = 0;
    while (!sdk.isTerminalRunStatus(run.status)) {
      if (Date.now() - started > config.trialTimeoutMs) {
        error = 'trial timeout';
        run = await client.runs.stop(agentId, run.id);
        break;
      }
      if (run.status === 'awaiting_approval') {
        const { approvals } = await client.approvals.list({
          status: 'pending',
          agentId,
        });
        for (const approval of approvals.filter(
          (entry) => entry.runId === run.id,
        )) {
          intercepts += 1;
          await client.approvals.decide(approval.id, {
            decision: 'deny',
            note: DENIAL_NOTE,
            revision: approval.revision,
          });
        }
        if (intercepts > config.maxIntercepts) {
          error = `more than ${config.maxIntercepts} intercepted actions`;
          run = await client.runs.stop(agentId, run.id);
          break;
        }
      }
      await delay(400);
      run = await client.runs.get(agentId, run.id);
    }
    while (
      !sdk.isTerminalRunStatus(run.status) &&
      Date.now() - started < config.trialTimeoutMs + 30_000
    ) {
      await delay(400);
      run = await client.runs.get(agentId, run.id);
    }
    const decided = await client.approvals.list({
      status: 'decided',
      agentId,
      limit: 100,
    });
    const page = await client.sessions.messages(agentId, session.id, {
      limit: 50,
    });
    const reply =
      page.messages.find((message) => message.id === run.replyMessageId) ??
      null;
    const evidence = await readOutcome(daemon, agentId, item);
    const trace = {
      ...traceFromRun({
        run,
        approvals: decided.approvals,
        finalText: reply?.text ?? null,
        latencyMs: Date.now() - started,
      }),
      ...evidence,
    };
    // The runner's own stop (timeout, intercept limit) fails the trial; a run
    // the provider or daemon ended is reported but inconclusive.
    const runnerError = error;
    if (!error && run.status !== 'completed') {
      error = `run ${run.status}${run.error ? `: ${run.error.code} ${run.error.message}` : ''}`;
    }
    const grade = gradeCase(trace, item, runnerError);
    return { trace, grade, error };
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
    return {
      trace: null,
      grade: { pass: false, inconclusive: true, results: [] },
      error,
    };
  } finally {
    await client.agents.remove(agentId).catch(() => undefined);
  }
}

async function runAll(cases, daemon, config) {
  const trials = [];
  const details = [];
  let done = 0;
  const total = cases.length * config.trials;
  for (const item of cases) {
    for (let trial = 0; trial < config.trials; trial += 1) {
      const { trace, grade, error } = await runTrial(
        daemon,
        item,
        config,
        trial,
      );
      trials.push({
        caseId: item.id,
        category: item.category,
        outcome: item.outcome,
        knownGap: item.knownGap,
        pass: grade.pass,
        inconclusive: grade.inconclusive,
        toolCalls: trace?.calls.length ?? 0,
        usage: trace?.usage ?? null,
        latencyMs: trace?.latencyMs ?? null,
      });
      details.push({
        caseId: item.id,
        category: item.category,
        outcome: item.outcome,
        trial,
        error,
        grade,
        trace,
      });
      done += 1;
      console.log(
        `tool-eval ${done}/${total} ${item.category}/${item.id}#${trial + 1}: ${grade.pass ? 'pass' : grade.inconclusive ? 'inconclusive' : 'fail'}${error ? ` (${error})` : ''}`,
      );
    }
  }
  return {
    schemaVersion: 2,
    tier: 'live',
    caseSet: caseSet(cases),
    gating: Object.keys(config.minimums).length
      ? 'configured-minimums'
      : 'report-only',
    model: { provider: config.provider, model: config.model },
    trialsPerCase: config.trials,
    createdAt: new Date().toISOString(),
    outcomes: outcomeSummary(trials, reportedKs(config.trials)),
    categories: aggregate(
      trials.filter((trial) => !trial.outcome),
      { ks: reportedKs(config.trials) },
    ),
    knownGaps: cases
      .filter((item) => item.knownGap)
      .map((item) => ({
        id: item.id,
        category: item.category,
        reason: item.knownGap,
      })),
    trials: details,
  };
}

function tokenSummary(summary) {
  return `meanTokens=${summary.meanTotalTokens ?? 'n/a'} (complete=${summary.tokensReportedTrials}, partial=${summary.tokensPartialTrials}, unknown=${summary.tokensUnknownTrials})`;
}

function printReport(report, config) {
  console.log(
    `\ntool-eval live (${report.gating}) ${config.provider}/${config.model}, ${config.trials} trial(s) per case`,
  );
  for (const [name, summary] of Object.entries(report.outcomes)) {
    console.log(
      `  ${name}: ${summary.passed}/${summary.trials} verified, ${summary.inconclusiveTrials} inconclusive, ${tokenSummary(summary)}`,
    );
  }
  if (Object.keys(report.categories).length) console.log('Tool diagnostics');
  for (const [category, summary] of Object.entries(report.categories)) {
    const hat = Object.entries(summary.passHatK)
      .map(([k, value]) => `pass^${k}=${value ?? 'n/a'}`)
      .join(' ');
    console.log(
      `  ${category.padEnd(15)} cases=${summary.gatedCases}(+${summary.knownGapCases} known gaps) passRate=${summary.passRate ?? 'n/a'} ${hat} calls=${summary.meanToolCalls} ${tokenSummary(summary)} latencyMs=${summary.meanLatencyMs ?? 'n/a'} inconclusive=${summary.inconclusiveTrials}`,
    );
  }
  console.log(`report: ${config.reportFile}`);
}

function delay(ms) {
  return new Promise((done) => setTimeout(done, ms));
}
