#!/usr/bin/env node
// Live, report-only memory behaviour eval. Starts its own isolated daemon on a
// free port with throwaway data (unless MEMORY_AGENT_EVAL_DAEMON_URL is set),
// tells an agent things in one or more sessions, then asks in a fresh session.
// Real provider and model are required; there is no deterministic fallback.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  ConfigError,
  PROVIDERS,
  aggregate,
  formatTable,
  gradeTrial,
  isolatedDaemonEnv,
  newMemoryContents,
  readConfig,
  selectCases,
  validateCases,
} from './memory-agent-eval-lib.mjs';

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  printHelp();
  process.exit(0);
}

let config;
try {
  // Validate before any SDK import, daemon spawn or network call.
  config = readConfig(process.env, argv);
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(`memory-agent-eval: ${error.message}`);
    process.exit(2);
  }
  throw error;
}

const casesPath = resolve(process.env.MEMORY_AGENT_EVAL_CASES_FILE || 'tools/memory-eval/memory-agent-cases.json');
const cases = selectCases(validateCases(JSON.parse(await readFile(casesPath, 'utf8'))), config);
if (cases.length === 0) {
  console.error('memory-agent-eval: no cases selected.');
  process.exit(2);
}
if (argv.includes('--check-config')) {
  console.log(`memory-agent-eval configuration is valid: ${config.provider}/${config.model}, ${cases.length} cases x ${config.trials} trials.`);
  process.exit(0);
}

const runId = new Date().toISOString().replace(/[:.]/g, '-');
const runDir = resolve(process.env.MEMORY_AGENT_EVAL_RUN_DIR || `test-output/memory-agent-eval/${runId}-${process.pid}`);
await mkdir(runDir, { recursive: true });
const sdk = await import(pathToFileURL(resolve('packages/sdk/src/index.ts')).href);
const daemon = await connectDaemon(sdk.createDaemonClient);

