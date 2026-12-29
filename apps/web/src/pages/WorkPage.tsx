import type { AgentTask, WorkspaceFileEntry } from '@animaos/sdk';
import { Button } from '@ui-sdk/react/button';
import { useEffect, useState } from 'react';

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
import { useLatest } from '../hooks/useLatest';
import { useRenderScope } from '../hooks/useRenderScope';
import { useResetOnChange } from '../hooks/useResetOnChange';
import { daemon } from '../lib/daemon-api';
import type { AgentDetail } from '../lib/types';

interface TaskRead {
  scope: object;
  /** Each agent's list, or why it could not be read. */
  lists: ReadonlyMap<string, readonly AgentTask[] | string>;
}

/** What the agents are doing: their tasks, the emails that wait to be sent,
 *  the files, and longer work that runs by itself. */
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
  /** Nothing can be sent for this agent now. */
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
  // Agent snapshots also change while a chat runs. Only who there is, and
  // whether they are working, reads the lists again.
  const members = JSON.stringify(
    agents.map((item) => [item.id, item.status === 'Running']).sort(),
  );
  const scope = useRenderScope(members, online, revision);
  const latestScope = useLatest(scope);
  const [read, setRead] = useState<TaskRead | null>(null);
  // What was read before the connection dropped may be out of date.
  const [stale, setStale] = useState(false);
  useResetOnChange([online], () => setStale(true));
  useEffect(() => {
    if (!online) return;
    let cancelled = false;
    const ids = (JSON.parse(members) as [string, boolean][]).map(([id]) => id);
    void Promise.allSettled(ids.map((id) => daemon.agentTasks(id))).then(
      (answers) => {
        if (cancelled || latestScope.current !== scope) return;
        setStale(false);
        setRead({
          scope,
          lists: new Map(
            answers.map((answer, index) => [
              ids[index],
              answer.status === 'fulfilled'
                ? answer.value.tasks
                : answer.reason instanceof Error
                  ? answer.reason.message
                  : String(answer.reason),
            ]),
          ),
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [members, online, scope, latestScope]);

  const several = agents.length > 1;
  const nameOf = (id: string) =>
    agents.find((item) => item.id === id)?.name ?? id;
  const lists = online && !stale ? [...(read?.lists ?? [])] : [];
  const all = lists.flatMap(([agentId, list]) =>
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
  const failures = lists.flatMap(([agentId, list]) =>
    typeof list === 'string' ? [{ agentId, message: list }] : [],
  );
  const status = !online ? (
    'Offline'
  ) : !read || stale ? (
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
        ) : !read || stale ? (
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
