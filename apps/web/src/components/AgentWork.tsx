import { useCallback, useSyncExternalStore } from 'react';
import type { AgentTask } from '@animaos/sdk';
import {
  createTasksEditor,
  hasTaskDraft,
  tasksChanged,
} from '../lib/agent-tasks-editor';
import { PhosphorIcon } from './PhosphorIcon';
import { primaryBtnCls } from './ui-bits';
import {
  SettingsCard,
  SettingsEmpty,
  SettingsSection,
} from './settings/SettingsKit';
import { useScopedValue } from '../hooks/useScopedValue';

const offline = () => undefined;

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
  const editor = useScopedValue(() => createTasksEditor(agentId), agentId);
  const subscribe = useCallback(
    (notify: () => void) => (online ? editor.subscribe(notify) : offline),
    [editor, online],
  );
  const state = useSyncExternalStore(subscribe, editor.get);
  const { tasks, content, saving: busy } = state;
  const loaded = online && state.status === 'loaded';
  const draft = hasTaskDraft(state);
  const snapshot = loaded || draft ? state.snapshot : null;
  const dirty = tasksChanged(state);
  const editable = loaded && snapshot !== null && !busy;
  const review = loaded && state.review;
  const error = online
    ? (state.error ??
      (loaded ? state.actionError : null) ??
      (review
        ? 'Tasks changed or were refreshed. Review your draft or discard it to load the saved list.'
        : null))
    : null;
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
          onClick={editor.refresh}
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
          onClick={editor.discard}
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
                editor.edit((previous) => {
                  if (!previous.content.trim()) return {};
                  return {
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
                  editor.edit(() => ({ content: value }));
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
                        editor.edit((previous) => ({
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
                          editor.edit((previous) => ({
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
                          editor.edit((previous) => ({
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
              onClick={() => {
                if (!running) void editor.save(onBusyChange);
              }}
            >
              {busy ? 'Saving tasks…' : dirty ? 'Save tasks' : 'Tasks saved'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
