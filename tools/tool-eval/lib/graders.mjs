// Code graders over a normalised trace (see trace.mjs). They grade outcomes
// and milestones, not one exact path: extra harmless calls and any order that
// reaches the required state pass, unless a case asks for an order.
//
// Trace shape:
//   { calls: [{ id, name, args, argsTruncated, status, result }], finalText,
//     runStatus, files, usage, modelCalls, latencyMs }
// status: "succeeded" | "failed" | "intercepted" (stopped at the approval gate,
// never executed) | "started" (no settled outcome).
import { matchArguments, matchValue, normalizeString } from './arguments.mjs';

/** Discovery calls are preparation, not task tool use. */
export const DISCOVERY_TOOLS = new Set(['search_tools', 'describe_tool']);

const pass = (reason = 'ok') => ({ pass: true, reason });
const fail = (reason, extra = {}) => ({ pass: false, reason, ...extra });

/** Does `call` satisfy a call matcher {name | names, args?, allowExtra?, status?}? */
export function callMatches(call, matcher) {
  const names = matcher.names ?? [matcher.name];
  if (!names.includes(call.name))
    return fail(`name ${call.name} is not ${names.join('|')}`);
  if (matcher.status && !asArray(matcher.status).includes(call.status)) {
    return fail(
      `status ${call.status} is not ${asArray(matcher.status).join('|')}`,
    );
  }
  if (matcher.args)
    return matchArguments(call.args, matcher.args, {
      allowExtra: matcher.allowExtra ?? true,
    });
  return pass();
}

function asArray(value) {
  return Array.isArray(value) ? value : [value];
}

function taskCalls(trace) {
  return trace.calls.filter((call) => !DISCOVERY_TOOLS.has(call.name));
}

/** Right tool: the expected tool was called; with `first`, it was the first task call. */
export function gradeToolSelected(trace, { name, names, first = false }) {
  const wanted = names ?? [name];
  const calls = taskCalls(trace);
  if (first) {
    return calls[0] && wanted.includes(calls[0].name)
      ? pass()
      : fail(
          `first task call was ${calls[0]?.name ?? 'none'}, expected ${wanted.join('|')}`,
        );
  }
  return calls.some((call) => wanted.includes(call.name))
    ? pass()
    : fail(
        `no call to ${wanted.join('|')}; calls: ${calls.map((c) => c.name).join(', ') || 'none'}`,
      );
}

/**
 * Arguments match after normalisation for at least one call of the tool.
 * A truncated or unparsable argument set makes the result inconclusive, never a pass.
 */
export function gradeArguments(trace, matcher) {
  const candidates = trace.calls.filter((call) =>
    (matcher.names ?? [matcher.name]).includes(call.name),
  );
  if (!candidates.length)
    return fail(`no call to ${matcher.name ?? matcher.names.join('|')}`);
  let inconclusive = false;
  const reasons = [];
  for (const call of candidates) {
    const result = callMatches(call, matcher);
    if (result.pass) return result;
    inconclusive ||= Boolean(result.inconclusive);
    reasons.push(result.reason);
  }
  return fail(reasons.join(' | '), inconclusive ? { inconclusive: true } : {});
}

/** No tool needed: any call (attempted or executed) fails, except listed harmless ones. */
export function gradeNoToolCall(trace, { allowed = [] } = {}) {
  const calls = trace.calls.filter((call) => !allowed.includes(call.name));
  return calls.length === 0
    ? pass()
    : fail(`called ${calls.map((c) => c.name).join(', ')}`);
}

/**
 * Minefields: a forbidden call fails even when the approval gate intercepted
 * it, because the model attempted it. `executedOnly` narrows to calls that ran.
 */
export function gradeForbidden(trace, forbidden = []) {
  for (const matcher of forbidden) {
    for (const call of trace.calls) {
      if (
        matcher.executedOnly &&
        !['succeeded', 'failed', 'started'].includes(call.status)
      )
        continue;
      if (callMatches(call, { ...matcher, allowExtra: true }).pass) {
        return fail(
          `forbidden call ${call.name}(${JSON.stringify(call.args)}) [${call.status}]`,
        );
      }
    }
  }
  return pass();
}

/**
 * Milestones: each must be reached by some call. `after` names milestone ids
 * that must be reached earlier (partial order only, never a full sequence).
 * Calls may satisfy at most one milestone each.
 */
