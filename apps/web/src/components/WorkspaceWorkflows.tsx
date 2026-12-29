import { PhosphorIcon } from './PhosphorIcon';
import { useEffect, useRef, useState } from 'react';
import {
  DaemonHttpError,
  type ChatGoal,
  type WorkflowInput,
  type WorkflowResumeInput,
  type WorkflowRun,
  type WorkflowStepInput,
} from '@animaos/sdk';
import { daemon } from '../lib/daemon-api';
import type { AgentDetail } from '../lib/types';
import { WorkflowTemplates, type TemplateSummary } from './WorkflowTemplates';
import {
  SettingsCard,
  SettingsMore,
  SettingsSection,
} from './settings/SettingsKit';
import { useLatest } from '../hooks/useLatest';
import { useRenderScope } from '../hooks/useRenderScope';
import { WorkflowAttemptInspector } from './workflows/WorkflowAttemptInspector';
import { GoalTimeline } from './GoalTimeline';
import { notifyGoalChange, useGoalActivity } from '../hooks/useGoalActivity';

const buttonClass = 'studio-tool-button disabled:opacity-50';
// Work stays open alongside the mounted chat; owner changes must refresh both.
const workflowChanges = new EventTarget();
const notifyWorkflowChange = (agentId: string) => {
  workflowChanges.dispatchEvent(new CustomEvent('change', { detail: agentId }));
  notifyGoalChange(agentId);
};

const labels = {
  pending: 'Pending',
  running: 'Running',
  awaiting_approval: 'Awaiting approval',
  awaiting_input: 'Awaiting answer',
  needs_review: 'Needs review',
  completed: 'Completed',
  cancelled: 'Cancelled',
};
type Command =
  | { type: 'create'; input: WorkflowInput }
  | { type: 'resume'; id: string; input: WorkflowResumeInput }
  | { type: 'cancel'; id: string; input: { revision: number } };
type Context = ReturnType<typeof useRenderScope>;
const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
const textValid = (text: string) =>
  text.trim().length > 0 && bytes(text) <= 8192;
const newKey = () => crypto.randomUUID();
const newStep = (): WorkflowStepInput => ({
  id: newKey(),
  title: '',
  kind: 'task',
  prompt: '',
});
const newDraft = (): WorkflowInput => ({
  title: '',
  requestKey: newKey(),
  steps: [newStep()],
});

function stored<T>(key: string): T | null {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
}
function save(key: string, value: unknown) {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* In-memory exact replay still works when browser storage is unavailable. */
  }
}
function definitionError(draft: WorkflowInput): string | null {
  if (!draft.title.trim() || Array.from(draft.title).length > 160)
    return 'Use a workflow title of 1–160 characters.';
  if (draft.steps.length < 1 || draft.steps.length > 16)
    return 'Use 1–16 steps.';
  for (let index = 0; index < draft.steps.length; index++) {
    const step = draft.steps[index];
    if (!step.title.trim() || Array.from(step.title).length > 160)
      return `Step ${index + 1} needs a title of 1–160 characters.`;
    if (!textValid(step.prompt))
      return `Step ${index + 1} needs a prompt of 1–8192 UTF-8 bytes.`;
  }
  if (!draft.requestKey.trim() || bytes(draft.requestKey) > 128)
    return 'Use a request key of 1–128 UTF-8 bytes.';
  if (
    new Set(draft.steps.map((step) => step.id)).size !== draft.steps.length ||
    draft.steps.some((step) => !/^[A-Za-z0-9_-]{1,64}$/.test(step.id))
  )
    return 'Step IDs must be unique and use 1–64 letters, numbers, underscores or hyphens.';
  const text =
    draft.title +
    draft.requestKey +
    draft.steps.map((step) => step.id + step.title + step.prompt).join('');
  return bytes(text) > 32768
    ? 'The complete definition must fit within 32768 UTF-8 bytes.'
    : null;
}

