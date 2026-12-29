import { useResetOnChange } from '../hooks/useResetOnChange';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DaemonHttpError,
  type WorkflowRun,
  type WorkflowStepInput,
  type WorkflowTemplate,
  type WorkflowTemplateInput,
  type WorkflowTemplateRunInput,
} from '@animaos/sdk';
import { daemon } from '../lib/daemon-api';
import { SettingsEmpty, SettingsMore } from './settings/SettingsKit';

const button =
  'rounded-xl border border-line px-4 py-3 text-sm disabled:opacity-50';
const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
const step = (): WorkflowStepInput => ({
  id: crypto.randomUUID(),
  title: '',
  kind: 'task',
  prompt: '',
});
const fresh = (): WorkflowTemplateInput => ({
  slug: '',
  revision: 0,
  title: '',
  parameters: [],
  steps: [step()],
});
type Command =
  | { type: 'save'; input: WorkflowTemplateInput }
  | { type: 'run'; slug: string; input: WorkflowTemplateRunInput }
  | { type: 'delete'; slug: string; input: { revision: number } };

export type TemplateSummary = number | 'needs-review' | null;

function restore(key: string): Command | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (
      !value ||
      typeof value !== 'object' ||
      !('type' in value) ||
      !['save', 'run', 'delete'].includes(String(value.type)) ||
      !('input' in value) ||
      typeof value.input !== 'object' ||
      !value.input
    )
      return null;
    // The daemon performs strict validation; restored text never becomes executable markup.
    return value as Command;
  } catch {
    return null;
  }
}
function remember(key: string, command: Command | null) {
  try {
    if (command) sessionStorage.setItem(key, JSON.stringify(command));
    else sessionStorage.removeItem(key);
  } catch {
    /* In-memory retry remains available. */
  }
}
function invalid(input: WorkflowTemplateInput): boolean {
  return (
    !/^[a-z0-9_-]{1,64}$/.test(input.slug) ||
    !input.title.trim() ||
    Array.from(input.title).length > 160 ||
    input.steps.length < 1 ||
    input.steps.length > 16 ||
    input.steps.some(
      (item) =>
        !item.title.trim() ||
        Array.from(item.title).length > 160 ||
        !item.prompt.trim() ||
        bytes(item.prompt) > 8192,
    ) ||
    input.parameters.length > 16 ||
    input.parameters.some(
      (item) =>
        !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(item.name) ||
        bytes(item.default ?? '') > 8192,
    ) ||
    new Set(input.parameters.map((item) => item.name)).size !==
      input.parameters.length ||
    bytes(JSON.stringify(input)) > 64 * 1024
  );
}

