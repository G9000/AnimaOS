import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AgentTask, AgentTasks } from '@animaos/sdk';
import { daemon } from '../lib/daemon-api';
import { PhosphorIcon } from './PhosphorIcon';
import { primaryBtnCls } from './ui-bits';
import {
  SettingsCard,
  SettingsEmpty,
  SettingsSection,
} from './settings/SettingsKit';
import { useLatest } from '../hooks/useLatest';
import { useRenderScope } from '../hooks/useRenderScope';

interface TasksContext {
  agentId: string;
  online: boolean;
  generation: number;
  owner: object;
}

interface TasksEditor {
  owner: object;
  snapshot: AgentTasks | null;
  tasks: AgentTask[];
  content: string;
  read: {
    context: TasksContext;
    status: 'loading' | 'loaded' | 'error';
    latest: AgentTasks | null;
    error: string | null;
  } | null;
  actionError: string | null;
  review: boolean;
}

interface PendingTasksSave {
  context: TasksContext;
  notify?: (busy: boolean) => void;
  ownsBusy: boolean;
}

function emptyTasksEditor(context: TasksContext): TasksEditor {
  return {
    owner: context.owner,
    snapshot: null,
    tasks: [],
    content: '',
    read: null,
    actionError: null,
    review: false,
  };
}

function changedTasks(editor: TasksEditor): boolean {
  return (
    editor.snapshot !== null &&
    JSON.stringify(editor.tasks) !== JSON.stringify(editor.snapshot.tasks)
  );
}

function hasTaskDraft(editor: TasksEditor): boolean {
  return changedTasks(editor) || editor.content !== '';
}

function releaseTasksBusy(operation: PendingTasksSave) {
  if (!operation.ownsBusy) return;
  operation.ownsBusy = false;
  operation.notify?.(false);
}