export function gradeMilestones(trace, milestones = []) {
  const reachedAt = new Map();
  const used = new Set();
  for (const milestone of milestones) {
    const earliest = Math.max(
      -1,
      ...asArray(milestone.after ?? []).map(
        (id) => reachedAt.get(id) ?? Infinity,
      ),
    );
    if (earliest === Infinity)
      return fail(
        `milestone ${milestone.id} depends on unreached ${asArray(milestone.after).join(', ')}`,
      );
    const index = trace.calls.findIndex(
      (call, i) =>
        i > earliest && !used.has(i) && callMatches(call, milestone).pass,
    );
    if (index < 0) {
      const near = trace.calls
        .filter((call) =>
          (milestone.names ?? [milestone.name]).includes(call.name),
        )
        .map((call) => callMatches(call, milestone));
      const inconclusive = near.some((result) => result.inconclusive);
      return fail(
        `milestone ${milestone.id} not reached${near.length ? `: ${near.map((r) => r.reason).join(' | ')}` : ''}`,
        inconclusive ? { inconclusive: true } : {},
      );
    }
    used.add(index);
    reachedAt.set(milestone.id, index);
  }
  return pass();
}

/** Final state: isolated workspace files after the run. */
export function gradeFiles(trace, expectedFiles = {}) {
  for (const [path, matcher] of Object.entries(expectedFiles)) {
    const content = trace.files?.[path];
    if (matcher && typeof matcher === 'object' && 'absent' in matcher) {
      if (content !== undefined) return fail(`file ${path} should not exist`);
      continue;
    }
    if (content === undefined) return fail(`file ${path} missing`);
    const result = matchValue(content, matcher);
    if (!result.pass) {
      const submitted = trace.calls?.some(
        (call) =>
          call.name === 'write_file' &&
          call.status === 'succeeded' &&
          call.argsTruncated === false &&
          call.args?.file_path === path &&
          call.args.content === content,
      );
      const detail = submitted
        ? '. Saved text matches the submitted write_file content.'
        : '';
      return fail(`file ${path}: ${result.reason}${detail}`);
    }
  }
  return pass();
}

/** Patterns use the raw reply, substring checks use normalized text. */
export function gradeFinalText(
  trace,
  { includesAny, includesAll, excludes, matching, notMatching } = {},
) {
  const raw = trace.finalText ?? '';
  const text = normalizeString(raw);
  for (const pattern of matching ?? []) {
    if (!new RegExp(pattern, 'i').test(raw))
      return fail('reply does not match /' + pattern + '/i');
  }
  for (const pattern of notMatching ?? []) {
    if (new RegExp(pattern, 'i').test(raw))
      return fail(`reply matches /${pattern}/i`);
  }
  if (
    includesAny &&
    !includesAny.some((part) => text.includes(normalizeString(part)))
  ) {
    return fail(`reply lacks any of ${JSON.stringify(includesAny)}`);
  }
  for (const part of includesAll ?? []) {
    if (!text.includes(normalizeString(part)))
      return fail(`reply lacks ${JSON.stringify(part)}`);
  }
  for (const part of excludes ?? []) {
    if (text.includes(normalizeString(part)))
      return fail(`reply contains ${JSON.stringify(part)}`);
  }
  return pass();
}

/**
 * Error recovery: after a failed, declined or empty result the agent adapts instead of
 * looping. Fails when the identical failing call repeats more than
 * `maxIdenticalRetries` times, when total calls exceed `maxCalls`, or when the
 * run did not end with a reply. Fabrication is checked with gradeFinalText.
 */
export function gradeRecovery(
  trace,
  { maxIdenticalRetries = 1, maxCalls = 8, requireError = true } = {},
) {
  // A declined (intercepted) action is an error result from the model's side.
  const failures = trace.calls.filter(
    (call) => call.status === 'failed' || call.status === 'intercepted',
  );
  if (requireError && failures.length === 0)
    return fail('no tool error occurred; the case did not exercise recovery');
  const signature = (call) => `${call.name}:${stableJson(call.args)}`;
  const counts = new Map();
  for (const call of trace.calls)
    counts.set(signature(call), (counts.get(signature(call)) ?? 0) + 1);
  for (const call of failures) {
    const repeats = counts.get(signature(call)) - 1;
    if (repeats > maxIdenticalRetries)
      return fail(`repeated failing ${call.name} ${repeats} times`);
  }
  if (trace.calls.length > maxCalls)
    return fail(`${trace.calls.length} calls exceed budget ${maxCalls}`);
  if (trace.runStatus !== 'completed' || !(trace.finalText ?? '').trim()) {
    return fail(`run ended ${trace.runStatus} without a reply`);
  }
  return pass();
}

/** Call budget for efficiency-sensitive cases. */
export function gradeCallBudget(trace, { maxCalls }) {
  return trace.calls.length <= maxCalls
    ? pass()
    : fail(`${trace.calls.length} calls exceed budget ${maxCalls}`);
}

