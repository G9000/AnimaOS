import { useRef, useState } from 'react';
import type {
  OutcomeObservation,
  OutcomeStatus as Status,
  Run,
  RunOutcome,
} from '@animaos/sdk';
import { daemon } from '../../lib/daemon-api';
import { notifyGoalChange } from '../../hooks/useGoalActivity';

const LABELS: Record<Status, string> = {
  pending: 'Success criteria pending',
  checking: 'Checking success criteria',
  correcting: 'Correcting the result',
  criteria_met: 'Success criteria met',
  awaiting_owner: 'Success criteria need your acceptance',
  accepted: 'Success criteria accepted by you',
  needs_input: 'Success criteria need input',
  needs_review: 'Success criteria need review',
  exhausted: 'Success criteria reached the run’s limit',
  stopped: 'Success criteria stopped',
};

type ReportCriterion = RunOutcome['definition']['criteria'][number];

export function describeOutcomeCriterion(criterion: ReportCriterion): string {
  switch (criterion.kind) {
    case 'response_text':
      return `Reply contains “${criterion.contains}”`;
    case 'file_exists':
      return `${criterion.path} exists`;
    case 'source_coverage':
      return 'The model’s context includes every selected source in full';
    case 'document':
      return [criterion.path, criterion.check.replaceAll('_', ' ')].join(' · ');
    case 'file_text':
      return `${criterion.path} contains “${criterion.contains}”`;
    case 'file_sha256':
      return `${criterion.path} matches SHA-256 ${criterion.sha256}`;
    case 'file_json':
      return `${criterion.path}: JSON value at ${criterion.pointer || '(root)'} must equal ${JSON.stringify(criterion.expected)}`;
    case 'artifact_inspection':
      return [criterion.reportSha256, criterion.locator].join(' · ');
    case 'quality':
      return criterion.rubric;
  }
}

const VERDICTS = {
  met: 'Passed',
  not_met: 'Not met',
  inconclusive: 'Unverified',
};

function criterionResult(
  criterion: ReportCriterion,
  iterations: RunOutcome['iterations'],
) {
  let latest: OutcomeObservation | undefined;
  const changes: string[] = [];
  for (const check of iterations) {
    const previous = latest;
    latest = check.observations.find(
      (item) => item.criterionId === criterion.id,
    );
    if (!previous) continue;
    const verdict = latest?.verdict ?? 'inconclusive';
    const changed: string[] = [];
    if (previous.verdict !== verdict) {
      changed.push(
        `${VERDICTS[verdict]} (previously ${VERDICTS[previous.verdict].toLowerCase()})`,
      );
    }
    if (
      (previous.subjectSha256 ?? null) !== (latest?.subjectSha256 ?? null) ||
      (previous.reportSha256 ?? null) !== (latest?.reportSha256 ?? null) ||
      (previous.locator ?? null) !== (latest?.locator ?? null) ||
      previous.detail !== latest?.detail
    ) {
      changed.push('Evidence changed');
    }
    if (changed.length)
      changes.push(`Check ${check.ordinal} · ${changed.join(' · ')}`);
  }
  return {
    criterion,
    latest,
    verdict: latest?.verdict ?? 'inconclusive',
    changes,
  };
}

type Action = 'accept' | 'refresh' | 'close';
const ERRORS: Record<Action, string> = {
  close:
    'This task could not be closed. Refresh its report before trying again.',
  accept:
    'This report could not be accepted. Refresh the report before trying again.',
  refresh: 'The report could not be refreshed. Try again when connected.',
};

/** Kept beside the run's own reply. Ordinary runs render nothing and make no requests. */
export function OutcomeStatus({
  run,
  enabled = true,
}: {
  run: Run;
  enabled?: boolean;
}) {
  const source = run.outcome;
  if (!source) return null;
  // Scope pending actions to the displayed report, including across equivalent live snapshots.
  const key = [
    run.agentId,
    run.id,
    source.rootRunId,
    source.revision,
    source.status,
    source.reportSha256,
  ].join('\u0000');
  return (
    <details className="my-2 min-w-0 max-w-3xl rounded-xl border border-line bg-panel px-3 py-2 text-xs text-ink-2 [overflow-wrap:anywhere]">
      <OutcomeReport key={key} run={run} source={source} enabled={enabled} />
    </details>
  );
}

