import { useState } from 'react';
import type { ArchivedAgent } from '@animaos/sdk';
import { Button } from '@ui-sdk/react/button';
import { useResource } from '../../hooks/useResource';
import { daemon } from '../../lib/daemon-api';
import './agent-management.css';

const NONE: ArchivedAgent[] = [];

const loadArchived = () =>
  daemon.archivedAgents().catch(() => {
    throw new Error('Could not check for archived agents.');
  });

export function ArchivedAgents({
  onRestored,
  disabled,
}: {
  onRestored: (id: string) => void | Promise<void>;
  disabled?: boolean;
}) {
  const {
    data: agents = NONE,
    error,
    refresh,
    setData,
    setError,
  } = useResource(loadArchived);
  const [busy, setBusy] = useState<string | null>(null);

  const recover = async ({ id, pendingErasure }: ArchivedAgent) => {
    if (busy || disabled) return;
    setBusy(id);
    setError(undefined);
    try {
      if (pendingErasure) {
        await daemon.deleteAgent(id);
      } else {
        await daemon.setAgentArchived(id, false);
        await onRestored(id);
      }
      setData((list) => list?.filter((item) => item.id !== id));
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  if (!agents.length && error === undefined) return null;
  return (
    <section
      className="agent-archive"
      aria-label="Archived agents"
      data-agent-hidden
    >
      <strong>Archived agents</strong>
      {agents.map((agent) => (
        <div key={agent.id}>
          <span>
            {agent.name || agent.id}
            {agent.pendingErasure && (
              <small>Local deletion is incomplete.</small>
            )}
          </span>
          <Button
            type="button"
            className={
              agent.pendingErasure ? 'ui-button is-danger' : 'ui-button'
            }
            disabled={disabled || !!busy}
            onClick={() => void recover(agent)}
          >
            {busy === agent.id
              ? 'Working…'
              : agent.pendingErasure
                ? 'Resume cleanup'
                : 'Restore'}
          </Button>
        </div>
      ))}
      {error !== undefined && (
        <div>
          <span role="alert">
            {error instanceof Error ? error.message : String(error)}
          </span>
          <Button
            type="button"
            className="ui-button"
            disabled={disabled || !!busy}
            onClick={() => {
              setError(undefined);
              refresh();
            }}
          >
            Refresh
          </Button>
        </div>
      )}
    </section>
  );
}