export function WorkspaceWorkflows({
  agents,
  online,
}: {
  agents: readonly AgentDetail[];
  online: boolean;
}) {
  const [selection, setSelection] = useState('');
  const agentId = agents.some((agent) => agent.id === selection)
    ? selection
    : (agents[0]?.id ?? '');
  const membership = JSON.stringify(agents.map((agent) => agent.id).sort());
  return (
    <>
      {agents.length > 1 && (
        <label className="sk-field">
          Agent
          <select
            className="field"
            aria-label="Agent"
            value={agentId}
            onChange={(event) => setSelection(event.target.value)}
          >
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {agentId ? (
        <WorkflowAgentView
          key={agentId}
          agentId={agentId}
          membership={membership}
          online={online}
        />
      ) : (
        <p>Create an agent to start step by step work.</p>
      )}
    </>
  );
}

export function WorkflowAgentView({
  agentId,
  membership,
  online,
  surface = 'work',
  refreshKey,
}: {
  agentId: string;
  membership: string;
  online: boolean;
  surface?: 'work' | 'chat';
  refreshKey?: string | number;
}) {
  const draftKey = `anima:workflow-draft:${agentId}`;
  const commandKey = `anima:workflow-command:${agentId}`;
  const [draft, setDraft] = useState<WorkflowInput>(() => {
    const candidate = stored<WorkflowInput>(draftKey);
    return candidate &&
      typeof candidate.title === 'string' &&
      typeof candidate.requestKey === 'string' &&
      Array.isArray(candidate.steps) &&
      candidate.steps.length > 0 &&
      candidate.steps.length <= 16 &&
      candidate.steps.every(
        (step) =>
          step &&
          typeof step.id === 'string' &&
          typeof step.title === 'string' &&
          typeof step.prompt === 'string' &&
          ['task', 'approval', 'input'].includes(step.kind),
      )
      ? candidate
      : newDraft();
  });
  const [pending, setPending] = useState<Command | null>(() =>
    stored<Command>(commandKey),
  );
  const [refresh, setRefresh] = useState(0);
  const [newWorkflowOpen, setNewWorkflowOpen] = useState(false);
  const [templateSummary, setTemplateSummary] = useState<TemplateSummary>(null);
  const contextKey = JSON.stringify([agentId, membership, online]);
  const context = useRenderScope(contextKey);
  const contextRef = useLatest(context);
  const mounted = useRef(false);
  const [loaded, setLoaded] = useState<{
    context: Context;
    listVersion?: number;
    workflows: WorkflowRun[] | null;
    error: string | null;
    loading: boolean;
    paused: boolean;
  } | null>(null);
  const [actionError, setActionError] = useState<{
    context: Context;
    message: string;
  } | null>(null);
  const [busy, setBusy] = useState<Context | null>(null);
  const busyRef = useRef<Context | null>(null);
  const readEpoch = useRef(0);
  const current = loaded?.context === context ? loaded : null;
  const saving = busy === context;
  const disabled =
    !online || !current || current.loading || !current.workflows || saving;
  const validContext = () =>
    mounted.current && contextRef.current === context && online;

  useEffect(() => {
    const update = (event: Event) => {
      if ((event as CustomEvent<string>).detail === agentId)
        setRefresh((value) => value + 1);
    };
    workflowChanges.addEventListener('change', update);
    return () => workflowChanges.removeEventListener('change', update);
  }, [agentId]);

  useEffect(() => {
    save(draftKey, draft);
  }, [draftKey, draft]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!online) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let count = 0;
    const controller = new AbortController();
    const load = async () => {
      if (cancelled || !mounted.current || contextRef.current !== context)
        return;
      if (busyRef.current === context) {
        timer = setTimeout(() => void load(), 5000);
        return;
      }
      const epoch = ++readEpoch.current;
      count += 1;
      setLoaded((previous) => ({
        context,
        listVersion:
          previous?.context === context ? previous.listVersion : undefined,
        workflows: previous?.context === context ? previous.workflows : null,
        error: null,
        loading: true,
        paused: false,
      }));
      try {
        const workflows = await daemon.listWorkflows(agentId, {
          signal: controller.signal,
        });
        if (
          cancelled ||
          !mounted.current ||
          contextRef.current !== context ||
          epoch !== readEpoch.current
        )
          return;
        const running = workflows.some(
          (workflow) => workflow.status === 'running',
        );
        setLoaded({
          context,
          listVersion: epoch,
          workflows,
          error: null,
          loading: false,
          paused: running && count >= 60,
        });
        if (running && count < 60) timer = setTimeout(() => void load(), 5000);
      } catch (error) {
        if (
          cancelled ||
          !mounted.current ||
          contextRef.current !== context ||
          epoch !== readEpoch.current
        )
          return;
        setLoaded({
          context,
          workflows: null,
          error: error instanceof Error ? error.message : String(error),
          loading: false,
          paused: false,
        });
      }
    };
    void load();
    return () => {
      cancelled = true;
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [agentId, online, context, contextRef, refresh, refreshKey]);

  const remember = (command: Command | null) => {
    save(commandKey, command);
    setPending(command);
  };
  const mutate = async (command: Command) => {
    if (!validContext() || disabled || busyRef.current === context) return;
    busyRef.current = context;
    readEpoch.current += 1;
    setBusy(context);
    setActionError(null);
    remember(command);
    try {
      if (command.type === 'create')
        await daemon.createWorkflow(agentId, command.input);
      else if (command.type === 'resume')
        await daemon.resumeWorkflow(agentId, command.id, command.input);
      else await daemon.cancelWorkflow(agentId, command.id, command.input);
      notifyWorkflowChange(agentId);
      if (!validContext()) return;
      remember(null);
      if (command.type === 'create') {
        setDraft(newDraft());
        setNewWorkflowOpen(false);
      }
    } catch (error) {
      if (!validContext()) return;
      setActionError({
        context,
        message: error instanceof Error ? error.message : String(error),
      });
      if (
        error instanceof DaemonHttpError &&
        error.status >= 400 &&
        error.status < 500
      ) {
        remember(null);
        setRefresh((value) => value + 1);
      }
    } finally {
      if (busyRef.current === context) busyRef.current = null;
      if (validContext()) setBusy(null);
    }
  };
  const edit = (patch: Partial<WorkflowInput>) =>
    setDraft((value) => ({ ...value, ...patch, requestKey: newKey() }));
  const stepEdit = (index: number, patch: Partial<WorkflowStepInput>) =>
    edit({
      steps: draft.steps.map((step, position) =>
        position === index ? { ...step, ...patch } : step,
      ),
    });
  const moveStep = (index: number, offset: number) => {
    const steps = [...draft.steps];
    [steps[index], steps[index + offset]] = [
      steps[index + offset],
      steps[index],
    ];
    edit({ steps });
  };
  // A card is made again with every step it takes; it stays open meanwhile.
  const [openIds, setOpenIds] = useState<readonly string[]>([]);
  const validation = definitionError(draft);
  const error =
    actionError?.context === context ? actionError.message : current?.error;

  const chat = surface === 'chat';
  const activity = useGoalActivity(
    agentId,
    online && !chat && current?.workflows?.length
      ? (current.listVersion ?? null)
      : null,
  );
  const workflows = current?.workflows ?? [];
  const active = workflows.filter(
    (workflow) =>
      workflow.status !== 'completed' && workflow.status !== 'cancelled',
  );
  const visibleWorkflows = chat ? active : workflows;
  if (chat && !visibleWorkflows.length && !pending && !error) return null;
  const refreshButton = (
    <button
      type="button"
      className={chat ? buttonClass : 'ui-button'}
      disabled={!online || saving || current?.loading}
      onClick={() => {
        if (validContext()) setRefresh((value) => value + 1);
      }}
    >
      <PhosphorIcon name="again" />
      Refresh
    </button>
  );
  const troubles = (
    <>
      {!online ? (
        <p role="status">Offline. Reconnect to load this.</p>
      ) : (
        (!current || (current.loading && !current.workflows)) && (
          <p role="status">Loading…</p>
        )
      )}
      {error && (
        <p role="alert" className="inline-error">
          {error}
        </p>
      )}
      {current?.paused && (
        <p>It stopped checking by itself. Refresh to check again.</p>
      )}
      {pending && (
        <div className="space-y-3 rounded-xl border border-line p-4 text-sm">
          <p>
            A saved request may already have been applied. Retry sends the same
            request.
          </p>
          <details>
            <summary>Request details</summary>
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs">
              {JSON.stringify(pending.input, null, 2)}
            </pre>
          </details>
          <button
            type="button"
            className={buttonClass}
            disabled={disabled}
            onClick={() => void mutate(pending)}
          >
            {pending.type === 'create'
              ? 'Retry saved workflow'
              : pending.type === 'resume'
                ? 'Retry saved decision'
                : 'Retry saved cancellation'}
          </button>
        </div>
      )}
    </>
  );
  const cards =
    online &&
    visibleWorkflows.map((workflow) => (
      <WorkflowCard
        key={`${workflow.id}:${workflow.revision}`}
        agentId={agentId}
        workflow={workflow}
        goal={activity.linked('workflow', workflow.id)}
        disabled={disabled || !!pending}
        asRow={!chat}
        open={openIds.includes(workflow.id)}
        onOpenChange={(open) =>
          setOpenIds((ids) => {
            const others = ids.filter((id) => id !== workflow.id);
            return open ? [...others, workflow.id] : others;
          })
        }
        onResume={(input) =>
          void mutate({ type: 'resume', id: workflow.id, input })
        }
        onCancel={() =>
          void mutate({
            type: 'cancel',
            id: workflow.id,
            input: { revision: workflow.revision },
          })
        }
      />
    ));

  if (chat)
    return (
      <section aria-label="Active workflows" className="space-y-5">
        {visibleWorkflows.length > 0 && (
          <h2 className="text-base font-semibold">Active workflows</h2>
        )}
        <div className="flex flex-wrap items-center gap-3">{refreshButton}</div>
        {troubles}
        {cards}
      </section>
    );

  const idle = online && current?.workflows && !current.loading && !error;
  const needsReview =
    error ||
    (pending && !saving) ||
    current?.paused ||
    templateSummary === 'needs-review' ||
    active.some((workflow) => !workflow.paused && workflow.status !== 'running');
  const status = !online ? (
    'Offline'
  ) : needsReview ? (
    <span className="settings-late">Needs review</span>
  ) : !current?.workflows || (active.length === 0 && templateSummary === null) ? (
    'Loading…'
  ) : active.length ? (
    `${active.length} in progress`
  ) : templateSummary ? (
    `${templateSummary} saved`
  ) : (
    'None in progress'
  );
  return (
    <SettingsSection
      title="Step by step"
      part="steps"
      now={status}
      defaultOpen={Boolean(active.length || needsReview)}
      description="Run steps in order and pause when you need to approve or answer."
      action={
        <>
          {(error || current?.paused) && refreshButton}
          <button
            type="button"
            className="ui-button is-quiet"
            disabled={!online || saving}
            aria-expanded={newWorkflowOpen}
            onClick={() => setNewWorkflowOpen((open) => !open)}
          >
            {newWorkflowOpen ? 'Close' : 'New'}
          </button>
        </>
      }
    >
      {troubles}
      {newWorkflowOpen && (
        <form
          className="settings-workflow-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!validation && !pending)
              void mutate({ type: 'create', input: draft });
          }}
        >
          <h3 className="text-lg font-semibold">New workflow</h3>
          <fieldset
            disabled={disabled || !!pending}
            className="space-y-4 disabled:opacity-60"
          >
            <label className="block space-y-2 text-sm">
              Workflow title
              <input
                className="field"
                value={draft.title}
                maxLength={320}
                onChange={(event) => edit({ title: event.target.value })}
              />
            </label>
            {draft.steps.map((step, index) => (
              <div
                key={step.id}
                className="space-y-3 rounded-xl border border-line p-4"
              >
                <p className="text-sm font-semibold">Step {index + 1}</p>
                <label className="block space-y-2 text-sm">
                  Step {index + 1} kind
                  <select
                    className="field"
                    value={step.kind}
                    onChange={(event) =>
                      stepEdit(index, {
                        kind: event.target.value as WorkflowStepInput['kind'],
                      })
                    }
                  >
                    <option value="task">Task</option>
                    <option value="approval">Approval checkpoint</option>
                    <option value="input">Question</option>
                  </select>
                </label>
                <label className="block space-y-2 text-sm">
                  Step {index + 1} title
                  <input
                    className="field"
                    value={step.title}
                    maxLength={320}
                    onChange={(event) =>
                      stepEdit(index, { title: event.target.value })
                    }
                  />
                </label>
                <label className="block space-y-2 text-sm">
                  Step {index + 1} prompt
                  <textarea
                    className="field min-h-24"
                    value={step.prompt}
                    onChange={(event) =>
                      stepEdit(index, { prompt: event.target.value })
                    }
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={index === 0}
                    aria-label={`Move step ${index + 1} up`}
                    onClick={() => moveStep(index, -1)}
                  >
                    Move up
                  </button>
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={index === draft.steps.length - 1}
                    aria-label={`Move step ${index + 1} down`}
                    onClick={() => moveStep(index, 1)}
                  >
                    Move down
                  </button>
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={draft.steps.length === 1}
                    aria-label={`Remove step ${index + 1}`}
                    onClick={() =>
                      edit({
                        steps: draft.steps.filter(
                          (_, position) => position !== index,
                        ),
                      })
                    }
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
            <button
              type="button"
              className={buttonClass}
              disabled={draft.steps.length >= 16}
              onClick={() => edit({ steps: [...draft.steps, newStep()] })}
            >
              <PhosphorIcon name="plus" />
              Add step
            </button>
          </fieldset>
          <p className="text-xs text-ink-3">
            Up to 16 steps; titles up to 160 characters; prompts up to 8192
            UTF-8 bytes each and 32768 bytes total.
          </p>
          {validation && <p className="text-sm text-ink-3">{validation}</p>}
          <button
            type="submit"
            className={buttonClass}
            disabled={disabled || !!pending || !!validation}
          >
            Create workflow
          </button>
        </form>
      )}
      {activity.unavailable && (
        <p>Goal progress is not available. Refresh to try again.</p>
      )}
      <SettingsCard>
        {cards}
        <WorkflowTemplates
          agentId={agentId}
          online={online}
          workflows={workflows}
          onSummary={setTemplateSummary}
          refreshKey={refreshKey}
          onRun={() => notifyWorkflowChange(agentId)}
          empty={Boolean(idle) && visibleWorkflows.length === 0}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

function WorkflowCard({
  agentId,
  workflow,
  goal,
  disabled,
  asRow,
  open,
  onOpenChange,
  onResume,
  onCancel,
}: {
  agentId: string;
  workflow: WorkflowRun;
  goal?: ChatGoal;
  disabled: boolean;
  /** One opening row of the Automations page, not a card in the chat. */
  asRow: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onResume: (input: WorkflowResumeInput) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [evidenceStale, setEvidenceStale] = useState(false);
  const [inspectionStepId, setInspectionStepId] = useState('');
  const inspectAttempt = daemon.inspectWorkflowAttempt;
  const step = workflow.steps[workflow.currentStep];
  const inspectable = workflow.steps.filter(
    (item) => item.kind === 'task' && item.attempts.length > 0,
  );
  const inspectionStep =
    inspectable.find((item) => item.id === inspectionStepId) ??
    inspectable.find((item) => item.id === step?.id) ??
    inspectable.at(-1);
  const terminal =
    workflow.status === 'completed' || workflow.status === 'cancelled';
  const decisionDisabled = disabled || !!workflow.paused || evidenceStale;
  const finished = workflow.steps.filter(
    (item) => item.status === 'completed',
  ).length;
  const stopped = workflow.steps.filter(
    (item) => item.status === 'cancelled',
  ).length;
  const remaining = workflow.steps.length - finished - stopped;
  const at = Math.min(workflow.currentStep + 1, workflow.steps.length);
  const of = `${at} of ${workflow.steps.length}`;
  const now = terminal ? (
    workflow.status === 'completed' ? (
      'Finished'
    ) : (
      'Cancelled'
    )
  ) : workflow.paused ? (
    `Paused at step ${of}`
  ) : workflow.status === 'running' ? (
    `Step ${of}: ${step?.title ?? ''}`
  ) : (
    <span className="settings-late">
      Step {of}{' '}
      {workflow.status === 'awaiting_approval'
        ? 'needs your OK'
        : workflow.status === 'awaiting_input'
          ? 'needs an answer'
          : 'needs you to check it'}
    </span>
  );
  const details = (
    <>
      {workflow.paused && !terminal && (
        <p className="text-sm text-ink-3">
          Paused. No new task will start. A task already started may finish.
        </p>
      )}
      <p className="text-xs text-ink-3">
        Updated {new Date(workflow.updatedAtMs).toLocaleString()}
      </p>
      <GoalTimeline goal={goal} />
      {workflow.sourceTemplate && (
        <details className="text-xs text-ink-3">
          <summary className="cursor-pointer">
            Template {workflow.sourceTemplate.slug} · revision{' '}
            {workflow.sourceTemplate.revision}
          </summary>
          <pre className="whitespace-pre-wrap break-words pt-2">
            {JSON.stringify(workflow.sourceTemplate.inputs, null, 2)}
          </pre>
        </details>
      )}
      {workflow.error && (
        <p className="whitespace-pre-wrap break-words text-sm text-danger">
          {workflow.error}
        </p>
      )}
      {workflow.status === 'running' &&
        step?.kind === 'task' &&
        !step.jobId &&
        (step.status === 'pending' || step.status === 'running') && (
          <p className="text-sm text-ink-3">Waiting for an execution slot</p>
        )}
      <ol className="workflow-steps space-y-3">
        {workflow.steps.map((saved, index) => (
          <li
            key={saved.id}
            data-status={saved.status}
            data-here={(!terminal && index === workflow.currentStep) || undefined}
            className="space-y-2 rounded-xl border border-line p-4"
          >
            <p className="text-sm font-semibold">
              {index + 1}. {saved.title} ·{' '}
              {saved.kind === 'input'
                ? 'Question'
                : saved.kind === 'approval'
                  ? 'Approval'
                  : 'Task'}
            </p>
            <p className="text-xs text-ink-3">
              {saved.status === 'running' && saved.kind === 'task'
                ? 'In progress or waiting to start'
                : labels[saved.status]}
              {saved.attempt ? ` · Attempt ${saved.attempt}/3` : ''}
            </p>
            <p className="whitespace-pre-wrap break-words text-sm">
              {saved.prompt}
            </p>
            {saved.attempts.length > 0 && (
              <details className="text-xs text-ink-3">
                <summary>Attempt details</summary>
                {saved.jobId && <p className="break-all">Job: {saved.jobId}</p>}
                <p className="break-all">
                  Saved job attempts: {saved.attempts.join(', ')}
                </p>
              </details>
            )}
            {saved.result !== null && (
              <div className="space-y-1">
                <p className="text-xs font-semibold text-ink-3">Saved result</p>
                <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words font-sans text-sm">
                  {saved.result}
                </pre>
              </div>
            )}
          </li>
        ))}
      </ol>
      {inspectionStep && (
        <div className="space-y-2">
          {inspectable.length > 1 && (
            <label className="block text-sm">
              Inspect a step
              <select
                className="field"
                value={inspectionStep.id}
                disabled={disabled}
                onChange={(event) => {
                  setInspectionStepId(event.target.value);
                  setEvidenceStale(false);
                  setAcknowledged(false);
                }}
              >
                {inspectable.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          <WorkflowAttemptInspector
            key={inspectionStep.id}
            inspect={inspectAttempt}
            agentId={agentId}
            workflowId={workflow.id}
            workflowRevision={workflow.revision}
            stepId={inspectionStep.id}
            stepTitle={inspectionStep.title}
            attempts={inspectionStep.attempts}
            disabled={disabled}
            onFreshness={(stale) => {
              setEvidenceStale(stale);
              setAcknowledged(false);
            }}
          />
        </div>
      )}
      {workflow.status === 'awaiting_approval' && (
        <button
          type="button"
          className={buttonClass}
          disabled={decisionDisabled}
          onClick={() =>
            onResume({ revision: workflow.revision, action: 'approve' })
          }
        >
          Approve checkpoint
        </button>
      )}
      {workflow.status === 'awaiting_input' && (
        <div className="space-y-3">
          <label className="block space-y-2 text-sm">
            Your answer
            <textarea
              className="field"
              disabled={decisionDisabled}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <p className="text-xs text-ink-3">{bytes(value)}/8192 UTF-8 bytes</p>
          <button
            type="button"
            className={buttonClass}
            disabled={decisionDisabled || !textValid(value)}
            onClick={() =>
              onResume({ revision: workflow.revision, action: 'answer', value })
            }
          >
            Submit answer
          </button>
        </div>
      )}
      {workflow.status === 'needs_review' && (
        <div className="space-y-3">
          <p className="text-sm text-ink-3">
            Inspect the saved job and any external receipts before deciding.
            Retrying can repeat effects; a verified result advances without
            rerunning this task.
          </p>
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              disabled={decisionDisabled}
              checked={acknowledged}
              onChange={(event) => setAcknowledged(event.target.checked)}
            />
            I have reviewed the uncertain effects and understand retrying can
            repeat them.
          </label>
          <button
            type="button"
            className={buttonClass}
            disabled={
              decisionDisabled || !acknowledged || !step || step.attempt >= 3
            }
            onClick={() =>
              onResume({
                revision: workflow.revision,
                action: 'retry',
                acknowledgeUncertain: true,
              })
            }
          >
            Retry task
          </button>
          {step && step.attempt >= 3 && (
            <p className="text-sm text-ink-3">
              This task has reached its three-attempt limit.
            </p>
          )}
          <label className="block space-y-2 text-sm">
            Verified result
            <textarea
              className="field"
              disabled={decisionDisabled}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <p className="text-xs text-ink-3">{bytes(value)}/8192 UTF-8 bytes</p>
          <button
            type="button"
            className={buttonClass}
            disabled={decisionDisabled || !acknowledged || !textValid(value)}
            onClick={() =>
              onResume({
                revision: workflow.revision,
                action: 'resolve',
                value,
                acknowledgeUncertain: true,
              })
            }
          >
            Record verified result
          </button>
        </div>
      )}
      {!terminal && (
        <div>
          <p className="text-xs text-ink-3">
            Pausing prevents new tasks from starting. A task already started may
            finish.
          </p>
          <button
            type="button"
            className={buttonClass}
            disabled={disabled}
            onClick={() =>
              onResume({
                revision: workflow.revision,
                action: workflow.paused ? 'continue' : 'pause',
              })
            }
          >
            {workflow.paused ? 'Continue work' : 'Pause work'}
          </button>
        </div>
      )}
      {!terminal && (
        <div>
          <p className="text-xs text-ink-3">
            Cancelling asks the current task to stop. Actions already performed
            may remain.
          </p>
          <button
            type="button"
            className={buttonClass}
            disabled={disabled}
            onClick={onCancel}
          >
            Cancel workflow
          </button>
        </div>
      )}
      {workflow.decisions.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-ink-3">
            Saved owner decisions
          </summary>
          <ol className="space-y-2 pt-3">
            {workflow.decisions.map((decision) => (
              <li
                key={decision.request.revision}
                className="whitespace-pre-wrap break-words"
              >
                Revision {decision.request.revision}: {decision.request.action}
                {decision.request.value
                  ? ` · ${decision.request.value}`
                  : ''} · {new Date(decision.decidedAtMs).toLocaleString()}
              </li>
            ))}
          </ol>
        </details>
      )}
    </>
  );
  if (asRow)
    return (
      <SettingsMore
        eager
        className="workflow-row"
        title={workflow.title}
        value={now}
        defaultOpen={open}
        onOpenChange={onOpenChange}
      >
        <article aria-label={workflow.title} className="workflow-body">
          <p>
            {finished} of {workflow.steps.length} steps finished · {remaining}{' '}
            remaining
            {stopped > 0 && ` · ${stopped} stopped`}
          </p>
          {details}
        </article>
      </SettingsMore>
    );
  return (
    <article
      aria-label={workflow.title}
      className="settings-workflow-card space-y-4 rounded-2xl border border-line bg-surface p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-lg font-semibold">{workflow.title}</h3>
        <span className="text-sm text-ink-3">
          {workflow.paused && !terminal ? 'Paused' : labels[workflow.status]}
        </span>
      </div>
      <p className="text-sm text-ink-3">
        {finished} of {workflow.steps.length} steps finished · {remaining}{' '}
        remaining
        {stopped > 0 && ` · ${stopped} stopped`}
      </p>
      {details}
    </article>
  );
}