export function AgentTasksView({
  agentId,
  name,
  online,
  running = false,
  onBusyChange,
}: {
  agentId: string;
  name: string;
  online: boolean;
  running?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const mounted = useRef(true);
  const sequence = useRef(0);
  const owner = useRenderScope(agentId);
  const connection = useRenderScope(agentId, online);
  const context = useMemo<TasksContext>(
    () => ({
      agentId,
      online,
      generation: connection.generation,
      owner,
    }),
    [agentId, online, connection, owner],
  );
  const contextRef = useLatest(context);
  const isCurrent = useCallback(
    (origin: TasksContext) =>
      mounted.current && contextRef.current === origin && origin.online,
    [contextRef],
  );
  const [state, setState] = useState(() => emptyTasksEditor(context));
  const editorRef = useLatest(state);
  const updateEditor = useCallback(
    (update: (previous: TasksEditor) => TasksEditor) => {
      const next = update(editorRef.current);
      editorRef.current = next;
      setState(next);
    },
    [editorRef],
  );
  // This reservation survives connection generations until the physical PUT
  // settles. Display freshness alone must never authorize another submission.
  const pendingRef = useRef<PendingTasksSave | null>(null);
  const [pending, setPending] = useState<PendingTasksSave | null>(null);
  const runningRef = useLatest(running);

  const load = useCallback(
    async (manual = false) => {
      if (!isCurrent(context)) return;
      const request = ++sequence.current;
      updateEditor((previous) => {
        if (!isCurrent(context)) return previous;
        const base =
          previous.owner === context.owner
            ? previous
            : emptyTasksEditor(context);
        return {
          ...base,
          read: { context, status: 'loading', latest: null, error: null },
          actionError: null,
        };
      });
      try {
        const latest = await daemon.agentTasks(context.agentId);
        if (!isCurrent(context) || sequence.current !== request) return;
        updateEditor((previous) => {
          if (!isCurrent(context) || sequence.current !== request)
            return previous;
          const base =
            previous.owner === context.owner
              ? previous
              : emptyTasksEditor(context);
          const retain = base.snapshot !== null && hasTaskDraft(base);
          return {
            ...base,
            snapshot: retain ? base.snapshot : latest,
            tasks: retain ? base.tasks : latest.tasks,
            content: retain ? base.content : '',
            read: { context, status: 'loaded', latest, error: null },
            actionError: null,
            review:
              retain && (manual || base.snapshot!.revision !== latest.revision),
          };
        });
      } catch (caught) {
        if (!isCurrent(context) || sequence.current !== request) return;
        updateEditor((previous) => {
          if (!isCurrent(context) || sequence.current !== request)
            return previous;
          return {
            ...previous,
            read: {
              context,
              status: 'error',
              latest: null,
              error: caught instanceof Error ? caught.message : String(caught),
            },
          };
        });
      }
    },
    [context, isCurrent, updateEditor],
  );

  // Establish mount ownership before starting reads so root StrictMode replay
  // starts a live request while the discarded replay response stays fenced.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      sequence.current += 1;
      if (pendingRef.current) releaseTasksBusy(pendingRef.current);
    };
  }, []);
  useEffect(
    () => () => {
      const operation = pendingRef.current;
      if (operation?.context === context) releaseTasksBusy(operation);
    },
    [context],
  );
  useEffect(() => {
    if (context.online) void load();
  }, [context, load]);

  // Project an agent/connection transition during render, before the effects.
  // Same-agent drafts remain visible, but old clean rows cannot appear fresh.
  const editor =
    state.owner === context.owner ? state : emptyTasksEditor(context);
  const currentRead = editor.read?.context === context ? editor.read : null;
  const loaded = online && currentRead?.status === 'loaded';
  const draft = hasTaskDraft(editor);
  const snapshot = loaded || draft ? editor.snapshot : null;
  const { tasks, content } = editor;
  const dirty = changedTasks(editor);
  const busy = pending !== null;
  const editable = loaded && snapshot !== null && !busy;
  const review = loaded && editor.review;
  const error = online
    ? (currentRead?.error ??
      (loaded ? editor.actionError : null) ??
      (review
        ? 'Tasks changed or were refreshed. Review your draft or discard it to load the saved list.'
        : null))
    : null;
  const canEdit = () => {
    const current = editorRef.current;
    return (
      isCurrent(context) &&
      current.owner === context.owner &&
      current.snapshot !== null &&
      current.read?.context === context &&
      current.read.status === 'loaded' &&
      pendingRef.current === null
    );
  };
  const edit = (update: (previous: TasksEditor) => TasksEditor) => {
    if (!canEdit()) return;
    updateEditor((previous) => (canEdit() ? update(previous) : previous));
  };
  const save = async () => {
    if (!canEdit() || runningRef.current) return;
    const origin = editorRef.current;
    if (
      !origin.snapshot ||
      origin.review ||
      !changedTasks(origin) ||
      origin.tasks.some((task) => !task.content.trim())
    )
      return;
    const operation: PendingTasksSave = {
      context,
      notify: onBusyChange,
      ownsBusy: true,
    };
    const payload = {
      tasks: origin.tasks.map((task) => ({ ...task })),
      revision: origin.snapshot.revision,
    };
    pendingRef.current = operation;
    setPending(operation);
    updateEditor((previous) => ({ ...previous, actionError: null }));
    try {
      operation.notify?.(true);
      if (!isCurrent(context)) return;
      const saved = await daemon.updateAgentTasks(context.agentId, payload);
      if (!isCurrent(context)) return;
      updateEditor((previous) => {
        if (!isCurrent(context)) return previous;
        return {
          ...previous,
          snapshot: saved,
          tasks: saved.tasks,
          read: { context, status: 'loaded', latest: saved, error: null },
          actionError: null,
          review: false,
        };
      });
    } catch (caught) {
      if (!isCurrent(context)) return;
      updateEditor((previous) =>
        isCurrent(context)
          ? {
              ...previous,
              actionError:
                caught instanceof Error ? caught.message : String(caught),
            }
          : previous,
      );
    } finally {
      if (pendingRef.current === operation) {
        pendingRef.current = null;
        if (mounted.current)
          setPending((current) => (current === operation ? null : current));
      }
      if (isCurrent(context)) releaseTasksBusy(operation);
    }
  };
  const discard = () => {
    if (!canEdit()) return;
    updateEditor((previous) => {
      const latest = previous.read?.latest;
      if (!canEdit() || !previous.review || !latest) return previous;
      return {
        ...previous,
        snapshot: latest,
        tasks: latest.tasks,
        content: '',
        actionError: null,
        review: false,
      };
    });
  };
  return (
    <section className="agent-work" aria-label={`${name}'s tasks`}>
      <header className="agent-work-head">
        <div className="agent-work-head-text">
          <h3 className="sub-page-title">Tasks for {name}</h3>
          <p className="sk-section-desc">
            This is {name}’s own task list. Their todo tools read and update
            this same list. Add a proactive schedule separately to have them
            check it automatically.
          </p>
        </div>
        <button
          type="button"
          disabled={!online || busy}
          className="ui-button is-quiet"
          onClick={() => {
            if (isCurrent(context) && !pendingRef.current) void load(true);
          }}
        >
          <PhosphorIcon name="again" />
          Refresh tasks
        </button>
      </header>
      {error && (
        <p role="alert" className="agent-work-alert">
          {error}
        </p>
      )}
      {running && (
        <p role="status" className="agent-work-note">
          {name} is working. You can draft tasks here; wait for the run to
          finish before saving.
        </p>
      )}
      {!online && (
        <p role="status" className="agent-work-note">
          Offline. Reconnect to refresh and edit tasks.
        </p>
      )}
      {online && !loaded && !error && (
        <p role="status" className="agent-work-note">
          Loading tasks…
        </p>
      )}
      {review && (
        <button
          type="button"
          className="ui-button agent-work-discard"
          disabled={busy}
          onClick={discard}
        >
          Discard draft and load saved tasks
        </button>
      )}
      {snapshot && (
        <>
          <SettingsSection title="Add a task">
            <form
              className="sk-composer"
              onSubmit={(event) => {
                event.preventDefault();
                edit((previous) => {
                  if (!previous.content.trim()) return previous;
                  return {
                    ...previous,
                    tasks: [
                      ...previous.tasks,
                      {
                        ...(previous.tasks.some(
                          (task) => task.id !== undefined,
                        ) ||
                        previous.snapshot?.tasks.some(
                          (task) => task.id !== undefined,
                        )
                          ? { id: crypto.randomUUID() }
                          : {}),
                        content: previous.content.trim(),
                        activeForm: previous.content.trim(),
                        status: 'pending',
                      },
                    ],
                    content: '',
                  };
                });
              }}
            >
              <textarea
                className="sk-composer-input"
                aria-label="New agent task"
                placeholder="What should this agent work on? Include the details they need."
                value={content}
                disabled={!editable}
                onChange={(event) => {
                  const value = event.target.value;
                  edit((previous) => ({ ...previous, content: value }));
                }}
                rows={3}
              />
              <div className="sk-composer-foot">
                <button
                  className="ui-button"
                  disabled={!editable || !content.trim()}
                >
                  <PhosphorIcon name="plus" />
                  Add task
                </button>
              </div>
            </form>
          </SettingsSection>
          <SettingsSection
            title="Task list"
            description={
              tasks.length
                ? `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`
                : undefined
            }
          >
            {!tasks.length ? (
              <SettingsCard>
                <SettingsEmpty>No tasks yet for {name}.</SettingsEmpty>
              </SettingsCard>
            ) : (
              <SettingsCard as="ol" className="agent-task-list">
                {tasks.map((task, index) => (
                  <li className="agent-task" key={index}>
                    <span className="agent-task-number" aria-hidden="true">
                      {index + 1}
                    </span>
                    <textarea
                      aria-label={`Task ${index + 1}`}
                      className="field agent-task-text"
                      rows={2}
                      disabled={!editable}
                      value={task.content}
                      onChange={(event) => {
                        const value = event.target.value;
                        edit((previous) => ({
                          ...previous,
                          tasks: previous.tasks.map((item, i) =>
                            i === index
                              ? {
                                  ...item,
                                  content: value,
                                  activeForm: value,
                                }
                              : item,
                          ),
                        }));
                      }}
                    />
                    <div className="agent-task-controls">
                      <select
                        aria-label={`Task ${index + 1} status`}
                        className="field"
                        value={task.status}
                        disabled={!editable}
                        onChange={(event) => {
                          const value = event.target
                            .value as AgentTask['status'];
                          edit((previous) => ({
                            ...previous,
                            tasks: previous.tasks.map((item, i) =>
                              i === index
                                ? {
                                    ...item,
                                    status: value,
                                  }
                                : item,
                            ),
                          }));
                        }}
                      >
                        <option value="pending">Pending</option>
                        <option value="in_progress">In progress</option>
                        <option value="completed">Completed</option>
                        {task.status === 'cancelled' && (
                          <option value="cancelled" disabled>
                            Cancelled
                          </option>
                        )}
                      </select>
                      <button
                        type="button"
                        aria-label={`Remove task ${index + 1}`}
                        className="ui-button is-quiet agent-work-remove"
                        disabled={!editable}
                        onClick={() =>
                          edit((previous) => ({
                            ...previous,
                            tasks: previous.tasks.filter((_, i) => i !== index),
                          }))
                        }
                      >
                        Remove
                      </button>
                    </div>
                  </li>
                ))}
              </SettingsCard>
            )}
          </SettingsSection>
          <div className="agent-work-save">
            {draft && (
              <p className="agent-work-note">
                Unsaved changes. Refresh keeps this draft until you choose to
                discard it.
              </p>
            )}
            <button
              type="button"
              className={primaryBtnCls}
              disabled={
                !editable ||
                review ||
                running ||
                !dirty ||
                tasks.some((task) => !task.content.trim())
              }
              onClick={() => void save()}
            >
              {busy ? 'Saving tasks…' : dirty ? 'Save tasks' : 'Tasks saved'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
