import { useMemo, type ReactNode } from 'react';
import type { MailDraft } from '@animaos/sdk';

import { useResource } from './useResource';
import { useMemory } from './useMemory';
import { connectorClient } from './useConnectorService';
import { readAppearancePreferences } from '../lib/appearance-preferences';
import { PERMISSION_MODES } from '../lib/agent-access';
import { daemon } from '../lib/daemon-api';
import type { SettingsPageId } from '../lib/settings-pages';
import { useNotificationPermission } from '../lib/system-notifications';
import type { AgentDetail } from '../lib/types';
import { formatCost } from '../lib/usage';
import { coreBlockLabel } from '../lib/memory';

const THEMES = {
  dark: 'Dark',
  light: 'Light',
  system: 'Matches your system',
} as const;
const MAIL = ['gmail', 'outlook', 'email'] as const;

async function readCost() {
  const now = new Date();
  const { totals } = await daemon.usageSummary({
    from: new Date(now.getFullYear(), now.getMonth(), 1).getTime(),
    to: now.getTime() + 1,
    tzOffsetMinutes: -now.getTimezoneOffset(),
  });
  return totals.costMicros;
}

async function countWorking(ids: readonly string[]) {
  const lists = await Promise.all(ids.map((id) => daemon.agentTasks(id)));
  return lists
    .flatMap((list) => list.tasks)
    .filter((task) => task.status === 'in_progress').length;
}

async function readServices(agentId: string) {
  const [mail, calendar] = await Promise.all([
    Promise.all(
      MAIL.map((provider) => connectorClient.mailStatus(agentId, provider)),
    ),
    connectorClient.calendarStatus(agentId),
  ]);
  const [gmail, outlook, email] = mail.map(({ connector }) => connector);
  const services = [[gmail, calendar.connector], [outlook], [email]];
  const has = (status: string) =>
    services.filter((items) => items.some((item) => item?.status === status))
      .length;
  return {
    connected: has('active'),
    trouble: has('reauthRequired'),
    mail: mail.map(({ connector }) => connector?.id),
  };
}

async function countDrafts(
  agentId: string,
  mail: readonly (string | undefined)[],
) {
  const lists = await Promise.all(
    MAIL.map((provider, index) => {
      const id = mail[index];
      return id ? connectorClient.mailDrafts(agentId, provider, id) : [];
    }),
  );
  return lists.flat().filter(waits).length;
}

const waits = (draft: MailDraft) =>
  draft.state !== 'sent' && draft.state !== 'rejected';
const many = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? '' : 's'}`;

export function useSettingsNow({
  agent,
  agents,
  enabled,
  epoch,
  automationsOn,
  channels,
}: {
  agent: AgentDetail | null;
  agents: readonly AgentDetail[];
  enabled: boolean;
  epoch: number;
  automationsOn: number | null;
  channels: { connected: number; trouble: number };
}): Partial<Record<SettingsPageId, ReactNode>> {
  const agentId = agent?.id ?? '';
  const active = enabled && agentId !== '';
  const memory = useMemory({ agentId, epoch, enabled: active });
  const { permission } = useNotificationPermission();
  const members = JSON.stringify(agents.map((item) => item.id).sort());
  const key = `${agentId}:${epoch}`;
  const loads = useMemo(() => {
    void key;
    if (!active) return null;
    return {
      core: () => daemon.coreMemory(agentId),
      cost: () => readCost(),
      services: () => readServices(agentId),
    };
  }, [active, agentId, key]);
  const core = useResource(loads?.core ?? null).data;
  const costMicros = useResource(loads?.cost ?? null).data;
  const services = useResource(loads?.services ?? null).data;
  const readDrafts = useMemo(
    () => services && (() => countDrafts(agentId, services.mail)),
    [agentId, services],
  );
  const drafts = useResource(readDrafts ?? null).data;
  const readWorking = useMemo(() => {
    void key;
    return active ? () => countWorking(JSON.parse(members)) : null;
  }, [active, key, members]);
  const working = useResource(readWorking).data;

  if (!active || !agent) return {};
  const remembered =
    memory.memories.filter((item) => coreBlockLabel(item.tags) === null)
      .length +
    memory.facts.length +
    memory.entities.length +
    (core?.user.entries.length ?? 0) +
    (core?.notes.entries.length ?? 0);
  const trouble = (services?.trouble ?? 0) + channels.trouble;
  const connected = (services?.connected ?? 0) + channels.connected;
  const work = [
    working ? `${many(working, 'task')} in progress` : null,
    drafts ? `${many(drafts, 'draft')} to send` : null,
  ].filter(Boolean);
  return {
    you: `${THEMES[readAppearancePreferences().theme]}, notifications ${permission === 'granted' ? 'on' : 'off'}`,
    memory:
      memory.loaded && core
        ? remembered > 0
          ? `Remembers ${many(remembered, 'thing')}`
          : 'Nothing remembered yet'
        : undefined,
    permissions:
      agent.workspaceRole === 'helper'
        ? undefined
        : (PERMISSION_MODES.find(({ value }) => value === agent.permissionMode)
            ?.label ?? 'Earlier settings'),
    connections:
      trouble > 0 ? (
        <span className="settings-late">
          {trouble === 1 ? 'One needs you' : `${trouble} need you`}
        </span>
      ) : services === undefined ? undefined : connected > 0 ? (
        `${connected} connected`
      ) : (
        'Nothing connected yet'
      ),
    automations:
      automationsOn === null
        ? undefined
        : automationsOn > 0
          ? `${automationsOn} on`
          : 'Nothing runs on its own',
    work:
      work.length > 0
        ? work.join(', ')
        : working === undefined
          ? undefined
          : 'Nothing in progress',
    models: agent.model,
    system:
      costMicros === undefined
        ? undefined
        : `${formatCost(costMicros)} this month`,
  };
}
