// Live-run configuration, validated before anything is imported or spawned
// so a missing provider fails fast and cleanly.
import { resolve } from 'node:path';

import { CATEGORIES } from './cases.mjs';

// Same provider table and key variables as tools/memory-eval/run-locomo-agent.mjs.
export const PROVIDERS = new Map([
  ['openai', ['OPENAI_API_KEY', 'OPENAI_KEY', 'OPENAI_TOKEN']],
  ['anthropic', ['ANTHROPIC_API_KEY', 'ANTHROPIC_KEY', 'ANTHROPIC_TOKEN', 'CLAUDE_API_KEY']],
  ['google', ['GOOGLE_API_KEY', 'GOOGLE_KEY', 'GOOGLE_AI_KEY', 'GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY']],
  ['ollama', []],
  ['groq', ['GROQ_API_KEY', 'GROQ_KEY', 'GROQ_TOKEN']],
  ['xai', ['XAI_API_KEY', 'XAI_KEY', 'GROK_API_KEY']],
  ['openrouter', ['OPENROUTER_API_KEY', 'OPENROUTER_KEY', 'OPENROUTER_TOKEN']],
  ['mistral', ['MISTRAL_API_KEY', 'MISTRAL_KEY', 'MISTRAL_TOKEN']],
  ['together', ['TOGETHER_API_KEY', 'TOGETHER_KEY', 'TOGETHER_TOKEN']],
  ['deepseek', ['DEEPSEEK_API_KEY']],
  ['fireworks', ['FIREWORKS_API_KEY']],
  ['perplexity', ['PERPLEXITY_API_KEY']],
  ['moonshot', ['MOONSHOT_API_KEY', 'MOONSHOT_KEY', 'MOONSHOT_TOKEN', 'KIMI_API_KEY']],
]);

const ALIASES = new Map([
  ['gemini', 'google'],
  ['grok', 'xai'],
  ['kimi', 'moonshot'],
]);

export const DEFAULT_TRIALS = 3;
export const DEFAULT_REPORT_DIR = '.cache/tool-eval/live';
export const DEFAULT_TRIAL_TIMEOUT_MS = 180_000;
export const DEFAULT_MAX_INTERCEPTS = 4;

function nonEmpty(env, name) {
  const value = env[name];
  return value && value.trim() ? value.trim() : undefined;
}

