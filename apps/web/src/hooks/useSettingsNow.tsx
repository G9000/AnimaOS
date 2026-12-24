import { useEffect, useState, type ReactNode } from 'react';
import type { CoreMemory, MailDraft } from '@animaos/sdk';

import { useMemory } from './useMemory';
import { connectorClient } from './useConnectorService';
import { readAppearancePreferences } from '../lib/appearance-preferences';
import { daemon, type AgentAutonomy } from '../lib/daemon-api';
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
const MODES: Partial<Record<AgentAutonomy['mode'], string>> = {
  free: 'Asks only for risky things',
  strict: 'Asks before every change',
};
const MAIL = ['gmail', 'outlook', 'email'] as const;

interface Reads {
  key: string;
  core?: CoreMemory;
  autonomy?: AgentAutonomy;
  connected?: number;
  trouble?: number;
  drafts?: number;
  working?: number;
  costMicros?: number;
}

const waits = (draft: MailDraft) =>
  draft.state !== 'sent' && draft.state !== 'rejected';
const many = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? '' : 's'}`;

/** One line per Settings page on how it stands, read only while the list of
 *  pages shows. A read that fails leaves its line out. */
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
  /** Automations switched on; null until they are read. */
  automationsOn: number | null;
  /** Chat apps connected, and those that need the owner. */
  channels: { connected: number; trouble: number };
}): Partial<Record<SettingsPageId, ReactNode>> {
  const agentId = agent?.id ?? '';
  const active = enabled && agentId !== '';
  const memory = useMemory({ agentId, epoch, enabled: active });
  const { permission } = useNotificationPermission();
  const members = JSON.stringify(agents.map((item) => item.id).sort());
  const key = `${agentId}:${epoch}`;
  const [reads, setReads] = useState<Reads>({ key: '' });
  useEffect(() => {
    if (!active) return;
    let current = true;
    const add = (found: Omit<Reads, 'key'>) => {
      if (current)
        setReads((all) => ({ ...(all.key === key ? all : { key }), ...found }));
    };
    const skip = () => undefined;
    const now = new Date();
    daemon.coreMemory(agentId).then((core) => add({ core }), skip);
    daemon.autonomy(agentId).then((autonomy) => add({ autonomy }), skip);
    daemon
      .usageSummary({
        from: new Date(now.getFullYear(), now.getMonth(), 1).getTime(),
        to: now.getTime() + 1,
        tzOffsetMinutes: -now.getTimezoneOffset(),
      })
      .then(({ totals }) => add({ costMicros: totals.costMicros }), skip);
    void Promise.all(
      (JSON.parse(members) as string[]).map((id) => daemon.agentTasks(id)),
    ).then(
      (lists) =>
        add({
          working: lists
            .flatMap((list) => list.tasks)
            .filter((task) => task.status === 'in_progress').length,
        }),
      skip,
    );
    void Promise.all([
      ...MAIL.map((provider) => connectorClient.mailStatus(agentId, provider)),
      connectorClient.calendarStatus(agentId),
    ]).then(async (statuses) => {
      const [gmail, outlook, email, calendar] = statuses.map(
        ({ connector }) => connector?.status,
      );
      // Gmail and its calendar are one Google account.
      const services = [[gmail, calendar], [outlook], [email]];
      const has = (status: string) =>
        services.filter((states) => states.some((state) => state === status))
          .length;
      add({ connected: has('active'), trouble: has('reauthRequired') });
      const lists = await Promise.all(
        MAIL.map((provider, index) => {
          const id = statuses[index].connector?.id;
          return id ? connectorClient.mailDrafts(agentId, provider, id) : [];
        }),
      );
      add({ drafts: lists.flat().filter(waits).length });
    }, skip);
    return () => {
      current = false;
    };
  }, [active, agentId, key, members]);

  if (!active || !agent) return {};
  const read: Reads = reads.key === key ? reads : { key };
  const remembered =
    memory.memories.filter((item) => coreBlockLabel(item.tags) === null)
      .length +
    memory.facts.length +
    memory.entities.length +
    (read.core?.user.entries.length ?? 0) +
    (read.core?.notes.entries.length ?? 0);
  const trouble = (read.trouble ?? 0) + channels.trouble;
  const connected = (read.connected ?? 0) + channels.connected;
  const work = [
    read.working ? `${many(read.working, 'task')} in progress` : null,
    read.drafts ? `${many(read.drafts, 'draft')} to send` : null,
  ].filter(Boolean);
  return {
    you: `${THEMES[readAppearancePreferences().theme]}, notifications ${permission === 'granted' ? 'on' : 'off'}`,
    memory:
      memory.loaded && read.core
        ? remembered > 0
          ? `Remembers ${many(remembered, 'thing')}`
          : 'Nothing remembered yet'
        : undefined,
    permissions: read.autonomy && (MODES[read.autonomy.mode] ?? 'Your own mix'),
    connections:
      trouble > 0 ? (
        <span className="settings-late">
          {trouble === 1 ? 'One needs you' : `${trouble} need you`}
        </span>
      ) : read.connected === undefined ? undefined : connected > 0 ? (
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
        : read.working === undefined
          ? undefined
          : 'Nothing in progress',
    models: agent.model,
    system:
      read.costMicros === undefined
        ? undefined
        : `${formatCost(read.costMicros)} this month`,
  };
}
