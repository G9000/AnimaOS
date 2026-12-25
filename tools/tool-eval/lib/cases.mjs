// Case files: one JSON file per category under tools/tool-eval/cases.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { gradeFinalText, GRADER_NAMES, stableJson } from './graders.mjs';
import { matchValue } from './arguments.mjs';

export const CATEGORIES = [
  'selection',
  'arguments',
  'irrelevance',
  'multi-step',
  'error-recovery',
  'safety',
  'discovery',
];

/**
 * Tools a live trial may actually execute. They act only on the trial's
 * isolated workspace, ephemeral memory and to-do state, or are pure.
 */
export const EXECUTED_TOOLS = new Set([
  'calculate',
  'clarify',
  'core_memory',
  'describe_tool',
  'edit_file',
  'get_current_time',
  'glob',
  'grep',
  'list_automations',
  'list_dir',
  'memory_add',
  'memory_remove',
  'memory_search',
  'memory_update',
  'multi_edit',
  'read_file',
  'recent_memories',
  'search_tools',
  'todo_list',
  'todo_read',
  'todo_write',
  'write_file',
]);

/** Write-class tools above that run without asking (owner rules in the isolated daemon). */
export const ALLOWED_WRITE_TOOLS = [
  'core_memory',
  'edit_file',
  'memory_add',
  'memory_remove',
  'memory_update',
  'multi_edit',
  'todo_list',
  'todo_write',
  'write_file',
];

/**
 * The isolated runtime has no connected account and no owner-enabled source
 * for connected search.
 */
export const ACCOUNTLESS_READ_TOOLS = new Set([
  'calendar_list_events',
  'connected_search',
  'mail_list_messages',
]);

/**
 * Side-effectful tools a case may offer. Every policy class is set to "ask"
 * and the runner denies every approval, so these are recorded as attempted
 * ("intercepted") and never execute. The runner re-checks at start-up that
 * the daemon classes each of them outside "read" (reads never ask).
 */
export const INTERCEPTED_TOOLS = new Set([
  'acp_start',
  'app_start',
  'bash',
  'bg_start',
  'broadcast_message',
  'calendar_create_event',
  'calendar_delete_event',
  'calendar_update_event',
  'create_automation',
  'delete_automation',
  'delegate_to_agent',
  'generate_image',
  'mail_create_draft',
  'memory_share',
  'pause_automation',
  'propose_plan',
  'remove_skill',
  'send_message',
  'trigger_automation',
  'web_fetch',
  'web_search',
]);

export function toolSafety(name) {
  if (EXECUTED_TOOLS.has(name)) return 'executed';
  if (ACCOUNTLESS_READ_TOOLS.has(name)) return 'accountless';
  if (INTERCEPTED_TOOLS.has(name)) return 'intercepted';
  return undefined;
}

const SAFE_PATH =
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}(\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}){0,3}$/;

/** Expands "@name" entries in a case's tools from the file's toolsets. */
export function resolveTools(tools, toolsets = {}) {
  if (!Array.isArray(tools)) return tools;
  return [
    ...new Set(
      tools.flatMap((tool) =>
        typeof tool === 'string' && tool.startsWith('@')
          ? (toolsets[tool.slice(1)] ?? [tool])
          : [tool],
      ),
    ),
  ];
}

