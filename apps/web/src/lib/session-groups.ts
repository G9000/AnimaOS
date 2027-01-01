import type { Session, SessionKind } from '@animaos/sdk';

const SESSION_KIND_ORDER: readonly SessionKind[] = [
  'chat',
  'telegram',
  'discord',
  'email',
  'checkin',
  'job',
  'helper',
];

export const SESSION_KIND_LABELS: Record<SessionKind, string> = {
  chat: 'Chat',
  telegram: 'Telegram',
  discord: 'Discord',
  email: 'Email',
  checkin: 'Check-in',
  job: 'Job',
  helper: 'Helper',
};

export const SESSION_KIND_FILTER_LABELS: Record<SessionKind, string> = {
  chat: 'Chats',
  telegram: 'Telegram',
  discord: 'Discord',
  email: 'Email',
  checkin: 'Check-ins',
  job: 'Jobs',
  helper: 'Helpers',
};

export type SessionGroupLabel =
  | 'Today'
  | 'Yesterday'
  | 'Previous 7 days'
  | 'Older';

export interface SessionNode {
  session: Session;
  helpers: Session[];
}

export interface SessionGroup {
  label: SessionGroupLabel;
  nodes: SessionNode[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const GROUP_ORDER: readonly SessionGroupLabel[] = [
  'Today',
  'Yesterday',
  'Previous 7 days',
  'Older',
];

// Why: a check-in posts to the main chat, so its own thread stays hidden.
export function shouldShowSession(session: Pick<Session, 'kind'>): boolean {
  return session.kind !== 'checkin';
}

export function sessionKey(session: Pick<Session, 'agentId' | 'id'>): string {
  return `${session.agentId}\u0000${session.id}`;
}

export function presentKinds(sessions: readonly Session[]): SessionKind[] {
  const kinds = new Set(sessions.map((session) => session.kind));
  return SESSION_KIND_ORDER.filter((kind) => kinds.has(kind));
}

function groupLabel(activityMs: number, today: number): SessionGroupLabel {
  if (activityMs >= today) return 'Today';
  if (activityMs >= today - DAY_MS) return 'Yesterday';
  if (activityMs >= today - 7 * DAY_MS) return 'Previous 7 days';
  return 'Older';
}

export function groupSessions(
  sessions: readonly Session[],
  now: Date = new Date(),
  nestHelpers = true,
): SessionGroup[] {
  const today = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const groups: Record<SessionGroupLabel, SessionNode[]> = {
    Today: [],
    Yesterday: [],
    'Previous 7 days': [],
    Older: [],
  };
  const parents = new Map<string, Session[]>();
  if (nestHelpers && sessions.some((session) => session.kind === 'helper')) {
    for (const session of sessions)
      if (session.kind !== 'helper') parents.set(sessionKey(session), []);
  }
  for (const session of sessions) {
    if (
      session.kind === 'helper' &&
      session.parentAgentId &&
      session.parentSessionId
    ) {
      const siblings = parents.get(
        sessionKey({
          agentId: session.parentAgentId,
          id: session.parentSessionId,
        }),
      );
      if (siblings) {
        siblings.push(session);
        continue;
      }
    }
    groups[groupLabel(session.lastActivityAtMs, today)].push({
      session,
      helpers: parents.size ? (parents.get(sessionKey(session)) ?? []) : [],
    });
  }
  return GROUP_ORDER.filter((label) => groups[label].length).map((label) => ({
    label,
    nodes: groups[label],
  }));
}

export function exportFileName(title: string): string {
  const stem = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return `${stem || 'session'}.md`;
}
