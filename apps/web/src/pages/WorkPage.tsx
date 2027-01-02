import type { AgentTask, WorkspaceFileEntry } from '@animaos/sdk';
import { Button } from '@ui-sdk/react/button';
import { useState } from 'react';

import { AgentRunsView } from '../components/AgentRuns';
import { AgentTasksView } from '../components/AgentWork';
import { EmailDrafts } from '../components/mail/EmailDrafts';
import {
  SettingsCard,
  SettingsEmpty,
  SettingsLine,
  SettingsMore,
  SettingsRows,
  SettingsSection,
} from '../components/settings/SettingsKit';
import { WorkspaceFiles } from '../components/WorkspaceFiles';
import { WorkspaceGoals } from '../components/WorkspaceGoals';
import { useResetOnChange } from '../hooks/useResetOnChange';
import { useResource } from '../hooks/useResource';
import { daemon } from '../lib/daemon-api';
import type { AgentDetail } from '../lib/types';

type TaskLists = ReadonlyMap<string, readonly AgentTask[] | string>;

const taskWatch = (agents: readonly AgentDetail[], revision: number) =>
  JSON.stringify({
    revision,
    members: agents.map((item) => [item.id, item.status === 'Running']).sort(),
  });

async function readTaskLists(
  _signal: AbortSignal,
  _current: () => TaskLists | undefined,
  watch: string,
): Promise<TaskLists> {
  const { members } = JSON.parse(watch) as { members: [string, boolean][] };
  return new Map<string, readonly AgentTask[] | string>(
    await Promise.all(
      members.map(async ([id]) => {
        try {
          return [id, (await daemon.agentTasks(id)).tasks] as const;
        } catch (caught) {
          return [
            id,
            caught instanceof Error ? caught.message : String(caught),
          ] as const;
        }
      }),
    ),
  );
}

export function WorkPage({
  agent,
  agents,
  online,
  epoch,
  disabled,
  onOpenChat,
  onUseFile,
}: {
  agent: AgentDetail;
  agents: readonly AgentDetail[];
  online: boolean;
  epoch: number;
  disabled: boolean;
  onOpenChat: (agentId: string) => void;
  onUseFile: (file: WorkspaceFileEntry) => Promise<void>;
}) {
  return (
    <div className="work-page">
      <SettingsSection title="In progress">
        <SettingsRows>
          <Tasks
            agent={agent}
            agents={agents}
            online={online}
            onOpenChat={onOpenChat}
          />
          <EmailDrafts
            key={agent.id}
            agentId={agent.id}
            agentName={agent.name}
            online={online}
            epoch={epoch}
            disabled={disabled}
          />
          <WorkspaceFiles online={online} onUse={onUseFile} />
        </SettingsRows>
      </SettingsSection>
      <SettingsSection title="Longer work">
        <SettingsCard>
          <SettingsMore part="runs" title="Background jobs" value={agent.name}>
            <AgentRunsView key={agent.id} agentId={agent.id} online={online} />
          </SettingsMore>
          <SettingsMore part="goals" title="Goals" value="Workspace">
            <WorkspaceGoals agents={agents} />
          </SettingsMore>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}

function Tasks({
  agent,
  agents,
  online,
  onOpenChat,
}: {
  agent: AgentDetail;
  agents: readonly AgentDetail[];
  online: boolean;
  onOpenChat: (agentId: string) => void;
}) {
  const [revision, setRevision] = useState(0);
  // Why: snapshots change constantly during a
  // chat, so only members and their state count.
  const { data: read } = useResource(readTaskLists, {
    enabled: online,
    version: taskWatch(agents, revision),
  });
  // Why: what was read before the connection dropped may be out of date.
  const [staleRead, setStaleRead] = useState<TaskLists>();
  useResetOnChange([online], () => setStaleRead(read));
  const lists = online && read && read !== staleRead ? read : null;
  const loading = lists === null;

  const several = agents.length > 1;
  const nameOf = (id: string) =>
    agents.find((item) => item.id === id)?.name ?? id;
  const entries = [...(lists ?? [])];
  const all = entries.flatMap(([agentId, list]) =>
    typeof list === 'string'
      ? []
      : list.map((task, index) => ({
          key: `${agentId}:${task.id ?? index}`,
          agentId,
          task,
        })),
  );
  const open = [
    ...all.filter(({ task }) => task.status === 'in_progress'),
    ...all.filter(({ task }) => task.status === 'pending'),
  ];
  const finished = all.filter(
    ({ task }) => task.status === 'completed' || task.status === 'cancelled',
  );
  const failures = entries.flatMap(([agentId, list]) =>
    typeof list === 'string' ? [{ agentId, message: list }] : [],
  );
  const status = !online ? (
    'Offline'
  ) : loading ? (
    'Loading…'
  ) : failures.length ? (
    <span className="settings-late">
      Could not load {several ? 'all tasks' : 'tasks'}
    </span>
  ) : open.length ? (
    `${open.length} open`
  ) : (
    'None open'
  );

  return (
    <SettingsSection
      title="Tasks"
      part="tasks"
      now={status}
      defaultOpen={open.length > 0 || failures.length > 0}
      action={
        failures.length > 0 ? (
          <Button
            type="button"
            className="ui-button is-quiet"
            onClick={() => setRevision((value) => value + 1)}
          >
            Try again
          </Button>
        ) : undefined
      }
    >
      {failures.map((failure) => (
        <p key={failure.agentId} role="alert" className="inline-error">
          Could not load {nameOf(failure.agentId)}’s tasks: {failure.message}
        </p>
      ))}
      <SettingsCard>
        {!online ? (
          <SettingsEmpty>Reconnect to see the tasks.</SettingsEmpty>
        ) : loading ? (
          <SettingsEmpty>
            <span role="status">Loading tasks…</span>
          </SettingsEmpty>
        ) : (
          open.length === 0 &&
          failures.length === 0 && <SettingsEmpty>No open tasks.</SettingsEmpty>
        )}
        {open.map(({ key, agentId, task }) => (
          <SettingsMore
            key={key}
            eager
            title={task.content}
            description={several ? nameOf(agentId) : undefined}
            value={
              task.status === 'in_progress' ? 'Working on it' : 'Not started'
            }
          >
            {task.status === 'in_progress' &&
              task.activeForm &&
              task.activeForm !== task.content && <p>{task.activeForm}</p>}
            <div className="sk-actions">
              <Button
                type="button"
                className="ui-button"
                onClick={() => onOpenChat(agentId)}
              >
                Open chat
              </Button>
            </div>
          </SettingsMore>
        ))}
        {finished.length > 0 && (
          <SettingsMore eager title={`${finished.length} finished`}>
            {finished.map(({ key, agentId, task }) => (
              <SettingsLine
                key={key}
                label={task.content}
                description={several ? nameOf(agentId) : undefined}
              >
                <span>
                  {task.status === 'completed' ? 'Done' : 'Cancelled'}
                </span>
              </SettingsLine>
            ))}
          </SettingsMore>
        )}
        {read && (
          <SettingsMore
            title="Add or change tasks"
            value={several ? agent.name : undefined}
          >
            <AgentTasksView
              key={agent.id}
              agentId={agent.id}
              online={online}
              name={agent.name}
              running={agent.status === 'Running'}
              onBusyChange={(busy) => {
                if (!busy) setRevision((value) => value + 1);
              }}
            />
          </SettingsMore>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