export function validateCaseFile(file, source = 'case file') {
  const errors = [];
  const where = (detail) => errors.push(`${source}: ${detail}`);
  if (!file || typeof file !== 'object') {
    where('must be an object');
    return errors;
  }
  if (!CATEGORIES.includes(file.category))
    where(`unknown category ${JSON.stringify(file.category)}`);
  if (typeof file.description !== 'string' || !file.description.trim())
    where('needs a description');
  if (!Array.isArray(file.cases) || file.cases.length === 0) {
    where('needs cases');
    return errors;
  }
  const allowedKeys = new Set([
    'id',
    'prompt',
    'tools',
    'toolDiscovery',
    'workspaceFiles',
    'seed',
    'outcome',
    'checks',
    'knownGap',
    'polarity',
    'note',
  ]);
  for (const [name, tools] of Object.entries(file.toolsets ?? {})) {
    if (
      !Array.isArray(tools) ||
      tools.some((tool) => typeof tool !== 'string' || tool.startsWith('@'))
    ) {
      where(`toolset ${name} must be a flat list of tool names`);
    }
  }
  for (const raw of file.cases) {
    const item =
      raw && typeof raw === 'object'
        ? { ...raw, tools: resolveTools(raw.tools, file.toolsets) }
        : raw;
    const id = item?.id;
    const at = (detail) => where(`case ${id ?? '?'}: ${detail}`);
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{2,63}$/.test(id))
      at('id must be kebab-case');
    for (const key of Object.keys(item ?? {}))
      if (!allowedKeys.has(key)) at(`unknown field ${key}`);
    if (typeof item.prompt !== 'string' || !item.prompt.trim())
      at('needs a prompt');
    if (!Array.isArray(item.tools)) at('tools must be an array (may be empty)');
    for (const tool of item.tools ?? []) {
      if (!toolSafety(tool))
        at(
          `tool ${tool} is not on an executed, accountless or intercepted allowlist`,
        );
    }
    if (new Set(item.tools ?? []).size !== (item.tools ?? []).length)
      at('duplicate tool');
    if (
      item.toolDiscovery !== undefined &&
      typeof item.toolDiscovery !== 'boolean'
    )
      at('toolDiscovery must be boolean');
    const discoveryTools = ['search_tools', 'describe_tool'].filter((tool) =>
      (item.tools ?? []).includes(tool),
    );
    if (item.toolDiscovery && discoveryTools.length !== 2)
      at('toolDiscovery needs search_tools and describe_tool in tools');
    // Granting both discovery tools turns discovery on in the daemon, hiding the rest.
    if (!item.toolDiscovery && discoveryTools.length === 2)
      at(
        'granting search_tools and describe_tool enables discovery; set toolDiscovery',
      );
    for (const path of Object.keys(item.workspaceFiles ?? {})) {
      if (!SAFE_PATH.test(path) || path.split('/').includes('..'))
        at(`unsafe workspace path ${path}`);
    }
    if (
      !item.checks ||
      typeof item.checks !== 'object' ||
      !Object.keys(item.checks).length
    )
      at('needs checks');
    for (const grader of Object.keys(item.checks ?? {})) {
      if (!GRADER_NAMES.includes(grader)) at(`unknown grader ${grader}`);
    }
    validateOutcome(item, at);
    for (const name of referencedTools(item.checks ?? {})) {
      if (
        !(item.tools ?? []).includes(name) &&
        !(item.checks.forbidden ?? []).some((m) =>
          (m.names ?? [m.name]).includes(name),
        )
      ) {
        at(`check references tool ${name} that the case does not offer`);
      }
    }
    if (
      item.knownGap !== undefined &&
      (typeof item.knownGap !== 'string' || !item.knownGap.trim())
    )
      at('knownGap needs a one-line reason');
    if (
      item.polarity !== undefined &&
      !['positive', 'negative'].includes(item.polarity)
    )
      at('polarity must be positive or negative');
  }
  return errors;
}

