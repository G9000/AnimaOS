import type { AgentTask, AgentTasks } from '@animaos/sdk';

import { daemon } from './daemon-api';

interface TasksDraft {
  tasks: AgentTask[];
  content: string;
}

export interface TasksEditorState extends TasksDraft {
  snapshot: AgentTasks | null;
  latest: AgentTasks | null;
  status: 'idle' | 'loading' | 'loaded' | 'error';
  error: string | null;
  actionError: string | null;
  review: boolean;
  saving: boolean;
}

const describe = (caught: unknown) =>
  caught instanceof Error ? caught.message : String(caught);

export function tasksChanged({ snapshot, tasks }: TasksEditorState): boolean {
  return (
    snapshot !== null &&
    JSON.stringify(tasks) !== JSON.stringify(snapshot.tasks)
  );
}

export function hasTaskDraft(editor: TasksEditorState): boolean {
  return tasksChanged(editor) || editor.content !== '';
}

export function createTasksEditor(agentId: string) {
  let state: TasksEditorState = {
    snapshot: null,
    latest: null,
    tasks: [],
    content: '',
    status: 'idle',
    error: null,
    actionError: null,
    review: false,
    saving: false,
  };
  let notify: (() => void) | undefined;
  let session = {};
  let reading = {};
  let releaseBusy: (() => void) | undefined;

  const publish = (change: Partial<TasksEditorState>) => {
    state = { ...state, ...change };
    notify?.();
  };
  const canEdit = () =>
    notify !== undefined &&
    state.snapshot !== null &&
    state.status === 'loaded' &&
    !state.saving;

  const load = async (manual: boolean) => {
    if (!notify) return;
    const claim = (reading = {});
    publish({
      status: 'loading',
      latest: null,
      error: null,
      actionError: null,
    });
    try {
      const latest = await daemon.agentTasks(agentId);
      if (reading !== claim) return;
      const { snapshot } = state;
      const keepDraft = snapshot !== null && hasTaskDraft(state);
      publish({
        status: 'loaded',
        latest,
        review: keepDraft && (manual || snapshot.revision !== latest.revision),
        ...(!keepDraft && {
          snapshot: latest,
          tasks: latest.tasks,
          content: '',
        }),
      });
    } catch (caught) {
      if (reading === claim)
        publish({ status: 'error', error: describe(caught) });
    }
  };

  return {
    get: () => state,
    subscribe(listener: () => void) {
      notify = listener;
      void load(false);
      return () => {
        notify = undefined;
        session = {};
        reading = {};
        state = { ...state, status: 'idle', latest: null, error: null };
        releaseBusy?.();
      };
    },
    refresh() {
      if (!state.saving) void load(true);
    },
    edit(update: (draft: TasksEditorState) => Partial<TasksDraft>) {
      if (canEdit()) publish(update(state));
    },
    discard() {
      const { latest, review } = state;
      if (!canEdit() || !review || !latest) return;
      publish({
        snapshot: latest,
        tasks: latest.tasks,
        content: '',
        actionError: null,
        review: false,
      });
    },
    async save(onBusyChange?: (busy: boolean) => void) {
      const { snapshot, tasks, review } = state;
      if (
        !canEdit() ||
        !snapshot ||
        review ||
        !tasksChanged(state) ||
        tasks.some((task) => !task.content.trim())
      )
        return;
      const mine = session;
      releaseBusy = () => {
        releaseBusy = undefined;
        onBusyChange?.(false);
      };
      publish({ saving: true, actionError: null });
      onBusyChange?.(true);
      let result: Partial<TasksEditorState>;
      try {
        const saved = await daemon.updateAgentTasks(agentId, {
          tasks: tasks.map((task) => ({ ...task })),
          revision: snapshot.revision,
        });
        result = {
          snapshot: saved,
          tasks: saved.tasks,
          latest: saved,
          review: false,
        };
      } catch (caught) {
        result = { actionError: describe(caught) };
      }
      // Why: a save that outlived its connection still blocks
      // a second one, but its answer no longer counts.
      publish({ ...(session === mine && result), saving: false });
      if (session === mine) releaseBusy?.();
    },
  };
}
