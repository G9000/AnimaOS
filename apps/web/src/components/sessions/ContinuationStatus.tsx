import { useCallback } from 'react';
import type { RunStatus } from '@animaos/sdk';
import { useResource } from '../../hooks/useResource';
import { daemon } from '../../lib/daemon-api';
import type { ResourceState } from '../../lib/resource';

const MAX_READS = 60;

const labels: Record<RunStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  awaiting_approval: 'Waiting for approval',
  completed: 'Finished',
  failed: 'Needs attention',
  cancelled: 'Stopped',
  interrupted: 'Needs attention',
};

const isActive = (status?: RunStatus) =>
  status === 'queued' || status === 'running' || status === 'awaiting_approval';

const nextRead = ({ data, error, reads }: ResourceState<RunStatus>) =>
  error === undefined && isActive(data) && reads < MAX_READS ? 5000 : null;

export function ContinuationStatus({
  agentId,
  runId,
}: {
  agentId: string;
  runId: string;
}) {
  const load = useCallback(
    async (signal: AbortSignal) =>
      (await daemon.runs.get(agentId, runId, { signal })).status,
    [agentId, runId],
  );
  const { data, error, reads, restart } = useResource<RunStatus>(load, {
    nextRead,
  });
  const failed = error !== undefined;
  const status = failed ? undefined : data;
  const pollingPaused = reads >= MAX_READS && isActive(status);

  return (
    <section aria-label="Continuation status">
      <p role="status">
        Continuation saved. Follow the new attempt in this chat.
      </p>
      {status && <p>{labels[status]}</p>}
      {!status && !failed && <p>Checking continuation…</p>}
      {failed && (
        <p role="alert">
          Could not check the continuation:{' '}
          {error instanceof Error ? error.message : String(error)}
        </p>
      )}
      {pollingPaused && (
        <p>Automatic status checks paused. Refresh to check again.</p>
      )}
      <button className="studio-tool-button" onClick={restart}>
        Refresh continuation
      </button>
    </section>
  );
}