/** Owner controls; every run creates an immutable workflow with its own checkpoints. */
export function WorkflowTemplates({
  agentId,
  online,
  workflows = [],
  onRun,
  onSummary,
  refreshKey,
  empty = false,
}: {
  agentId: string;
  online: boolean;
  workflows?: readonly WorkflowRun[];
  onRun?: () => void;
  onSummary?: (summary: TemplateSummary) => void;
  refreshKey?: string | number;
  /** Nothing else is in the card, so an empty list says so. */
  empty?: boolean;
}) {
  const commandKey = `anima:template-command:${agentId}`;
  const [templates, setTemplates] = useState<WorkflowTemplate[] | null>(null);
  const [draft, setDraft] = useState<WorkflowTemplateInput | null>(null);
  const [pending, setPending] = useState<Command | null>(() =>
    restore(commandKey),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const summary =
    error || (pending && !busy) ? 'needs-review' : (templates?.length ?? null);
  useEffect(() => {
    onSummary?.(summary);
  }, [onSummary, summary]);
  const epoch = useRef(0);
  const busyRef = useRef(false);
  const invalidateEpoch = useCallback(() => {
    epoch.current += 1;
  }, []);
  useResetOnChange([agentId, online, refresh, refreshKey], () => {
    setTemplates(null);
  });
  useEffect(() => {
    const current = ++epoch.current;
    const controller = new AbortController();
    if (online) {
      daemon
        .listWorkflowTemplates(agentId, { signal: controller.signal })
        .then((records) => {
          if (current === epoch.current) setTemplates(records);
        })
        .catch((reason: unknown) => {
          if (current === epoch.current)
            setError(reason instanceof Error ? reason.message : String(reason));
        });
    }
    return () => {
      invalidateEpoch();
      controller.abort();
    };
  }, [agentId, online, refresh, refreshKey, invalidateEpoch]);

  const submit = async (command: Command) => {
    if (!online || !templates || busyRef.current) return;
    const current = epoch.current;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setPending(command);
    remember(commandKey, command);
    try {
      if (command.type === 'save')
        await daemon.saveWorkflowTemplate(agentId, command.input);
      else if (command.type === 'delete')
        await daemon.deleteWorkflowTemplate(
          agentId,
          command.slug,
          command.input,
        );
      else
        await daemon.runWorkflowTemplate(agentId, command.slug, command.input);
      // Clear the originating agent's durable retry receipt even if the view changed.
      remember(commandKey, null);
      if (command.type === 'run') onRun?.();
      if (current !== epoch.current) return;
      setPending(null);
      if (command.type === 'save' || command.type === 'delete') setDraft(null);
      setRefresh((value) => value + 1);
    } catch (reason) {
      if (current !== epoch.current) return;
      setError(reason instanceof Error ? reason.message : String(reason));
      if (
        reason instanceof DaemonHttpError &&
        reason.status >= 400 &&
        reason.status < 500
      ) {
        setPending(null);
        remember(commandKey, null);
        setRefresh((value) => value + 1);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const disabled = !online || templates === null || busy || pending !== null;
  const edit = (patch: Partial<WorkflowTemplateInput>) =>
    setDraft((previous) => (previous ? { ...previous, ...patch } : previous));
  const editStep = (index: number, patch: Partial<WorkflowStepInput>) =>
    draft &&
    edit({
      steps: draft.steps.map((item, position) =>
        position === index ? { ...item, ...patch } : item,
      ),
    });
  return (
    <>
      {empty && templates?.length === 0 && (
        <SettingsEmpty>
          Nothing step by step yet. Ask for it in the chat, or press New.
        </SettingsEmpty>
      )}
      {(error || pending) && (
        <div className="sk-row">
          {error && (
            <p role="alert" className="inline-error">
              {error}
            </p>
          )}
          {pending && (
            <div className="space-y-2 rounded-xl border border-line p-3">
              <p className="text-sm">
                The response was not confirmed. Retry the same saved template
                request before starting another.
              </p>
              <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-xs">
                {JSON.stringify(pending.input, null, 2)}
              </pre>
              <button
                type="button"
                className={button}
                disabled={!online || templates === null || busy}
                onClick={() => void submit(pending)}
              >
                Retry exact template request
              </button>
            </div>
          )}
        </div>
      )}
      {templates?.map((template) => (
        <SettingsMore
          key={template.slug}
          title={template.title}
          description={`Saved to use again, ${template.steps.length} ${template.steps.length === 1 ? 'step' : 'steps'}`}
          cue="Start"
        >
          <TemplateBody
            template={template}
            disabled={disabled}
            onStart={(inputs) =>
              void submit({
                type: 'run',
                slug: template.slug,
                input: {
                  revision: template.revision,
                  requestKey: crypto.randomUUID(),
                  inputs,
                },
              })
            }
            onEdit={() =>
              setDraft({
                slug: template.slug,
                revision: template.revision,
                title: template.title,
                parameters: template.parameters.map((item) => ({ ...item })),
                steps: template.steps.map((item) => ({ ...item })),
              })
            }
          />
        </SettingsMore>
      ))}
      <SettingsMore
        key={draft ? `${draft.slug}:${draft.revision}` : 'closed'}
        title={
          draft?.revision
            ? `Change “${draft.title}”`
            : 'Save steps to use again'
        }
        description={
          draft ? undefined : 'Asks for what differs each time you start them'
        }
        defaultOpen={draft !== null}
        onOpenChange={(open) => {
          if (open) setDraft((current) => current ?? fresh());
        }}
      >
        {draft && (
          <form
            className="sk-fields"
            aria-label="Steps to use again"
            onSubmit={(event) => {
              event.preventDefault();
              if (!invalid(draft)) void submit({ type: 'save', input: draft });
            }}
          >
            <p>
              Use {'${name}'} for something you fill in each time, and{' '}
              {'$${name}'} for the plain text.
            </p>
            <fieldset className="space-y-3" disabled={disabled}>
              {workflows.length > 0 && (
                <label className="block space-y-2 text-sm">
                  Copy steps from workflow
                  <select
                    className="field"
                    value=""
                    onChange={(event) => {
                      const source = workflows.find(
                        (item) => item.id === event.target.value,
                      );
                      if (source)
                        edit({
                          title: source.title,
                          steps: source.steps.map(
                            ({ id, title, kind, prompt }) => ({
                              id,
                              title,
                              kind,
                              prompt,
                            }),
                          ),
                        });
                    }}
                  >
                    <option value="">Choose saved workflow</option>
                    {workflows.map((workflow) => (
                      <option key={workflow.id} value={workflow.id}>
                        {workflow.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="block space-y-2 text-sm">
                Template slug
                <input
                  className="field"
                  value={draft.slug}
                  disabled={draft.revision > 0}
                  maxLength={64}
                  onChange={(event) => edit({ slug: event.target.value })}
                />
              </label>
              <label className="block space-y-2 text-sm">
                Template title
                <input
                  className="field"
                  value={draft.title}
                  maxLength={320}
                  onChange={(event) => edit({ title: event.target.value })}
                />
              </label>
              {draft.parameters.map((parameter, index) => (
                <div
                  key={index}
                  className="space-y-2 rounded-xl border border-line p-3"
                >
                  <label className="block space-y-2 text-sm">
                    Parameter {index + 1} name
                    <input
                      className="field"
                      value={parameter.name}
                      maxLength={64}
                      onChange={(event) =>
                        edit({
                          parameters: draft.parameters.map((item, position) =>
                            position === index
                              ? { ...item, name: event.target.value }
                              : item,
                          ),
                        })
                      }
                    />
                  </label>
                  <label className="flex gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={parameter.default != null}
                      onChange={(event) =>
                        edit({
                          parameters: draft.parameters.map((item, position) =>
                            position === index
                              ? {
                                  ...item,
                                  default: event.target.checked ? '' : null,
                                }
                              : item,
                          ),
                        })
                      }
                    />
                    Parameter {index + 1} has default
                  </label>
                  {parameter.default != null && (
                    <label className="block space-y-2 text-sm">
                      Parameter {index + 1} default
                      <input
                        className="field"
                        value={parameter.default}
                        onChange={(event) =>
                          edit({
                            parameters: draft.parameters.map(
                              (item, position) =>
                                position === index
                                  ? { ...item, default: event.target.value }
                                  : item,
                            ),
                          })
                        }
                      />
                    </label>
                  )}
                  <button
                    type="button"
                    className={button}
                    onClick={() =>
                      edit({
                        parameters: draft.parameters.filter(
                          (_, position) => position !== index,
                        ),
                      })
                    }
                  >
                    Remove parameter {index + 1}
                  </button>
                </div>
              ))}
              <button
                type="button"
                className={button}
                disabled={draft.parameters.length >= 16}
                onClick={() =>
                  edit({
                    parameters: [
                      ...draft.parameters,
                      { name: '', default: null },
                    ],
                  })
                }
              >
                Add parameter
              </button>
              {draft.steps.map((item, index) => (
                <div
                  key={item.id}
                  className="space-y-2 rounded-xl border border-line p-3"
                >
                  <label className="block space-y-2 text-sm">
                    Template step {index + 1} kind
                    <select
                      className="field"
                      value={item.kind}
                      onChange={(event) =>
                        editStep(index, {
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
                    Template step {index + 1} title
                    <input
                      className="field"
                      value={item.title}
                      onChange={(event) =>
                        editStep(index, { title: event.target.value })
                      }
                    />
                  </label>
                  <label className="block space-y-2 text-sm">
                    Template step {index + 1} prompt
                    <textarea
                      className="field min-h-24"
                      value={item.prompt}
                      onChange={(event) =>
                        editStep(index, { prompt: event.target.value })
                      }
                    />
                  </label>
                  <button
                    type="button"
                    className={button}
                    disabled={draft.steps.length === 1}
                    onClick={() =>
                      edit({
                        steps: draft.steps.filter(
                          (_, position) => position !== index,
                        ),
                      })
                    }
                  >
                    Remove template step {index + 1}
                  </button>
                </div>
              ))}
              <button
                type="button"
                className={button}
                disabled={draft.steps.length >= 16}
                onClick={() => edit({ steps: [...draft.steps, step()] })}
              >
                Add template step
              </button>
            </fieldset>
            <p className="text-xs text-ink-3">
              Up to 16 steps and 16 parameters. Each input is plain text, up to
              8192 UTF-8 bytes; all inputs together fit 16384 bytes. Save
              retains up to 16 revisions.
            </p>
            <div className="flex gap-2">
              <button
                type="submit"
                className={button}
                disabled={disabled || invalid(draft)}
              >
                Save template
              </button>
              <button
                type="button"
                className={button}
                disabled={busy}
                onClick={() => setDraft(null)}
              >
                Close editor
              </button>
            </div>
            {draft.revision > 0 && (
              <details>
                <summary className="cursor-pointer text-sm text-danger">
                  Remove template from picker
                </summary>
                <p className="py-2 text-sm">
                  Existing runs and saved retry records remain available.
                </p>
                <button
                  type="button"
                  className={button}
                  disabled={disabled}
                  onClick={() =>
                    void submit({
                      type: 'delete',
                      slug: draft.slug,
                      input: { revision: draft.revision },
                    })
                  }
                >
                  Delete template
                </button>
              </details>
            )}
          </form>
        )}
      </SettingsMore>
    </>
  );
}

/** One saved set of steps: what to fill in, the steps, and Start. */
function TemplateBody({
  template,
  disabled,
  onStart,
  onEdit,
}: {
  template: WorkflowTemplate;
  disabled: boolean;
  onStart: (inputs: Record<string, string>) => void;
  onEdit: () => void;
}) {
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const values = Object.values(inputs);
  const missing = template.parameters.some(
    (parameter) => parameter.default == null && !inputs[parameter.name]?.trim(),
  );
  const tooLarge =
    values.some((value) => bytes(value) > 8192) ||
    values.reduce((total, value) => total + bytes(value), 0) > 16384;
  return (
    <>
      <ol className="workflow-steps">
        {template.steps.map((item) => (
          <li key={item.id}>
            <span>{item.title}</span>
            <small>
              {item.kind === 'approval'
                ? 'Your OK'
                : item.kind === 'input'
                  ? 'Asks you'
                  : item.prompt}
            </small>
          </li>
        ))}
      </ol>
      {template.parameters.map((parameter) => (
        <label key={parameter.name} className="sk-field">
          {parameter.name}
          <input
            className="field"
            value={inputs[parameter.name] ?? ''}
            disabled={disabled}
            placeholder={parameter.default ?? 'Needed'}
            onChange={(event) =>
              setInputs((previous) => ({
                ...previous,
                [parameter.name]: event.target.value,
              }))
            }
          />
        </label>
      ))}
      <div className="sk-actions">
        <button
          type="button"
          className="ui-button is-primary"
          disabled={disabled || missing || tooLarge}
          onClick={() => onStart(inputs)}
        >
          Start
        </button>
        <button
          type="button"
          className="ui-button"
          disabled={disabled}
          onClick={onEdit}
        >
          Change or remove
        </button>
      </div>
      {tooLarge && <p role="alert">That is too long to start with.</p>}
    </>
  );
}
