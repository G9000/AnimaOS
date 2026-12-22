import { useState } from 'react';
import type { OutcomeCriterion } from '@animaos/sdk';
import { XIcon } from '../icons';
import { describeOutcomeCriterion } from './OutcomeStatus';
import { MAX_CHECKS, type OutcomeDraft } from './outcomeDraft';

const CHECKS = {
  file_exists: [
    'File exists',
    'Checks the saved workspace file, including empty or binary files.',
  ],
  response_text: [
    'Reply contains text',
    'Checks whether the reply contains the required text.',
  ],
  file_text: [
    'Workspace file contains text',
    'Checks whether the workspace file contains the required text, using existing file access.',
  ],
  source_coverage: [
    'Project sources included',
    'Checks that every selected project source was included in full. Accuracy and citation quality still need your review.',
  ],
};
type Check = keyof typeof CHECKS;

function changeCheck(row: OutcomeCriterion, kind: Check): OutcomeCriterion {
  const { id } = row;
  const path = 'path' in row ? row.path : '';
  const contains = 'contains' in row ? row.contains : '';
  switch (kind) {
    case 'file_exists':
      return { id, kind, path };
    case 'source_coverage':
      return { id, kind };
    case 'response_text':
      return { id, kind, contains };
    case 'file_text':
      return { id, kind, path, contains };
  }
}

function nextId(criteria: OutcomeCriterion[]) {
  let index = 1;
  while (criteria.some((criterion) => criterion.id === `check-${index}`))
    index++;
  return `check-${index}`;
}

const field =
  'w-full min-w-0 rounded-md border border-line bg-panel px-2 py-1 text-ink';
const button =
  'shrink-0 rounded-md px-2 py-1.5 font-medium hover:bg-surface disabled:opacity-50';

function CheckSummary({ criteria }: Pick<OutcomeDraft, 'criteria'>) {
  const paths = new Set(
    criteria.flatMap((row) => ('path' in row ? [row.path] : [])),
  );
  const [path] = paths;
  const labels = criteria.map((row) => {
    if (row.kind === 'source_coverage') return 'Project sources';
    if (paths.size !== 1 || !path) return describeOutcomeCriterion(row);
    if (row.kind === 'file_exists') return 'File exists';
    if (row.kind === 'file_text') return `Contains “${row.contains}”`;
    return describeOutcomeCriterion(row);
  });
  return (
    <p className="mt-1 [overflow-wrap:anywhere]">
      {paths.size === 1 && path && (
        <span className="mr-2 block truncate font-medium text-ink sm:inline">
          {path}
        </span>
      )}
      <span className="line-clamp-2 sm:inline">{labels.join(' · ')}</span>
    </p>
  );
}

function CheckEditor({
  row,
  project,
  onChange,
}: {
  row: OutcomeCriterion;
  project: boolean;
  onChange: (row: OutcomeCriterion) => void;
}) {
  const { kind } = row;
  if (!(kind in CHECKS))
    return <p className="break-words">{describeOutcomeCriterion(row)}</p>;
  return (
    <>
      <label className="grid min-w-0 gap-1">
        Check
        <select
          className={field}
          value={kind}
          onChange={(event) =>
            onChange(changeCheck(row, event.target.value as Check))
          }
        >
          {Object.entries(CHECKS).map(
            ([key, [label]]) =>
              (key !== 'source_coverage' || project || key === kind) && (
                <option key={key} value={key}>
                  {label}
                </option>
              ),
          )}
        </select>
      </label>
      {'path' in row && (
        <label className="grid min-w-0 gap-1">
          Workspace file
          <input
            className={field}
            value={row.path}
            maxLength={512}
            placeholder="reports/summary.txt"
            onChange={(event) => onChange({ ...row, path: event.target.value })}
          />
        </label>
      )}
      {'contains' in row && (
        <label className="grid min-w-0 gap-1">
          Required text
          <input
            className={field}
            value={row.contains}
            maxLength={8192}
            onChange={(event) =>
              onChange({ ...row, contains: event.target.value })
            }
          />
        </label>
      )}
      <p className="text-ink-3 sm:col-span-2">{CHECKS[kind as Check][1]}</p>
    </>
  );
}