function OutcomeReport({
  run,
  source,
  enabled,
}: {
  run: Run;
  source: RunOutcome;
  enabled: boolean;
}) {
  const [settled, setSettled] = useState<RunOutcome | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const current = settled ?? source;
  const results = current.definition.criteria.map((criterion) =>
    criterionResult(criterion, current.iterations),
  );
  const passed = results.filter((row) => row.verdict === 'met').length;
  const missing = results.filter((row) => row.verdict === 'not_met').length;
  const unverified = results.length - passed - missing;
  const changed = results.filter((row) => row.changes.length > 0).length;
  const allPassed = passed > 0 && passed === results.length;
  const stale =
    Boolean(error) || (current.status === 'needs_review' && allPassed);
  const archived = current.definition.criteria.some(
    (row) =>
      row.kind === 'source_coverage' ||
      row.kind === 'document' ||
      row.kind === 'artifact_inspection',
  );
  const historical =
    archived ||
    stale ||
    ['stopped', 'needs_input', 'checking', 'correcting'].includes(
      current.status,
    );
  const tally = [
    passed && `${passed} passed`,
    missing && `${missing} not met`,
    unverified && `${unverified} unverified`,
  ]
    .filter(Boolean)
    .join(' · ');
  const canAccept =
    !archived &&
    current.status === 'awaiting_owner' &&
    current.definition.acceptance === 'owner_required' &&
    allPassed &&
    /^[a-f0-9]{64}$/i.test(current.reportSha256 ?? '');
  const disabled = !enabled || busy !== null;
  const request = async (action: Action) => {
    if (disabled || pending.current || (action !== 'refresh' && error)) return;
    pending.current = true;
    setBusy(action);
    try {
      const { revision, reportSha256 } = current;
      let value: RunOutcome;
      if (action === 'accept') {
        if (!canAccept || !reportSha256) return;
        value = await daemon.outcomes.accept(run.agentId, run.id, {
          revision,
          reportSha256,
        });
        if (
          value.status !== 'accepted' ||
          value.reportSha256 !== reportSha256 ||
          value.acceptedReportSha256 !== reportSha256
        ) {
          throw new Error('Acceptance does not match the displayed report');
        }
      } else if (action === 'close') {
        value = await daemon.outcomes.close(run.agentId, run.id, { revision });
        if (value.status !== 'stopped') throw new Error('Task was not closed');
      } else {
        value = await daemon.outcomes.get(run.agentId, run.id);
      }
      if (
        value.rootRunId !== current.rootRunId ||
        value.revision < revision ||
        (value.revision === revision &&
          (value.status !== current.status ||
            value.reportSha256 !== reportSha256))
      ) {
        throw new Error('Stale report');
      }
      setSettled(value);
      setError(null);
    } catch {
      setError(ERRORS[action]);
    } finally {
      pending.current = false;
      setBusy(null);
      notifyGoalChange(run.agentId);
    }
  };
  return (
    <>
      <summary className="cursor-pointer" aria-live="polite">
        <span className="font-medium text-ink">
          {archived ? 'Archived report' : LABELS[current.status]}
        </span>{' '}
        <span>
          {current.consumedCorrections}/{current.definition.maxCorrections ?? 2}{' '}
          corrections
        </span>
        <span className="mt-1 block">
          <span>
            {historical && current.iterations.length > 0 && 'Last check · '}
            {tally}
          </span>
          {current.iterations.length > 1 && (
            <span> · {changed ? `${changed} changed` : 'No changes'}</span>
          )}
        </span>
        {stale && (
          <span className="block">Current evidence is unverified.</span>
        )}
      </summary>
      <div className="mt-2 grid gap-2">
        <ul aria-label="Success criteria" className="divide-y divide-line">
          {results.map(({ criterion, latest, verdict, changes }) => (
            <li key={criterion.id} className="grid gap-1 py-2">
              <p className="text-ink">
                <strong>
                  {historical && latest && 'Last check · '}
                  {VERDICTS[verdict]}
                </strong>{' '}
                · {describeOutcomeCriterion(criterion)}
              </p>
              <p>{latest?.detail ?? 'No check recorded yet.'}</p>
              {changes.map((change) => (
                <p key={change}>{change}</p>
              ))}
            </li>
          ))}
        </ul>
        {current.definition.criteria.some(
          (criterion) => criterion.kind === 'quality',
        ) && (
          <p>
            A quality criterion needs an independent verifier. Text and file
            identity checks cannot satisfy it.
          </p>
        )}
        {current.definition.criteria.some(
          (criterion) => criterion.kind === 'source_coverage',
        ) && (
          <p>
            Source coverage checks what reached the model. It does not verify
            the reply’s accuracy.
          </p>
        )}
        {archived ? (
          <p>
            These are saved observations. You can no longer run or accept these
            checks.
          </p>
        ) : (
          <p>
            Meeting criteria is separate from your acceptance. File checks use
            the versions observed by the daemon.
          </p>
        )}
        <details>
          <summary className="cursor-pointer">Evidence identity</summary>
          <dl className="grid gap-1">
            <dt>Run</dt>
            <dd className="font-mono">{current.rootRunId}</dd>
            <dt>Revision</dt>
            <dd>{current.revision}</dd>
            {current.reportSha256 && (
              <>
                <dt>Report SHA-256</dt>
                <dd className="font-mono">{current.reportSha256}</dd>
              </>
            )}
            {current.acceptedReportSha256 && (
              <>
                <dt>Accepted report SHA-256</dt>
                <dd className="font-mono">{current.acceptedReportSha256}</dd>
              </>
            )}
            <dt>Task SHA-256</dt>
            <dd className="font-mono">{current.taskSha256}</dd>
            <dt>Source SHA-256</dt>
            <dd className="font-mono">{current.sourceSha256}</dd>
            <dt>Model SHA-256</dt>
            <dd className="font-mono">{current.modelSha256}</dd>
            <dt>Workspace SHA-256</dt>
            <dd className="font-mono">{current.workspaceSha256}</dd>
            {current.terminalReplySha256 && (
              <>
                <dt>Final reply SHA-256</dt>
                <dd className="font-mono">{current.terminalReplySha256}</dd>
              </>
            )}
          </dl>
        </details>
        {current.iterations.map((iteration) => (
          <details key={iteration.ordinal}>
            <summary className="cursor-pointer">
              Check {iteration.ordinal}
            </summary>
            <p className="font-mono">Binding: {iteration.bindingSha256}</p>
            <p className="font-mono">Reply: {iteration.replySha256}</p>
            <ul>
              {iteration.observations.map((observation) => (
                <li key={observation.criterionId} className="mt-2">
                  <p>
                    {observation.criterionId}:{' '}
                    {observation.verdict === 'met'
                      ? 'Met'
                      : observation.verdict === 'not_met'
                        ? 'Not met'
                        : 'Inconclusive'}
                  </p>
                  {iteration !== current.iterations.at(-1) && (
                    <p>{observation.detail}</p>
                  )}
                  {observation.subjectSha256 && (
                    <p className="font-mono">
                      Subject: {observation.subjectSha256}
                    </p>
                  )}
                  {observation.reportSha256 && (
                    <p className="font-mono">
                      Inspection: {observation.reportSha256}
                    </p>
                  )}
                  {observation.locator && (
                    <p>Evidence: {observation.locator}</p>
                  )}
                </li>
              ))}
            </ul>
          </details>
        ))}
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {canAccept && (
            <button
              type="button"
              className="studio-tool-button"
              disabled={disabled || Boolean(error)}
              onClick={() => void request('accept')}
            >
              {busy === 'accept' ? 'Saving…' : 'Accept this report'}
            </button>
          )}
          <button
            type="button"
            className="studio-tool-button"
            disabled={disabled}
            onClick={() => void request('refresh')}
          >
            {busy === 'refresh' ? 'Refreshing…' : 'Refresh report'}
          </button>
          {[
            'needs_input',
            'needs_review',
            'exhausted',
            'awaiting_owner',
          ].includes(current.status) && (
            <button
              type="button"
              className="studio-tool-button"
              disabled={disabled || Boolean(error)}
              onClick={() => void request('close')}
            >
              {busy === 'close' ? 'Closing…' : 'Close task'}
            </button>
          )}
        </div>
      </div>
    </>
  );
}
