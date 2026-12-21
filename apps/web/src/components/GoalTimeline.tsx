import type { ChatGoal, ChatGoalEvent } from '@animaos/sdk';

const actors = { agent: 'Agent', owner: 'You', system: 'System' };
const statuses = {
  foreground: 'In focus',
  waiting: 'Waiting',
  needs_attention: 'Needs attention',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

function eventOrder(a: ChatGoalEvent, b: ChatGoalEvent) {
  return a.atMs - b.atMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function GoalTimeline({ goal, expanded = false }: { goal?: ChatGoal; expanded?: boolean }) {
  if (!goal) return null;
  const progress = goal.progress;
  const events = [...(progress?.timeline ?? [])].sort(eventOrder);
  const checked = events.filter((event) => event.checked);
  const decisions = events.filter((event) => event.needsDecision);
  const remaining = progress?.remaining ?? [];
  return (
    <details
      open={expanded}
      className="min-w-0 space-y-3 break-words rounded-xl border border-line bg-surface p-3 text-sm"
    >
      <summary className="cursor-pointer font-semibold">
        {!expanded && <span className="text-ink-3">Goal · </span>}
        {goal.objective} <span className="font-normal text-ink-3">· {statuses[goal.status]}</span>
      </summary>
      <dl className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <dt className="font-semibold">Original request</dt>
          <dd className="max-h-36 overflow-auto whitespace-pre-wrap">
            {progress?.originalRequest ?? 'Unavailable for this goal'}
          </dd>
        </div>
        <div>
          <dt className="font-semibold">Current step</dt>
          <dd>{progress ? (progress.currentStep ?? 'None') : goal.nextStep || 'Unavailable'}</dd>
        </div>
        <div>
          <dt className="font-semibold">Who acts next</dt>
          <dd>{progress?.actor ? actors[progress.actor] : 'No one assigned'}</dd>
        </div>
        <div>
          <dt className="font-semibold">Open decisions</dt>
          <dd>
            {decisions.length ? (
              <ul>
                {decisions.map((event) => (
                  <li key={event.id}>
                    {event.label} · {event.status.replace(/_/g, ' ')}
                  </li>
                ))}
              </ul>
            ) : (
              'None recorded'
            )}
          </dd>
        </div>
        <div>
          <dt className="font-semibold">Remaining work</dt>
          <dd className="whitespace-pre-wrap">{remaining.join('\n') || 'None recorded'}</dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="font-semibold">Checked results</dt>
          <dd>
            {checked.length ? (
              <ul className="max-h-40 space-y-1 overflow-auto">
                {checked.map((event) => (
                  <li key={event.id}>
                    {event.label}
                    {event.result && <> · {event.result}</>}
                  </li>
                ))}
              </ul>
            ) : (
              'None recorded'
            )}
          </dd>
        </div>
      </dl>
      <details>
        <summary className="cursor-pointer font-semibold">Timeline ({events.length})</summary>
        {!!progress?.omitted && <p>{progress.omitted} more events omitted</p>}
        <ol className="mt-2 max-h-72 space-y-2 overflow-auto border-l border-line pl-3">
          {events.map((event) => (
            <li key={event.id}>
              <p className="text-xs text-ink-3">
                {new Date(event.atMs).toLocaleString()} · {actors[event.actor]} ·{' '}
                {event.status.replace(/_/g, ' ')}
              </p>
              {event.label}
              {event.result && <p className="whitespace-pre-wrap">{event.result}</p>}
            </li>
          ))}
        </ol>
      </details>
    </details>
  );
}
