import type { Automation, AutomationRun } from '@animaos/sdk';

export function automationFixture(
  id: string,
  overrides: Partial<Automation> = {},
): Automation {
  return {
    id,
    agentId: 'agent-main',
    name: `Automation ${id}`,
    prompt: 'Check in',
    trigger: { type: 'interval', intervalMs: 1_800_000 },
    activeHours: null,
    enabled: true,
    target: { type: 'workspace' },
    nextDueAtMs: 10,
    lastFiredAtMs: null,
    doneAtMs: null,
    removesAtMs: null,
    lastOutcome: null,
    running: false,
    createdBy: { kind: 'owner' },
    preset: null,
    counters: { runs: 0, failures: 0, consecutiveFailures: 0 },
    importIdempotencyKey: null,
    createdAtMs: 1,
    updatedAtMs: 1,
    ...overrides,
  };
}

export function automationRunFixture(
  id: string,
  overrides: Partial<AutomationRun> = {},
): AutomationRun {
  return {
    id,
    scheduleId: 'schedule-1',
    agentId: 'agent-main',
    firedAtMs: 5,
    finishedAtMs: 9,
    outcome: 'spoke',
    runId: 'run_1',
    sessionId: 'schedule:schedule-1',
    errorCode: null,
    manual: false,
    ...overrides,
  };
}

export const privateChat = {
  target: {
    type: 'connector',
    connectorId: 'tg-1',
    recipient: {
      kind: 'private',
      chatId: '22',
      botId: '11',
      allowGroup: false,
    },
  },
  label: 'Telegram · @leo · Private · 22',
} as const;

export const teamChat = {
  target: {
    type: 'connector',
    connectorId: 'tg-team',
    recipient: { kind: 'group', chatId: '-99', botId: '12', allowGroup: true },
  },
  label: 'Telegram · Team · Group · -99',
} as const;

export const homeChannel = {
  target: {
    type: 'connector',
    connectorId: 'dc-1',
    recipient: {
      kind: 'discordChannel',
      chatId: '42',
      botId: '55',
      allowGroup: true,
    },
  },
  label: 'Discord · #home · Channel · 42',
} as const;