function integer(env, name, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const value = nonEmpty(env, name);
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}.`);
  }
  return parsed;
}

function ratio(env, name) {
  const value = nonEmpty(env, name);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!(parsed >= 0 && parsed <= 1)) throw new Error(`${name} must be a number from 0 to 1.`);
  return parsed;
}

/**
 * Returns the live configuration or throws a user-facing error. Never falls
 * back to a deterministic model: deterministic/test providers are refused.
 */
export function readConfig(env = process.env, cwd = process.cwd()) {
  const rawProvider = nonEmpty(env, 'TOOL_EVAL_PROVIDER');
  const model = nonEmpty(env, 'TOOL_EVAL_MODEL');
  if (!rawProvider || !model) {
    throw new Error(
      'TOOL_EVAL_PROVIDER and TOOL_EVAL_MODEL are required. The live tool-call eval calls a real model and has no offline fallback; run `bun run --filter rust-daemon tool-eval` for the deterministic tier.',
    );
  }
  const provider = ALIASES.get(rawProvider.toLowerCase()) ?? rawProvider.toLowerCase();
  if (provider === 'deterministic' || provider === 'test') {
    throw new Error(`TOOL_EVAL_PROVIDER must be a real provider, not ${provider}.`);
  }
  if (!PROVIDERS.has(provider)) {
    throw new Error(`TOOL_EVAL_PROVIDER=${rawProvider} is unsupported. Use one of: ${[...PROVIDERS.keys()].join(', ')}.`);
  }
  const keys = PROVIDERS.get(provider);
  if (keys.length && !keys.some((name) => nonEmpty(env, name))) {
    throw new Error(`Missing API key for provider ${provider}. Set one of: ${keys.join(', ')}.`);
  }
  return runOptions(env, cwd, provider, model, keys);
}

/** The explicit workspace check never forwards a provider key to the daemon. */
export function readWorkspaceConfig(env = process.env, cwd = process.cwd()) {
  return runOptions(env, cwd, 'deterministic', 'deterministic', []);
}

function runOptions(env, cwd, provider, model, keys) {
  const categories = nonEmpty(env, 'TOOL_EVAL_CATEGORIES')
    ?.split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  for (const category of categories ?? []) {
    if (!CATEGORIES.includes(category)) {
      throw new Error(`TOOL_EVAL_CATEGORIES has unknown category ${category}. Use: ${CATEGORIES.join(', ')}.`);
    }
  }
  const caseIds = nonEmpty(env, 'TOOL_EVAL_CASES')?.split(',').map((value) => value.trim()).filter(Boolean);
  const passHatK = nonEmpty(env, 'TOOL_EVAL_MIN_PASS_HAT_K');
  let minPassHatK;
  if (passHatK) {
    const match = /^(\d+):(0(?:\.\d+)?|1(?:\.0+)?)$/.exec(passHatK);
    if (!match) throw new Error('TOOL_EVAL_MIN_PASS_HAT_K must look like 3:0.6 (k:minimum).');
    minPassHatK = { k: Number(match[1]), value: Number(match[2]) };
  }
  const trials = integer(env, 'TOOL_EVAL_TRIALS', DEFAULT_TRIALS, { max: 20 });
  if (minPassHatK && minPassHatK.k > trials) throw new Error('TOOL_EVAL_MIN_PASS_HAT_K k exceeds TOOL_EVAL_TRIALS.');
  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`;
  const reportDir = resolve(cwd, nonEmpty(env, 'TOOL_EVAL_REPORT_DIR') ?? DEFAULT_REPORT_DIR);
  const minPassRate = ratio(env, 'TOOL_EVAL_MIN_PASS_RATE');
  return {
    provider,
    model,
    providerKeyEnv: keys,
    trials,
    categories,
    caseIds,
    temperature: nonEmpty(env, 'TOOL_EVAL_TEMPERATURE') === undefined ? undefined : Number(env.TOOL_EVAL_TEMPERATURE),
    trialTimeoutMs: integer(env, 'TOOL_EVAL_TRIAL_TIMEOUT_MS', DEFAULT_TRIAL_TIMEOUT_MS),
    maxIntercepts: integer(env, 'TOOL_EVAL_MAX_INTERCEPTS', DEFAULT_MAX_INTERCEPTS, { max: 16 }),
    daemonBin: nonEmpty(env, 'TOOL_EVAL_DAEMON_BIN'),
    daemonStartTimeoutMs: integer(env, 'TOOL_EVAL_DAEMON_START_TIMEOUT_MS', 600_000),
    runId,
    runDir: resolve(reportDir, runId),
    reportFile: resolve(reportDir, runId, 'tool-eval-report.json'),
    // Report-only unless a minimum is configured.
    minimums:
      minPassRate === undefined && !minPassHatK
        ? {}
        : { '*': { ...(minPassRate === undefined ? {} : { passRate: minPassRate }), ...(minPassHatK ? { passHatK: minPassHatK } : {}) } },
  };
}

/**
 * Environment for the isolated daemon: drops every ANIMA/ANIMAOS variable
 * and database URL inherited from the operator, keeps only the selected
 * provider's key, and points all state at the run directory.
 */
export function isolatedDaemonEnv(env, { port, runDir, workspaceRoot, ownerToken, providerKeyEnv, keychainNamespace }) {
  const providerKeys = new Set(Object.values(Object.fromEntries(PROVIDERS)).flat());
  const isolated = {};
  for (const [key, value] of Object.entries(env)) {
    const upper = key.toUpperCase();
    if (upper.startsWith('ANIMA') || upper === 'DATABASE_URL' || upper.startsWith('TOOL_EVAL_')) continue;
    if (providerKeys.has(upper) && !providerKeyEnv.includes(upper)) continue;
    isolated[key] = value;
  }
  return {
    ...isolated,
    ANIMAOS_RS_HOST: '127.0.0.1',
    ANIMAOS_RS_PORT: String(port),
    ANIMAOS_RS_PERSISTENCE_MODE: 'memory',
    ANIMAOS_RS_KEYCHAIN_NAMESPACE: keychainNamespace,
    ANIMAOS_WORKSPACE_ROOT: workspaceRoot,
    ANIMAOS_RS_MEMORY_SQLITE_FILE: resolve(runDir, 'memory.sqlite'),
    ANIMAOS_RS_MEMORY_EMBEDDINGS: 'off',
    ANIMAOS_RS_TOOL_RESULTS_DIR: resolve(runDir, 'tool-results'),
    ANIMAOS_RS_CHECKPOINT_ROOT: resolve(runDir, 'checkpoints'),
    ANIMAOS_RS_DOCUMENT_EDITS_DIR: resolve(runDir, 'document-edits'),
    ANIMA_LOCAL_ADMIN_TOKEN: ownerToken,
    RUST_LOG: env.RUST_LOG || 'anima_daemon=warn,tower_http=warn',
  };
}
