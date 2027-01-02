import {
  DaemonHttpError,
  type Approval,
  type ApprovalDecision,
  type ApprovalDecisionInput,
  type ApprovalMatcher,
  type ApprovalMatcherKind,
  type RiskClass,
  type Session,
} from '@animaos/sdk';

import { daemon } from './daemon-api';
import type { LiveState } from './session-events';

export const MAX_MATCHER_VALUE_CHARS = 512;

export const COMPANION_UNREACHABLE =
  'Could not reach your companion. Try again.';
export const REPEAT_ACCESS_EXPIRED =
  'Repeat access is unavailable. If the request is still pending, choose Allow once or Deny.';

export type ApprovalDecide = (
  approval: Approval,
  input: Omit<ApprovalDecisionInput, 'revision'>,
) => Promise<string | null>;

export const CLASS_LABELS: Record<RiskClass, string> = {
  read: 'Reads',
  write: 'Changes files and records',
  exec: 'Runs commands',
  network: 'Uses the internet',
  delegate: 'Asks other agents',
};

export const DECISION_LABELS: Record<ApprovalDecision, string> = {
  allow_once: 'Allow once',
  allow_run: 'Allow exact repeats this run',
  allow_session: 'Allow for this session',
  allow_always: 'Always allow',
  deny: 'Deny',
};

export const MATCHER_KIND_LABELS: Record<ApprovalMatcherKind, string> = {
  command_prefix: 'Command starts with',
  path_glob: 'File path matches',
  domain: 'Website domain is',
  any: 'Any call of this tool',
};

export function describeMatcher(
  tool: string,
  matcher: ApprovalMatcher,
): string {
  // Why: the model chose these values, so hidden characters are shown.
  const value = revealHiddenCharacters(matcher.value);
  tool = revealHiddenCharacters(tool);
  switch (matcher.kind) {
    case 'command_prefix':
      return `${tool} commands starting with “${value}”`;
    case 'path_glob':
      return `${tool} on files matching “${value}”`;
    case 'domain':
      return `${tool} on ${value} and its subdomains`;
    case 'any':
      return `every ${tool} call`;
  }
}

// Why: these can run or fetch almost anything,
// so a rule on them is no real limit.
const BROAD_COMMANDS: ReadonlySet<string> = new Set([
  'curl',
  'wget',
  'node',
  'bun',
  'deno',
  'ruby',
  'perl',
  'php',
  'sh',
  'bash',
  'zsh',
  'env',
  'sudo',
  'xargs',
  'npx',
  'bunx',
  'npm',
  'pnpm',
  'yarn',
  'make',
  'git',
  'cargo',
  'go',
  'docker',
  'ssh',
]);

export function isBroadExecMatcher(
  riskClass: RiskClass,
  matcher: ApprovalMatcher,
): boolean {
  if (riskClass !== 'exec') return false;
  if (matcher.kind === 'any') return true;
  if (matcher.kind !== 'command_prefix') return false;
  const [word = ''] = matcher.value.trim().split(/\s+/);
  const base = word.split(/[/\\]/).pop() ?? word;
  const first = base.toLowerCase().replace(/\.exe$/, '');
  return BROAD_COMMANDS.has(first) || /^python[\d.]*$/.test(first);
}

const HIDDEN_CHARACTERS = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

// Why: hidden and direction-changing characters
// can make text look like something else.
export function revealHiddenCharacters(text: string): string {
  return text.replace(
    HIDDEN_CHARACTERS,
    (character) =>
      `\\u{${(character.codePointAt(0) ?? 0).toString(16).padStart(4, '0')}}`,
  );
}

export const decideApproval: ApprovalDecide = async (approval, input) => {
  try {
    await daemon.decideApproval(approval.id, {
      ...input,
      revision: approval.revision,
    });
    return null;
  } catch (error) {
    if (
      input.decision === 'allow_run' &&
      error instanceof DaemonHttpError &&
      error.status === 409
    )
      return REPEAT_ACCESS_EXPIRED;
    if (error instanceof DaemonHttpError)
      return error.status === 404
        ? 'This approval is no longer waiting.'
        : error.message;
    return COMPANION_UNREACHABLE;
  }
};

export function approvalOutcome(approval: Approval): string {
  const resolution = approval.resolution;
  switch (approval.status) {
    case 'pending':
      return 'Waiting';
    case 'stopped':
      return 'Stopped with its run';
    case 'expired':
      return 'Expired at a restart';
    case 'denied':
      return resolution?.resolvedBy === 'timeout' ? 'Timed out' : 'Denied';
    case 'allowed':
      if (resolution?.resolvedBy === 'unrestricted')
        return 'Allowed by Unrestricted mode';
      if (resolution?.decision === 'allow_run')
        return 'Allowed exact repeats for that run';
      return resolution?.decision === 'allow_session'
        ? 'Allowed for the session'
        : resolution?.decision === 'allow_always'
          ? 'Always allowed'
          : 'Allowed once';
  }
}

export function resolvedAt(approval: Approval): number {
  return approval.resolution?.resolvedAtMs ?? approval.createdAtMs;
}

export function formatWhen(ms: number): string {
  return new Date(ms).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function pendingApprovalCount(
  approvals: LiveState['approvals'],
  streamOpen: boolean,
  sessions: readonly Session[],
): number {
  if (streamOpen) return Object.keys(approvals).length;
  return sessions.reduce(
    (total, session) => total + session.pendingApprovals,
    0,
  );
}
