import { useCallback, useState } from 'react';
import { DaemonHttpError, type ChatGoal, type ChatGoalLink, type Session } from '@animaos/sdk';
import { notifyGoalChange, useGoalChanges } from '../../hooks/useGoalActivity';
import { useRenderScope } from '../../hooks/useRenderScope';
import { useResource } from '../../hooks/useResource';
import { daemon } from '../../lib/daemon-api';
import type { ResourceState } from '../../lib/resource';
import { GoalTimeline } from '../GoalTimeline';

type Target = ChatGoalLink & { revision: number };
type Choice = Target & { title: string; status: string };
type Change = { status: 'foreground' | 'waiting' } | { link: Target };

function hasActiveWork({ progress }: ChatGoal) {
  return (
    progress?.links.length &&
    progress.timeline.some(
      (event) =>
        (event.jobId || event.workflowId) &&
        ['queued', 'running', 'pending_delegations', 'stopping', 'settling'].includes(event.status),
    )
  );
}

const whileWorking = ({ data, error }: ResourceState<ChatGoal[]>) =>
  error === undefined && data?.some(hasActiveWork) ? 5000 : null;

const NONE: ChatGoal[] = [];

function LinkWork({
  agentId,
  goals,
  disabled,
  onChange,
}: {
  agentId: string;
  goals: ChatGoal[];
  disabled: boolean;
  onChange: (change: Change) => void;
}) {
  const [kind, setKind] = useState<ChatGoalLink['kind'] | ''>('');
  const [selected, setSelected] = useState('');
  const load = useCallback(
    async (signal: AbortSignal): Promise<Choice[]> => {
      const work =
        kind === 'job'
          ? (await daemon.agentJobs(agentId, { signal })).filter((job) => !job.workflow)
          : await daemon.listWorkflows(agentId, { signal });
      return work
        .filter((item) => item.agentId === agentId)
        .map(({ id, title, revision, status }) => ({
          kind: kind === 'job' ? kind : 'workflow',
          id,
          title,
          revision,
          status,
        }));
    },
    [agentId, kind],
  );
  const { data: choices, error, loading } = useResource(kind ? load : null);
  const available = choices?.filter(
    (item) =>
      !goals.some((goal) =>
        goal.progress?.links.some((link) => link.kind === item.kind && link.id === item.id),
      ),
  );
  const target = available?.find((item) => item.id === selected);
  return (
    <fieldset disabled={disabled} className="flex min-w-0 flex-wrap items-center gap-2">
      <select
        className="field max-w-full"
        aria-label="Work to link"
        value={kind}
        onChange={(event) => {
          setKind(event.target.value as typeof kind);
          setSelected('');
        }}
      >
        <option value="">Link existing work…</option>
        <option value="job">Job</option>
        <option value="workflow">Saved workflow</option>
      </select>
      {kind &&
        (available?.length ? (
          <>
            <select
              className="field max-w-full"
              aria-label="Existing work"
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
            >
              <option value="">Choose a {kind}…</option>
              {available.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title} · {item.status.replace(/_/g, ' ')} · {item.id}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="studio-tool-button"
              disabled={!target}
              onClick={() =>
                target && onChange({ link: { kind, id: target.id, revision: target.revision } })
              }
            >
              Link {kind}
            </button>
          </>
        ) : (
          <p role="status">
            {loading
              ? 'Loading saved work…'
              : error !== undefined
                ? 'Could not load work. Select again to retry.'
                : 'No available work of this kind.'}
          </p>
        ))}
    </fieldset>
  );
}

export function ChatGoals({ session, refreshKey }: { session: Session; refreshKey?: string | number }) {
  const { agentId, id, clearGeneration = 0 } = session;
  const revision = useGoalChanges(agentId);
  const [selection, setSelection] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(
    async (signal: AbortSignal) => {
      const result = await daemon.chatGoals(agentId, id, { signal });
      return result.clearGeneration === clearGeneration ? result.goals : NONE;
    },
    [agentId, id, clearGeneration],
  );
  const read = useResource(load, {
    enabled: !saving,
    nextRead: whileWorking,
    version: useRenderScope(refreshKey, revision),
  });
  const { loading } = read;
  const [refreshes, setRefreshes] = useState(0);
  const refresh = () => {
    setRefreshes((n) => n + 1);
    void read.refresh();
  };
  const unavailable = read.error !== undefined;
  const goals = unavailable ? NONE : (read.data ?? NONE);

  const foreground = goals.find((item) => item.status === 'foreground');
  const goal =
    goals.find((item) => item.id === selection) ??
    foreground ??
    goals.find((item) => item.status === 'needs_attention' || item.status === 'waiting') ??
    goals[0];
  if (!goal && !unavailable) return null;
  const inFocus = goal?.status === 'foreground';
  const blocked = !inFocus && !!foreground;

  const change = async (patch: Change) => {
    if (!goal || saving || loading) return;
    setSaving(true);
    setError('');
    try {
      await daemon.updateChatGoal(agentId, id, goal.id, {
        clearGeneration,
        expectedRevision: goal.revision,
        ...patch,
      });
      notifyGoalChange(agentId);
    } catch (reason) {
      setError(
        reason instanceof DaemonHttpError && reason.status === 409
          ? reason.message
          : 'Could not confirm the change. Check the refreshed goal before trying again.',
      );
      refresh();
    } finally {
      setSaving(false);
    }
  };
  return (
    <section aria-label="Goal progress" className="my-3 min-w-0 space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">Goal progress</h2>
        {goals.length > 1 && (
          <select
            className="field min-w-0 max-w-full"
            aria-label="Chat goal"
            value={goal.id}
            disabled={saving}
            onChange={(event) => {
              setSelection(event.target.value);
              setError('');
            }}
          >
            {goals.map((item) => (
              <option key={item.id} value={item.id}>
                {item.objective}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          className="studio-tool-button"
          disabled={loading || saving}
          onClick={refresh}
        >
          Refresh goals
        </button>
      </div>
      {unavailable && <p role="status">Goal progress unavailable.</p>}
      {error && (
        <p role="alert" className="break-words text-danger">
          {error}
        </p>
      )}
      {goal && (
        <>
          <GoalTimeline goal={goal} expanded />
          {(inFocus || goal.status === 'waiting' || goal.status === 'needs_attention') && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="studio-tool-button"
                disabled={loading || saving || blocked}
                onClick={() => void change({ status: inFocus ? 'waiting' : 'foreground' })}
              >
                {inFocus ? 'Move to waiting' : 'Resume goal'}
              </button>
              <span className="text-xs text-ink-3">
                {blocked
                  ? 'Move the goal currently in focus to waiting first.'
                  : 'Changes the tracker only. This won’t start or pause jobs, workflows or schedules. Any check saved for this goal revision becomes invalid.'}
              </span>
            </div>
          )}
          {goal.progress && goal.status !== 'completed' && goal.status !== 'cancelled' && (
            <LinkWork
              key={`${goal.id}:${goal.revision}:${refreshes}`}
              agentId={agentId}
              goals={goals}
              disabled={loading || saving}
              onChange={change}
            />
          )}
        </>
      )}
    </section>
  );
}
