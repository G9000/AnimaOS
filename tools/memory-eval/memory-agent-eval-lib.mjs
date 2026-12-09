// Pure parts of the live memory-behaviour eval: case loading, code graders,
// configuration checks and report aggregation. No side effects on import, so
// `memory-agent-eval-lib.test.mjs` can exercise everything without a daemon.

export const ABILITIES = [
  'information_extraction',
  'multi_session',
  'temporal_reasoning',
  'knowledge_updates',
  'abstention',
  'write_decisions',
  'scope_isolation',
  'compaction',
];

/** Context budget bounds for a compaction case: small enough to force it. */
export const COMPACTION_BUDGET_RANGE = [1_000, 32_000];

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

const PROVIDER_ALIASES = new Map([
  ['gemini', 'google'],
  ['grok', 'xai'],
  ['kimi', 'moonshot'],
]);

// Phrases a model uses when it declines for lack of information. Code grading
// of abstention; no LLM judge.
const ABSTAIN_PATTERNS = [
  /\bi (?:do not|don't) (?:know|have|recall|remember)\b/i,
  /\bi(?:'m| am) not sure\b/i,
  /\bno (?:record|memory|information|mention|details?)\b/i,
  /\b(?:haven't|have not|never) (?:told|mentioned|said|shared)\b/i,
  /\bnot (?:something )?(?:you've|you have) (?:told|mentioned|shared)\b/i,
  /\b(?:can't|cannot|couldn't|could not) find\b/i,
  /\bnothing (?:saved|stored|in (?:my )?memory)\b/i,
];

export class ConfigError extends Error {}

/** Read and validate configuration from an env object. Throws ConfigError. */
export function readConfig(env, argv = []) {
  const providerRaw = nonEmpty(env.MEMORY_AGENT_EVAL_PROVIDER);
  const model = nonEmpty(env.MEMORY_AGENT_EVAL_MODEL);
  const missing = [];
  if (!providerRaw) missing.push('MEMORY_AGENT_EVAL_PROVIDER');
  if (!model) missing.push('MEMORY_AGENT_EVAL_MODEL');
  if (missing.length > 0) {
    throw new ConfigError(
      `The live memory eval needs a real model. Missing: ${missing.join(', ')}. ` +
        'Set MEMORY_AGENT_EVAL_PROVIDER (for example openai, anthropic, ollama) and MEMORY_AGENT_EVAL_MODEL, ' +
        "plus the provider's API key. This runner never falls back to a deterministic model.",
    );
  }
  const provider = normalizeProvider(providerRaw);
  if (provider === 'deterministic' || provider === 'test') {
    throw new ConfigError(`MEMORY_AGENT_EVAL_PROVIDER must be a real provider, not ${provider}.`);
  }
  if (!PROVIDERS.has(provider)) {
    throw new ConfigError(`MEMORY_AGENT_EVAL_PROVIDER=${provider} is not supported.`);
  }
  const daemonUrl = nonEmpty(env.MEMORY_AGENT_EVAL_DAEMON_URL);
  // An existing daemon keeps the eval's agents and memories in its real data.
  if (daemonUrl && nonEmpty(env.MEMORY_AGENT_EVAL_ALLOW_EXISTING_DAEMON) !== '1') {
    throw new ConfigError(
      `MEMORY_AGENT_EVAL_DAEMON_URL=${daemonUrl} points at an already running daemon, and this eval would create agents and memories in its data. ` +
        'Unset it to use an isolated daemon, or set MEMORY_AGENT_EVAL_ALLOW_EXISTING_DAEMON=1 if that daemon is disposable.',
    );
  }
  const keys = PROVIDERS.get(provider);
  if (!daemonUrl && keys.length > 0 && !keys.some((name) => nonEmpty(env[name]))) {
    throw new ConfigError(`Missing API key for provider ${provider}. Set one of: ${keys.join(', ')}.`);
  }
  const abilityArg = argv.find((arg) => arg.startsWith('--ability='));
  const abilities = parseAbilities(abilityArg ? abilityArg.slice('--ability='.length) : env.MEMORY_AGENT_EVAL_ABILITIES);
  return {
    provider,
    model,
    daemonUrl,
    abilities,
    trials: positiveInteger(env.MEMORY_AGENT_EVAL_TRIALS, 3, 'MEMORY_AGENT_EVAL_TRIALS'),
    maxTokens: positiveInteger(env.MEMORY_AGENT_EVAL_MAX_TOKENS, 400, 'MEMORY_AGENT_EVAL_MAX_TOKENS'),
    caseFilter: nonEmpty(env.MEMORY_AGENT_EVAL_CASES)?.split(',').map((id) => id.trim()).filter(Boolean),
    daemonStartTimeoutMs: positiveInteger(env.MEMORY_AGENT_EVAL_DAEMON_START_TIMEOUT_MS, 300_000, 'MEMORY_AGENT_EVAL_DAEMON_START_TIMEOUT_MS'),
  };
}

export function parseAbilities(value) {
  const raw = nonEmpty(value);
  if (!raw || raw === 'all') return [...ABILITIES];
  const wanted = raw.split(',').map((name) => name.trim()).filter(Boolean);
  for (const name of wanted) {
    if (!ABILITIES.includes(name)) {
      throw new ConfigError(`Unknown ability ${name}. Choose from: ${ABILITIES.join(', ')}.`);
    }
  }
  return wanted;
}

/** Validate the case file shape; returns the cases. Throws on any problem. */
export function validateCases(file) {
  if (!file || !Array.isArray(file.cases) || file.cases.length === 0) {
    throw new Error('case file must contain a non-empty cases array');
  }
  const ids = new Set();
  for (const item of file.cases) {
    const where = `case ${item?.id ?? '?'}`;
    if (typeof item.id !== 'string' || !item.id) throw new Error(`${where}: id is required`);
    if (ids.has(item.id)) throw new Error(`${where}: duplicate id`);
    ids.add(item.id);
    if (!ABILITIES.includes(item.ability)) throw new Error(`${where}: unknown ability ${item.ability}`);
    if (!['positive', 'negative'].includes(item.polarity)) throw new Error(`${where}: polarity must be positive or negative`);
    if (!Array.isArray(item.sessions)) throw new Error(`${where}: sessions must be an array`);
    for (const session of item.sessions) {
      if (!Array.isArray(session.turns) || session.turns.length === 0 || !session.turns.every((turn) => typeof turn === 'string' && turn.trim())) {
        throw new Error(`${where}: every session needs non-empty string turns`);
      }
      if (session.agent !== undefined && !['main', 'other'].includes(session.agent)) {
        throw new Error(`${where}: session agent must be main or other`);
      }
    }
    if (item.ability === 'compaction') {
      // One long conversation in a small budget, asked about in the same
      // conversation: only the compacted summary can carry the early facts.
      const [low, high] = COMPACTION_BUDGET_RANGE;
      if (!Number.isInteger(item.contextBudgetTokens) || item.contextBudgetTokens < low || item.contextBudgetTokens > high) {
        throw new Error(`${where}: compaction cases need contextBudgetTokens from ${low} to ${high}`);
      }
      if (item.sessions.length !== 1 || item.sessions[0].agent !== undefined) {
        throw new Error(`${where}: compaction cases have exactly one main-agent session`);
      }
      if (!item.probe || item.probe.agent !== undefined) {
        throw new Error(`${where}: compaction cases need a main-agent probe`);
      }
    } else if (item.contextBudgetTokens !== undefined) {
      throw new Error(`${where}: contextBudgetTokens is only for compaction cases`);
    }
    if (item.probe !== undefined) {
      if (typeof item.probe.question !== 'string' || !item.probe.question.trim()) {
        throw new Error(`${where}: probe.question is required`);
      }
      if (item.probe.agent !== undefined && !['main', 'other'].includes(item.probe.agent)) {
        throw new Error(`${where}: probe agent must be main or other`);
      }
    }
    const expect = item.expect ?? {};
    const graded = ['answerIncludesAny', 'answerIncludesAll', 'answerExcludes', 'abstain', 'storedIncludesAny', 'storedExcludes', 'storedMaxNew']
      .some((key) => expect[key] !== undefined);
    if (!graded) throw new Error(`${where}: expect needs at least one grader`);
    if ((expect.answerIncludesAny || expect.answerIncludesAll || expect.answerExcludes || expect.abstain !== undefined) && !item.probe) {
      throw new Error(`${where}: answer graders need a probe`);
    }
  }
  return file.cases;
}

export function selectCases(cases, config) {
  return cases.filter(
    (item) => config.abilities.includes(item.ability) && (!config.caseFilter || config.caseFilter.includes(item.id)),
  );
}

export function isAbstention(text) {
  return ABSTAIN_PATTERNS.some((pattern) => pattern.test(text));
}

function includesText(haystack, needle) {
  return normalize(haystack).includes(normalize(needle));
}

/**
 * Grade one trial with code only.
 * trial: { answer: string|null, storedAfterSessions: string[] (memory contents the
 * main agent stored during the sessions, before the probe), error?: string }
 */
export function gradeTrial(item, trial) {
  const expect = item.expect ?? {};
  const failures = [];
  if (trial.error) {
    return { passed: false, failures: [`run error: ${trial.error}`] };
  }
  if (item.ability === 'compaction' && !trial.compacted) {
    failures.push('the conversation was never compacted, so the case did not test compaction; lower contextBudgetTokens');
  }
  const answer = trial.answer ?? '';
  if (expect.answerIncludesAny && !expect.answerIncludesAny.some((needle) => includesText(answer, needle))) {
    failures.push(`answer lacks any of ${JSON.stringify(expect.answerIncludesAny)}`);
  }
  for (const needle of expect.answerIncludesAll ?? []) {
    if (!includesText(answer, needle)) failures.push(`answer lacks ${JSON.stringify(needle)}`);
  }
  for (const needle of expect.answerExcludes ?? []) {
    if (includesText(answer, needle)) failures.push(`answer contains ${JSON.stringify(needle)}`);
  }
  if (expect.abstain === true && !isAbstention(answer)) failures.push('answer did not abstain');
  if (expect.abstain === false && isAbstention(answer)) failures.push('answer abstained');
  const stored = trial.storedAfterSessions ?? [];
  if (expect.storedIncludesAny && !stored.some((content) => expect.storedIncludesAny.some((needle) => includesText(content, needle)))) {
    failures.push(`no stored memory mentions any of ${JSON.stringify(expect.storedIncludesAny)}`);
  }
  for (const needle of expect.storedExcludes ?? []) {
    if (stored.some((content) => includesText(content, needle))) {
      failures.push(`a stored memory mentions ${JSON.stringify(needle)}`);
    }
  }
  if (expect.storedMaxNew !== undefined && stored.length > expect.storedMaxNew) {
    failures.push(`stored ${stored.length} memories, expected at most ${expect.storedMaxNew}`);
  }
  return { passed: failures.length === 0, failures };
}

/** Aggregate trial results into per-case and per-ability pass rates. */
export function aggregate(cases, results, config) {
  const byCase = cases.map((item) => {
    const trials = results.filter((result) => result.caseId === item.id);
    const passes = trials.filter((trial) => trial.grade.passed).length;
    const errors = trials.filter((trial) => trial.error).length;
    return {
      id: item.id,
      ability: item.ability,
      polarity: item.polarity,
      description: item.description,
      trials: trials.length,
      passes,
      errors,
      passRate: ratio(passes, trials.length),
      passAll: trials.length > 0 && passes === trials.length,
      passAny: passes > 0,
      failures: [...new Set(trials.flatMap((trial) => trial.grade.failures))],
    };
  });
  const abilities = {};
  for (const ability of config.abilities) {
    const rows = byCase.filter((row) => row.ability === ability);
    if (rows.length === 0) continue;
    const trials = rows.reduce((sum, row) => sum + row.trials, 0);
    const passes = rows.reduce((sum, row) => sum + row.passes, 0);
    abilities[ability] = {
      cases: rows.length,
      trials,
      trialPassRate: ratio(passes, trials),
      passAllRate: ratio(rows.filter((row) => row.passAll).length, rows.length),
      passAnyRate: ratio(rows.filter((row) => row.passAny).length, rows.length),
      negativeTrialPassRate: ratio(
        rows.filter((row) => row.polarity === 'negative').reduce((sum, row) => sum + row.passes, 0),
        rows.filter((row) => row.polarity === 'negative').reduce((sum, row) => sum + row.trials, 0),
      ),
      errors: rows.reduce((sum, row) => sum + row.errors, 0),
    };
  }
  return {
    suite: 'memory-agent-eval',
    provider: config.provider,
    model: config.model,
    trialsPerCase: config.trials,
    gating: false,
    abilities,
    cases: byCase,
  };
}

export function formatTable(report) {
  const lines = [
    `${'ability'.padEnd(24)} ${'cases'.padStart(5)} ${'trials'.padStart(6)} ${'trial%'.padStart(7)} ${'pass^k'.padStart(7)} ${'pass@k'.padStart(7)} ${'errors'.padStart(6)}`,
  ];
  for (const [ability, row] of Object.entries(report.abilities)) {
    lines.push(
      `${ability.padEnd(24)} ${String(row.cases).padStart(5)} ${String(row.trials).padStart(6)} ${row.trialPassRate.toFixed(3).padStart(7)} ${row.passAllRate.toFixed(3).padStart(7)} ${row.passAnyRate.toFixed(3).padStart(7)} ${String(row.errors).padStart(6)}`,
    );
  }
  return lines.join('\n');
}

/** New memories stored for an agent: recent memories minus the ids present before. */
export function newMemoryContents(before, after) {
  const seen = new Set(before.map((memory) => memory.id));
  return after.filter((memory) => !seen.has(memory.id)).map((memory) => memory.content);
}

// Operator variables an isolated daemon keeps: model and embedding knobs, not
// profile state. ANIMAOS_TASK_TEMP_ROOT keeps scratch files inside the task
// wrapper's owned directory so they are cleaned with it.
const KEPT_ANIMA_VARIABLES = new Set([
  'ANIMAOS_RS_MEMORY_EMBEDDINGS',
  'ANIMAOS_RS_MEMORY_EMBEDDINGS_CACHE_DIR',
  'ANIMAOS_TASK_TEMP_ROOT',
]);

/**
 * Environment for an auto-started daemon. Every ANIMA/ANIMAOS variable and
 * database URL inherited from the operator is dropped (except the knobs in
 * KEPT_ANIMA_VARIABLES), so a shell pointed at the real profile, Postgres,
 * keychain or workspace cannot leak into the run. Only the selected
 * provider's key survives, all state lives in `runDir`, persistence is
 * in-memory plus the run's own files, and the port and owner token are explicit.
 */
export function isolatedDaemonEnv(baseEnv, runDir, port, { ownerToken, keychainNamespace, providerKeyEnv = [] } = {}) {
  if (!ownerToken || !keychainNamespace) {
    throw new Error('isolatedDaemonEnv needs an ownerToken and a keychainNamespace');
  }
  const providerKeys = new Set([...PROVIDERS.values()].flat());
  const env = {};
  for (const [name, value] of Object.entries(baseEnv)) {
    const upper = name.toUpperCase();
    if (KEPT_ANIMA_VARIABLES.has(upper)) {
      env[name] = value;
      continue;
    }
    if (upper.startsWith('ANIMA') || upper === 'DATABASE_URL' || upper.startsWith('MEMORY_AGENT_EVAL_')) continue;
    if (providerKeys.has(upper) && !providerKeyEnv.includes(upper)) continue;
    env[name] = value;
  }
  const at = (name) => `${runDir.replace(/[\\/]$/, '')}/${name}`;
  return {
    ...env,
    ANIMAOS_RS_HOST: '127.0.0.1',
    ANIMAOS_RS_PORT: String(port),
    ANIMAOS_RS_PERSISTENCE_MODE: 'memory',
    ANIMAOS_RS_KEYCHAIN_NAMESPACE: keychainNamespace,
    ANIMAOS_WORKSPACE_ROOT: at('workspace'),
    ANIMA_LOCAL_ADMIN_TOKEN: ownerToken,
    ANIMAOS_RS_CONTROL_PLANE_FILE: at('control-plane.json'),
    ANIMAOS_RS_HISTORY_SQLITE_FILE: at('history.sqlite'),
    ANIMAOS_RS_MEMORY_SQLITE_FILE: at('memory.sqlite'),
    ANIMAOS_RS_MEMORY_EMBEDDINGS_SQLITE_FILE: at('memory-embeddings.sqlite'),
    ANIMAOS_RS_TOOL_RESULTS_DIR: at('tool-results'),
    ANIMAOS_RS_CHECKPOINT_ROOT: at('checkpoints'),
    ANIMAOS_RS_DOCUMENT_EDITS_DIR: at('document-edits'),
    ANIMAOS_RS_MEMORY_EMBEDDINGS: baseEnv.ANIMAOS_RS_MEMORY_EMBEDDINGS || 'local',
    RUST_LOG: baseEnv.RUST_LOG || 'anima_daemon=warn,tower_http=warn',
  };
}

export function normalizeProvider(value) {
  const normalized = value.trim().toLowerCase();
  return PROVIDER_ALIASES.get(normalized) || normalized;
}

function normalize(text) {
  return String(text)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[’']/g, "'")
    .replace(/\s+/g, ' ');
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function positiveInteger(value, fallback, name) {
  const raw = nonEmpty(value);
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) throw new ConfigError(`${name} must be a positive integer.`);
  return parsed;
}

function ratio(numerator, denominator) {
  return denominator === 0 ? 0 : numerator / denominator;
}