export function OutcomeControls({
  value,
  onChange,
  onDismiss,
  mode = 'manual',
  project = false,
  disabled = false,
}: {
  value: OutcomeDraft;
  onChange(value: OutcomeDraft): void;
  onDismiss?: () => void;
  mode?: 'manual' | 'suggested' | 'recovered';
  project?: boolean;
  disabled?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const { criteria, enabled } = value;
  const toggle = () => onChange({ ...value, enabled: !enabled });
  const fields = (
    <fieldset
      disabled={disabled}
      className="mt-2 grid max-h-[30dvh] min-w-0 gap-2 overflow-y-auto"
    >
      {mode === 'manual' && (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={enabled} onChange={toggle} />
          Check this result
        </label>
      )}
      {(enabled || mode !== 'manual') && (
        <>
          {criteria.map((row, index) => (
            <div
              key={row.id}
              role="group"
              aria-label={`Check ${index + 1}`}
              className="grid min-w-0 gap-2 border-t border-line pt-2 sm:grid-cols-2"
            >
              {criteria.length > 1 && (
                <div className="flex items-center justify-between sm:col-span-2">
                  <span>Check {index + 1}</span>
                  <button
                    type="button"
                    className={button}
                    aria-label={`Remove check ${index + 1}`}
                    onClick={() =>
                      onChange({
                        ...value,
                        criteria: criteria.filter((item) => item.id !== row.id),
                      })
                    }
                  >
                    Remove
                  </button>
                </div>
              )}
              <CheckEditor
                row={row}
                project={project}
                onChange={(next) =>
                  onChange({
                    ...value,
                    criteria: criteria.map((item) =>
                      item.id === row.id ? next : item,
                    ),
                  })
                }
              />
            </div>
          ))}
          {criteria.length < MAX_CHECKS && (
            <button
              type="button"
              className={button + ' justify-self-start text-accent'}
              onClick={() =>
                onChange({
                  ...value,
                  criteria: [
                    ...criteria,
                    {
                      id: nextId(criteria),
                      kind: 'response_text',
                      contains: '',
                    },
                  ],
                })
              }
            >
              + Add check
            </button>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2">
              Maximum automatic corrections
              <select
                className="rounded-md border border-line bg-panel p-1"
                value={value.maxCorrections}
                onChange={(event) =>
                  onChange({
                    ...value,
                    maxCorrections: Number(event.target.value),
                  })
                }
              >
                <option value={0}>0</option>
                <option value={1}>1</option>
                <option value={2}>2</option>
              </select>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={value.ownerRequired}
                onChange={(event) =>
                  onChange({ ...value, ownerRequired: event.target.checked })
                }
              />
              Require my acceptance
            </label>
          </div>
          <p>Corrections use existing permissions and run limits.</p>
        </>
      )}
    </fieldset>
  );

  if (mode === 'manual')
    return (
      <details className="mb-2 rounded-xl border border-line bg-panel px-3 py-2 text-xs text-ink-2">
        <summary className="cursor-pointer">
          Success criteria{enabled ? ' · enabled for next message' : ''}
        </summary>
        {fields}
      </details>
    );

  const title =
    mode === 'recovered'
      ? 'Recovered success criteria'
      : enabled
        ? 'Success checks on'
        : 'Suggested checks';
  const dismiss = enabled ? 'Remove checks' : 'Dismiss';
  return (
    <section
      aria-label={title}
      className="composer-outcome mb-2 min-w-0 rounded-xl border border-line bg-panel px-3 py-2 text-xs text-ink-2"
    >
      <div className="flex items-center gap-1">
        <strong className="mr-auto min-w-0 text-ink">
          {title} · {criteria.length}
        </strong>
        <button
          type="button"
          className={button}
          aria-label={expanded ? 'Hide checks' : 'Review checks'}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Hide' : 'Review'}
        </button>
        {!enabled && (
          <button
            type="button"
            className={button + ' bg-accent/10 text-accent'}
            disabled={disabled}
            onClick={() => {
              toggle();
              setExpanded(false);
            }}
          >
            Use checks
          </button>
        )}
        <button
          type="button"
          className={button}
          aria-label={dismiss}
          title={dismiss}
          disabled={disabled}
          onClick={onDismiss}
        >
          <XIcon size={15} />
        </button>
      </div>
      {!expanded && <CheckSummary criteria={criteria} />}
      {enabled && (
        <p className="mt-1 text-ink-3">
          {value.maxCorrections
            ? `Up to ${value.maxCorrections} automatic correction${value.maxCorrections === 1 ? '' : 's'}`
            : 'No automatic corrections'}{' '}
          · {value.ownerRequired ? 'Your acceptance required' : 'Report only'}
        </p>
      )}
      {mode === 'recovered' && (
        <p className="mt-1">
          Changing the message or its checks starts a new task.
        </p>
      )}
      {expanded && fields}
    </section>
  );
}