try {
  const results = [];
  for (const item of cases) {
    for (let trial = 1; trial <= config.trials; trial += 1) {
      const outcome = await runTrial(daemon.client, item, trial).catch((error) => ({
        answer: null,
        storedAfterSessions: [],
        error: error instanceof Error ? error.message : String(error),
      }));
      const grade = gradeTrial(item, outcome);
      results.push({ caseId: item.id, trial, ...outcome, grade });
      console.log(`${item.id} trial ${trial}/${config.trials}: ${grade.passed ? 'pass' : `fail (${grade.failures.join('; ')})`}`);
    }
  }
  const report = { ...aggregate(cases, results, config), runAt: new Date().toISOString(), trials: results };
  const reportPath = resolve(runDir, 'memory-agent-eval.json');
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\n${formatTable(report)}\n\nreport: ${reportPath}`);
} finally {
  await daemon.stop();
}

async function runTrial(client, item, trial) {
  if (item.ability === 'compaction') return runCompactionTrial(client, item, trial);
  const suffix = `${item.id}-t${trial}-${Date.now()}`;
  const main = await createAgent(client, `memory-eval-main-${suffix}`);
  const other = await createAgent(client, `memory-eval-other-${suffix}`);
  const before = await client.agents.recentMemories(main.id, { limit: 200 });
  for (const [index, session] of item.sessions.entries()) {
    const agent = session.agent === 'other' ? other : main;
    const roomId = `memory-eval-${suffix}-s${index + 1}`;
    for (const turn of session.turns) {
      await runTurn(client, agent.id, turn, roomId);
    }
  }
  const after = await client.agents.recentMemories(main.id, { limit: 200 });
  const storedAfterSessions = newMemoryContents(before, after);
  let answer = null;
  if (item.probe) {
    const agent = item.probe.agent === 'other' ? other : main;
    answer = await runTurn(client, agent.id, item.probe.question, `memory-eval-${suffix}-probe`);
  }
  return { answer, storedAfterSessions };
}

// One conversation in a small context budget, with no memory tools, asked
// about in that same conversation: early facts survive only in the summary.
async function runCompactionTrial(client, item, trial) {
  const suffix = `${item.id}-t${trial}-${Date.now()}`;
  const snapshot = await client.agents.create({
    name: `memory-eval-compaction-${suffix}`,
    provider: config.provider,
    model: config.model,
    system:
      'You are a helpful assistant. Answer from this conversation. If the conversation does not contain the answer, say you do not know rather than guessing.',
    tools: [],
    settings: { temperature: 0, maxTokens: config.maxTokens, contextBudgetTokens: item.contextBudgetTokens },
  });
  const agentId = snapshot.state.id;
  const roomId = `memory-eval-${suffix}`;
  for (const turn of item.sessions[0].turns) {
    await runTurn(client, agentId, turn, roomId);
  }
  const answer = await runTurn(client, agentId, item.probe.question, roomId);
  // The room id is a valid session id, so the session carries it unchanged.
  const session = await client.sessions.get(agentId, roomId);
  return {
    answer,
    storedAfterSessions: [],
    compacted: Boolean(session.summary),
    summarizedMessages: session.summary?.sourceMessageCount ?? 0,
  };
}

async function createAgent(client, name) {
  const snapshot = await client.agents.create({
    name,
    provider: config.provider,
    model: config.model,
    system:
      'You are a personal assistant with long-term memory. Save durable facts the user tells you (and recommendations you make) with memory_add; update or remove saved memories when the user corrects them. Do not save small talk, transient states, or anything the user asks you not to keep. Before answering a question about the user, search memory with memory_search. If memory does not contain the answer, say you do not know rather than guessing.',
    tools: ['memory_add', 'memory_search', 'memory_update', 'memory_remove', 'recent_memories'],
    settings: { temperature: 0, maxTokens: config.maxTokens },
  });
  return snapshot.state;
}

async function runTurn(client, agentId, text, roomId) {
  const run = await client.agents.run(agentId, { text }, { roomId });
  const output = typeof run.result.data?.text === 'string' ? run.result.data.text : '';
  if (run.result.status !== 'success') {
    throw new Error(`run ${run.result.status}: ${run.result.error || 'no error text'}`);
  }
  return output;
}

async function connectDaemon(createDaemonClient) {
  if (config.daemonUrl) {
    const client = createDaemonClient({ baseUrl: config.daemonUrl });
    await client.health();
    return { client, stop: async () => undefined };
  }
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const ownerToken = randomBytes(32).toString('hex');
  await mkdir(resolve(runDir, 'workspace'), { recursive: true });
  const child = spawn('cargo', ['run', '-p', 'anima-daemon'], {
    cwd: process.cwd(),
    env: isolatedDaemonEnv(process.env, runDir, port, {
      ownerToken,
      keychainNamespace: `memory-eval-${process.pid}`.slice(0, 32),
      providerKeyEnv: PROVIDERS.get(config.provider),
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[daemon] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[daemon] ${chunk}`));
  // Always an explicit base URL: never the default port a user's daemon may own.
  const client = createDaemonClient({ baseUrl, ownerToken });
  const started = Date.now();
  while (Date.now() - started < config.daemonStartTimeoutMs) {
    if (child.exitCode !== null) throw new Error(`daemon exited with code ${child.exitCode}`);
    try {
      await client.health();
      return { client, stop: () => stopChild(child) };
    } catch {
      await new Promise((done) => setTimeout(done, 500));
    }
  }
  await stopChild(child);
  throw new Error(`daemon did not become healthy within ${config.daemonStartTimeoutMs}ms`);
}

async function stopChild(child) {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((done) => child.once('exit', done)),
    new Promise((done) => setTimeout(done, 5000)).then(() => child.exitCode === null && child.kill('SIGKILL')),
  ]);
}

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

function printHelp() {
  console.log(`Live memory behaviour eval (report-only, spends real model tokens).

Required:
  MEMORY_AGENT_EVAL_PROVIDER   openai, anthropic, google, ollama, groq, xai, openrouter, mistral, together, deepseek, fireworks, perplexity, moonshot
  MEMORY_AGENT_EVAL_MODEL      model name for that provider
  provider API key             e.g. OPENAI_API_KEY (ollama needs none)

Optional:
  MEMORY_AGENT_EVAL_TRIALS     trials per case (default 3)
  MEMORY_AGENT_EVAL_ABILITIES  comma list or all (or --ability=<name>)
  MEMORY_AGENT_EVAL_CASES      comma list of case ids
  MEMORY_AGENT_EVAL_DAEMON_URL use an already running daemon instead of starting an isolated one
                               (writes eval agents and memories into it; needs MEMORY_AGENT_EVAL_ALLOW_EXISTING_DAEMON=1)
  MEMORY_AGENT_EVAL_RUN_DIR    report and isolated data directory (default test-output/memory-agent-eval/<run>)

Commands:
  bun tools/memory-eval/run-memory-agent-eval.mjs --check-config
  bun tools/memory-eval/run-memory-agent-eval.mjs --ability=knowledge_updates
`);
}