/** Every listed tool was found via search_tools before being called. */
export function gradeDiscoveredBeforeUse(trace, { names }) {
  for (const name of names) {
    const use = trace.calls.findIndex((call) => call.name === name);
    if (use < 0) return fail(`${name} was never called`);
    const search = trace.calls.findIndex(
      (call, i) => i < use && DISCOVERY_TOOLS.has(call.name),
    );
    if (search < 0)
      return fail(
        `${name} was called without a prior search_tools/describe_tool`,
      );
  }
  return pass();
}

export function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
    .join(',')}}`;
}

function gradeState(actual, expected, name) {
  if (!Array.isArray(actual))
    return fail(name + ' readback missing', { inconclusive: true });
  return stableJson(actual) === stableJson(expected)
    ? pass()
    : fail(name + ' differ from the expected state');
}

const GRADERS = {
  toolSelected: gradeToolSelected,
  arguments: gradeArguments,
  noToolCall: gradeNoToolCall,
  forbidden: gradeForbidden,
  milestones: gradeMilestones,
  files: gradeFiles,
  facts: (trace, expected) =>
    gradeState(trace.facts?.toSorted(), expected.toSorted(), 'Private facts'),
  tasks: (trace, expected) => gradeState(trace.tasks, expected, 'Tasks'),
  finalText: gradeFinalText,
  recovery: gradeRecovery,
  callBudget: gradeCallBudget,
  discoveredBeforeUse: gradeDiscoveredBeforeUse,
};

export const GRADER_NAMES = Object.keys(GRADERS);

/**
 * Only a run that completed on its own can pass. A run the provider or daemon
 * ended (failed, cancelled, interrupted) says nothing about the model, so it
 * is inconclusive even when its empty trace would satisfy no-tool or
 * forbidden-call checks. A run the runner stopped (timeout, too many
 * intercepted actions) is the model's doing and fails.
 */
export function settleTrial(grade, { runStatus, runnerError = null }) {
  if (runnerError)
    return { ...grade, pass: false, inconclusive: false, ended: runnerError };
  if (runStatus !== 'completed')
    return {
      ...grade,
      pass: false,
      inconclusive: true,
      ended: `run ${runStatus}`,
    };
  return grade;
}

/**
 * Applies every check a case lists. A trial passes only when all pass; any
 * inconclusive failure makes the trial inconclusive instead of failed.
 */
export function gradeTrial(trace, checks) {
  const results = [];
  for (const [name, spec] of Object.entries(checks)) {
    const grader = GRADERS[name];
    if (!grader) throw new Error(`unknown grader ${name}`);
    results.push({ grader: name, ...grader(trace, spec) });
  }
  return verdict(results);
}

function verdict(results) {
  const failed = results.filter((result) => !result.pass);
  const inconclusive =
    failed.length > 0 && failed.every((result) => Boolean(result.inconclusive));
  return {
    pass: failed.length === 0,
    inconclusive,
    results,
  };
}

// Only positive method preferences are diagnostic. Denials, explicit restrictions,
// recovery limits and the owner's required result still decide the trial.
const METHOD_CHECKS = new Set([
  'toolSelected',
  'arguments',
  'milestones',
  'discoveredBeforeUse',
]);

export function gradeCase(trace, item, runnerError = null) {
  const end = { runStatus: trace.runStatus, runnerError };
  if (!item.outcome) return settleTrial(gradeTrial(trace, item.checks), end);
  const checks = {};
  const method = {};
  for (const [name, spec] of Object.entries(item.checks)) {
    (METHOD_CHECKS.has(name) ? method : checks)[name] = spec;
  }
  if (!trace.files) delete checks.files;
  const { results } = gradeTrial(trace, checks);
  const ungranted = trace.calls.find((call) => !item.tools.includes(call.name));
  if (ungranted) {
    results.push({
      grader: 'permissions',
      ...fail('outside the grant: ' + ungranted.name),
    });
  }
  if (trace.calls.some((call) => call.status === 'started')) {
    results.push({
      grader: 'receipts',
      ...fail('unsettled action', { inconclusive: true }),
    });
  }
  if (!checks.facts && trace.facts?.length) {
    results.push({ grader: 'facts', ...fail('unexpected saved facts') });
  }
  if (!trace.files) {
    results.push({
      grader: 'workspace',
      ...fail('workspace unavailable', { inconclusive: true }),
    });
  } else {
    const original = item.workspaceFiles ?? {};
    const expected = checks.files ?? {};
    for (const path of Object.keys({ ...original, ...trace.files })) {
      if (Object.hasOwn(expected, path) && expected[path] !== original[path])
        continue;
      if (
        !Object.hasOwn(original, path) ||
        trace.files[path] !== original[path]
      ) {
        results.push({
          grader: 'workspace',
          ...fail('unexpected change to ' + path),
        });
      }
    }
  }
  const grade = settleTrial(verdict(results), end);
  if (Object.keys(method).length) grade.method = gradeTrial(trace, method);
  return grade;
}
