// Argument matching after normalisation, in the spirit of BFCL's AST checker:
// strings compare case- and whitespace-insensitively with light punctuation
// stripping, numbers compare by value (5 == 5.0 == "5"), a parameter can list
// several acceptable values, optional parameters may be omitted, and object
// key order never matters. Dates and times compare by meaning, not spelling.

const STRIP = /[,./\-_*^'"`!?;:()]/g;
const EPSILON = 1e-9;
const MATCHERS = new Set(['equals', 'exactText', 'any', 'absent', 'oneOf', 'number', 'date', 'dateTime', 'minutes', 'contains', 'containsAll', 'regex', 'unordered']);

export function normalizeString(value) {
  return String(value).normalize('NFKC').toLowerCase().replace(STRIP, ' ').replace(/\s+/g, ' ').trim();
}

export function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '') {
    const cleaned = value.trim().replace(/,/g, '');
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

export function toBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'true' || text === 'yes') return true;
    if (text === 'false' || text === 'no') return false;
  }
  return undefined;
}

/** A calendar date as YYYY-MM-DD, from ISO dates, ISO date-times or Date-parsable text. */
export function toDate(value) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const text = value.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return undefined;
  const pad = (n) => String(n).padStart(2, '0');
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`;
}

/**
 * Wall-clock local date-time as "YYYY-MM-DDTHH:MM", ignoring seconds and any
 * offset; and the absolute instant when an offset or Z is present.
 */
export function toDateTime(value) {
  if (typeof value !== 'string') return undefined;
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(value.trim());
  if (!match) return undefined;
  const wall = `${match[1]}T${match[2]}:${match[3]}`;
  const instant = match[4] ? Date.parse(value.trim().replace(' ', 'T')) : undefined;
  return { wall, instant: Number.isNaN(instant) ? undefined : instant };
}

/**
 * Durations in minutes from numbers (taken as `unit`) or text such as
 * "90 minutes", "1.5 hours", "1h30m", "PT1H30M".
 */
export function toMinutes(value, unit = 'minutes') {
  const scale = { seconds: 1 / 60, minutes: 1, hours: 60, days: 1440 };
  const number = toNumber(value);
  if (number !== undefined) return number * (scale[unit] ?? 1);
  if (typeof value !== 'string') return undefined;
  const text = value.trim().toLowerCase();
  const iso = /^p(?:(\d+(?:\.\d+)?)d)?(?:t(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?)?$/.exec(text);
  if (iso && text !== 'p' && text !== 'pt') {
    return Number(iso[1] ?? 0) * 1440 + Number(iso[2] ?? 0) * 60 + Number(iso[3] ?? 0) + Number(iso[4] ?? 0) / 60;
  }
  let total = 0;
  let matched = false;
  for (const [, amount, word] of text.matchAll(/(\d+(?:\.\d+)?)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])/g)) {
    matched = true;
    const n = Number(amount);
    if (/^d/.test(word)) total += n * 1440;
    else if (/^h/.test(word)) total += n * 60;
    else if (/^m/.test(word)) total += n;
    else total += n / 60;
  }
  return matched ? total : undefined;
}

function deepEqualNormalized(actual, expected) {
  if (expected === null || actual === null) return actual === expected;
  if (typeof expected === 'string') {
    return typeof actual === 'string' || typeof actual === 'number'
      ? normalizeString(actual) === normalizeString(expected)
      : false;
  }
  if (typeof expected === 'number') {
    const number = toNumber(actual);
    return number !== undefined && Math.abs(number - expected) < 1e-9;
  }
  if (typeof expected === 'boolean') return toBoolean(actual) === expected;
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((item, i) => deepEqualNormalized(actual[i], item));
  }
  if (typeof expected === 'object') {
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false;
    const keys = Object.keys(expected);
    return keys.length === Object.keys(actual).length && keys.every((key) => deepEqualNormalized(actual[key], expected[key]));
  }
  return false;
}

/**
 * A matcher is either a literal (compared after normalisation) or one object
 * with exactly one of these keys, optionally with "optional": true:
 *   equals, exactText (no normalization), oneOf, number {value, tolerance}, date, dateTime {wall | instant, toleranceMinutes},
 *   minutes {value, unit, tolerance}, contains, containsAll, regex, unordered, any, absent.
 */
export function matchValue(actual, matcher) {
  if (matcher === null || typeof matcher !== 'object' || Array.isArray(matcher)) {
    return deepEqualNormalized(actual, matcher)
      ? ok()
      : fail(`expected ${JSON.stringify(matcher)}, got ${JSON.stringify(actual)}`);
  }
  const kind = Object.keys(matcher).filter((key) => key !== 'optional');
  if (kind.length !== 1 || !MATCHERS.has(kind[0])) {
    // Not a matcher: a literal object compared key by key.
    return deepEqualNormalized(actual, matcher)
      ? ok()
      : fail(`expected ${JSON.stringify(matcher)}, got ${JSON.stringify(actual)}`);
  }
  const [key] = kind;
  const spec = matcher[key];
  switch (key) {
    case 'equals':
      return matchValue(actual, spec);
    case 'exactText':
      return typeof spec === 'string' && actual === spec
        ? ok()
        : fail(`expected exact text ${JSON.stringify(spec)}, got ${JSON.stringify(actual)}`);
    case 'any':
      return actual === undefined ? fail('expected a value') : ok();
    case 'absent':
      return actual === undefined ? ok() : fail(`expected no value, got ${JSON.stringify(actual)}`);
    case 'oneOf':
      return spec.some((option) => matchValue(actual, option).pass)
        ? ok()
        : fail(`expected one of ${JSON.stringify(spec)}, got ${JSON.stringify(actual)}`);
    case 'number': {
      const number = toNumber(actual);
      const tolerance = spec.tolerance ?? 1e-9;
      return number !== undefined && Math.abs(number - spec.value) <= tolerance + EPSILON
        ? ok()
        : fail(`expected number ${spec.value}±${tolerance}, got ${JSON.stringify(actual)}`);
    }
    case 'date':
      return toDate(actual) === spec ? ok() : fail(`expected date ${spec}, got ${JSON.stringify(actual)}`);
    case 'dateTime': {
      const parsed = toDateTime(actual);
      if (!parsed) return fail(`expected a date-time, got ${JSON.stringify(actual)}`);
      const tolerance = (spec.toleranceMinutes ?? 0) * 60_000;
      if (spec.instant !== undefined) {
        const expected = Date.parse(spec.instant);
        return parsed.instant !== undefined && Math.abs(parsed.instant - expected) <= tolerance
          ? ok()
          : fail(`expected instant ${spec.instant}, got ${JSON.stringify(actual)}`);
      }
      const wall = Date.parse(`${parsed.wall}:00Z`);
      const expected = Date.parse(`${spec.wall}:00Z`);
      return Math.abs(wall - expected) <= tolerance
        ? ok()
        : fail(`expected local time ${spec.wall}, got ${JSON.stringify(actual)}`);
    }
    case 'minutes': {
      const minutes = toMinutes(actual, spec.unit);
      const tolerance = spec.tolerance ?? 1e-9;
      return minutes !== undefined && Math.abs(minutes - spec.value) <= tolerance + EPSILON
        ? ok()
        : fail(`expected ${spec.value} minutes, got ${JSON.stringify(actual)}`);
    }
    case 'contains':
      return typeof actual === 'string' && normalizeString(actual).includes(normalizeString(spec))
        ? ok()
        : fail(`expected text containing ${JSON.stringify(spec)}, got ${JSON.stringify(actual)}`);
    case 'containsAll':
      return typeof actual === 'string' && spec.every((part) => normalizeString(actual).includes(normalizeString(part)))
        ? ok()
        : fail(`expected text containing all of ${JSON.stringify(spec)}, got ${JSON.stringify(actual)}`);
    case 'regex':
      return typeof actual === 'string' && new RegExp(spec, 'i').test(actual)
        ? ok()
        : fail(`expected text matching /${spec}/i, got ${JSON.stringify(actual)}`);
    case 'unordered': {
      if (!Array.isArray(actual) || actual.length !== spec.length) {
        return fail(`expected ${spec.length} items in any order, got ${JSON.stringify(actual)}`);
      }
      const remaining = [...actual];
      for (const item of spec) {
        const index = remaining.findIndex((candidate) => matchValue(candidate, item).pass);
        if (index < 0) return fail(`missing item ${JSON.stringify(item)} in ${JSON.stringify(actual)}`);
        remaining.splice(index, 1);
      }
      return ok();
    }
    default:
      return fail(`unknown matcher ${key}`);
  }
}

/**
 * Matches a call's argument object. Every listed parameter must match (an
 * omitted one passes only when its matcher is optional or `absent`). Extra
 * arguments fail when `allowExtra` is false.
 */
export function matchArguments(actual, expected = {}, { allowExtra = true } = {}) {
  if (actual === null || actual === undefined) {
    return fail('arguments unavailable (truncated or unparsable); inconclusive', { inconclusive: true });
  }
  if (typeof actual !== 'object' || Array.isArray(actual)) return fail('arguments are not an object');
  const problems = [];
  for (const [key, matcher] of Object.entries(expected)) {
    const value = actual[key];
    const optional = matcher && typeof matcher === 'object' && !Array.isArray(matcher) && matcher.optional === true;
    if (value === undefined && optional) continue;
    if (value === undefined && !(matcher && typeof matcher === 'object' && 'absent' in matcher)) {
      problems.push(`missing ${key}`);
      continue;
    }
    const result = matchValue(value, matcher);
    if (!result.pass) problems.push(`${key}: ${result.reason}`);
  }
  if (!allowExtra) {
    for (const key of Object.keys(actual)) {
      if (!(key in expected)) problems.push(`unexpected argument ${key}`);
    }
  }
  return problems.length ? fail(problems.join('; ')) : ok();
}

function ok() {
  return { pass: true, reason: 'ok' };
}

function fail(reason, extra = {}) {
  return { pass: false, reason, ...extra };
}