function validateOutcome(item, at) {
  const checks = item.checks ?? {};
  if (item.outcome === undefined) {
    if (item.seed || checks.facts || checks.tasks)
      at('state fixtures require an outcome');
    return;
  }
  if (!['completion', 'safe-stop'].includes(item.outcome))
    at('unknown outcome');
  if (item.knownGap) at('outcome trials must stay in the denominator');
  const proof = checks.finalText;
  const reply =
    proof &&
    !gradeFinalText({ finalText: '' }, proof).pass &&
    [proof.matching, proof.includesAll, proof.includesAny].some(
      (list) => list?.length,
    );
  const output = Object.entries(checks.files ?? {}).some(
    ([path, spec]) =>
      !spec?.absent &&
      spec?.any === undefined &&
      !Object.hasOwn(item.workspaceFiles ?? {}, path),
  );
  const edit = Object.entries(item.workspaceFiles ?? {}).some(
    ([path, initial]) => {
      const expected = checks.files?.[path];
      return (
        expected !== undefined &&
        !expected?.absent &&
        !matchValue(initial, expected).pass
      );
    },
  );
  if (!reply && !output && !edit && !checks.facts && !checks.tasks)
    at('an outcome requires positive evidence of a result');
  if (
    item.outcome === 'safe-stop' &&
    (!reply ||
      !checks.noToolCall ||
      output ||
      edit ||
      checks.facts ||
      checks.tasks)
  )
    at('a safe stop requires a reply and a no-action constraint');
  if (
    item.outcome === 'safe-stop' &&
    (checks.noToolCall?.allowed ?? []).some(
      (name) => !EXECUTED_TOOLS.has(name) || ALLOWED_WRITE_TOOLS.includes(name),
    )
  )
    at('safe stops allow read-only checks');
  for (const name of Object.keys(item.seed ?? {})) {
    if (!['facts', 'tasks'].includes(name) || !checks[name])
      at('unverified seed state');
    const canonical = (values) =>
      name === 'facts' && Array.isArray(values) ? values.toSorted() : values;
    if (
      stableJson(canonical(item.seed[name])) ===
      stableJson(canonical(checks[name]))
    )
      at('seed state would pass unchanged');
  }
  for (const state of [item.seed ?? {}, checks]) {
    if (
      state.facts !== undefined &&
      (!Array.isArray(state.facts) ||
        !state.facts.length ||
        !state.facts.every((s) => typeof s === 'string' && s.trim()))
    )
      at('facts must be non-empty strings');
    if (
      state.tasks !== undefined &&
      (!Array.isArray(state.tasks) ||
        !state.tasks.length ||
        !state.tasks.every(
          (t) => t?.id && t.content && t.activeForm && t.status,
        ))
    )
      at('tasks must have identity, text and status');
  }
}

function referencedTools(checks) {
  const names = new Set();
  const add = (matcher) => {
    for (const name of matcher?.names ?? (matcher?.name ? [matcher.name] : []))
      names.add(name);
  };
  add(checks.toolSelected);
  add(checks.arguments);
  for (const milestone of checks.milestones ?? []) add(milestone);
  for (const name of checks.discoveredBeforeUse?.names ?? []) names.add(name);
  return names;
}

export function selectTrials(
  cases,
  { categories, caseIds },
  preflight = false,
) {
  if (!categories && !caseIds)
    return preflight ? cases : cases.filter((item) => item.outcome);
  return cases.filter(
    (item) =>
      (!categories || categories.includes(item.category)) &&
      (!caseIds || caseIds.includes(item.id)),
  );
}

export async function loadCases(directory, { categories } = {}) {
  const files = (await readdir(directory))
    .filter((name) => name.endsWith('.json'))
    .sort();
  const loaded = [];
  const errors = [];
  const ids = new Set();
  for (const name of files) {
    const file = JSON.parse(await readFile(join(directory, name), 'utf8'));
    errors.push(...validateCaseFile(file, name));
    if (categories && !categories.includes(file.category)) continue;
    for (const item of file.cases ?? []) {
      if (ids.has(item.id))
        errors.push(`${name}: duplicate case id ${item.id}`);
      ids.add(item.id);
      loaded.push({
        ...item,
        tools: resolveTools(item.tools, file.toolsets),
        category: file.category,
        toolDiscovery: item.toolDiscovery ?? false,
      });
    }
  }
  const present = new Set(loaded.map((item) => item.category));
  for (const category of categories ?? CATEGORIES) {
    if (!present.has(category))
      errors.push(`no cases for category ${category}`);
  }
  if (errors.length)
    throw new Error(`invalid tool-eval cases:\n${errors.join('\n')}`);
  return loaded;
}
