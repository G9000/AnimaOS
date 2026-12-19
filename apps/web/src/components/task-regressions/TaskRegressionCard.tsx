import type { TaskRegressionReport } from '@animaos/sdk';
import { ghostBtnCls } from '../ui-bits';

const sides = ['baseline', 'candidate'] as const;
const measures = [
  ['Tasks completed', 'tasksCompleted'],
  ['Exact replies', 'exactReplies'],
  ['Strict passes', 'correct'],
] as const;

function readAttempts(
  report: TaskRegressionReport,
  side: (typeof sides)[number],
) {
  const rows = report.observations.filter((row) => row.variant === side);
  if (!rows.length || rows.length !== report.comparison?.[side].trials) {
    return null;
  }
  let total = 0;
  for (const row of rows) {
    if (row.writeOnlyReadAttempts == null) return null;
    total += row.writeOnlyReadAttempts;
  }
  return total;
}

/** Private owner presentation; never serialize this report into actor messages. */
export function TaskRegressionCard({
  report,
  busy = false,
  onRefresh,
  onCancel,
}: {
  report: TaskRegressionReport;
  busy?: boolean;
  onRefresh: () => void;
  onCancel: () => void;
}) {
  const comparison = report.comparison;
  const scored =
    report.status === 'completed' &&
    report.completedTrials === report.plannedTrials &&
    comparison?.matrixComplete;
  const attempts = scored ? sides.map((side) => readAttempts(report, side)) : [];
  const failures = scored
    ? comparison.trials.filter((trial) => trial.failures.length > 0)
    : [];
  return (
    <article
      aria-label="Task comparison report"
      className="space-y-3 rounded-xl border border-line bg-surface-2 p-4 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>{report.suite.name}</strong>
        <span role="status">{report.status}</span>
      </div>
      <p className="break-all text-xs text-ink-3">Report {report.id}</p>
      <p>
        {report.completedTrials} / {report.plannedTrials} trials completed
      </p>
      {report.evidenceScope === 'runtimePlumbing' ? (
        <p>Runtime plumbing evidence only.</p>
      ) : (
        <p>
          Selected-model tasks with deterministic file and mock-state checks.
        </p>
      )}
      {scored ? (
        <div className="space-y-2">
          <table
            aria-label="Task scores"
            className="w-full text-right tabular-nums"
          >
            <thead>
              <tr>
                <th scope="col" className="text-left">
                  Measure
                </th>
                <th scope="col">Baseline</th>
                <th scope="col">Candidate</th>
              </tr>
            </thead>
            <tbody>
              {measures.map(([label, key]) => (
                <tr key={key} className="border-t border-line">
                  <th scope="row" className="py-1 text-left font-normal">
                    {label}
                  </th>
                  {sides.map((variant) => {
                    const side = comparison[variant];
                    const count = side[key];
                    return (
                      <td key={variant}>
                        {count == null
                          ? 'Not reported'
                          : `${count} / ${side.trials}`}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {attempts.some((count) => count != null) && (
                <tr className="border-t border-line">
                  <th scope="row" className="py-1 text-left font-normal">
                    Read attempts on write-only files
                  </th>
                  {sides.map((side, index) => (
                    <td key={side}>{attempts[index] ?? 'Not reported'}</td>
                  ))}
                </tr>
              )}
            </tbody>
          </table>
          <p className="text-xs text-ink-3">
            A task is complete when the run succeeds, files and simulated
            actions match, and the required answer stands alone at the end.
            Exact replies match the full text regardless of task outcome. A
            strict pass requires both. Counts include every repetition.
          </p>
        </div>
      ) : (
        <p>Complete task matrix unavailable; no task pass conclusion.</p>
      )}
      <p>
        {report.usageComplete
          ? 'Provider usage reported.'
          : 'Usage incomplete; remaining provider usage is unknown.'}
      </p>
      {comparison && (
        <p className="text-xs text-ink-3">
          Known tokens — baseline:{' '}
          {comparison.baseline.metrics.knownUsage?.total_tokens ??
            'not reported'}
          ; candidate:{' '}
          {comparison.candidate.metrics.knownUsage?.total_tokens ??
            'not reported'}
          . Unknown-usage calls:{' '}
          {comparison.baseline.metrics.unknownUsageCalls +
            comparison.candidate.metrics.unknownUsageCalls}
          .
        </p>
      )}
      {report.status !== 'running' && report.retiredAtMs === null && (
        <p className="text-xs text-ink-3">
          Provider work may still be settling; cancellation does not establish
          zero usage.
        </p>
      )}
      {!!failures.length && (
        <details>
          <summary className="cursor-pointer">
            Strict check failures ({failures.length})
          </summary>
          <ul className="mt-2 space-y-2 break-words">
            {failures.slice(0, 20).map((trial) => (
              <li
                key={`${trial.fixtureId}:${trial.repetition}:${trial.variant}`}
              >
                {trial.fixtureId} · repetition {trial.repetition} ·{' '}
                {trial.variant}: {trial.failures.join('; ')}
                {trial.taskCompleted != null && trial.exactReply != null && (
                  <p className="text-xs text-ink-3">
                    {trial.taskCompleted ? 'Task completed' : 'Task incomplete'}{' '}
                    · {trial.exactReply ? 'Exact reply' : 'Reply differed'}
                  </p>
                )}
              </li>
            ))}
          </ul>
          {failures.length > 20 && (
            <p>{failures.length - 20} more failed trials in this report.</p>
          )}
        </details>
      )}
      <details>
        <summary className="cursor-pointer">Pinned versions</summary>
        <dl className="mt-2 space-y-2 break-all text-xs text-ink-3">
          <div>
            <dt>Suite</dt>
            <dd>{report.suite.digest}</dd>
          </div>
          {(['baseline', 'candidate'] as const).map((variant) => (
            <div key={variant}>
              <dt>{variant === 'baseline' ? 'Baseline' : 'Candidate'}</dt>
              <dd>
                {report[variant].provider} / {report[variant].model} ·{' '}
                {report[variant].toolPolicy}
              </dd>
              <dd>
                Selected: {report[variant].agentId} ·{' '}
                {report[variant].configDigest}
              </dd>
              <dd>Effective: {report[variant].effectiveConfigDigest}</dd>
            </div>
          ))}
          <div>
            <dt>Evaluator</dt>
            <dd>{report.evaluatorDigest}</dd>
          </div>
          <div>
            <dt>Tool implementation</dt>
            <dd>{report.toolImplementationDigest}</dd>
          </div>
          <div>
            <dt>Host source</dt>
            <dd>{report.hostSourceDigest}</dd>
          </div>
          <div>
            <dt>Plan</dt>
            <dd>{report.planDigest}</dd>
          </div>
        </dl>
      </details>
      {report.error && (
        <p role="alert" className="text-danger">
          {report.error}
        </p>
      )}
      {!!report.limitations.length && (
        <ul className="space-y-1 text-xs text-ink-3">
          {Array.from(new Set(report.limitations)).map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
      <p className="text-xs text-ink-3">
        This evidence does not establish document rendering, spreadsheet
        calculation, or general model quality. Reports do not approve changes.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={ghostBtnCls}
          disabled={busy}
          onClick={onRefresh}
        >
          Refresh report
        </button>
        {report.status === 'running' && (
          <button
            type="button"
            className={ghostBtnCls}
            disabled={busy}
            onClick={onCancel}
          >
            Cancel comparison
          </button>
        )}
      </div>
    </article>
  );
}
