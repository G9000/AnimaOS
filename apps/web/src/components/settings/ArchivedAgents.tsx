import { useEffect, useState } from 'react';
import type { ArchivedAgent } from '@animaos/sdk';
import { Button } from '@ui-sdk/react/button';
import { daemon } from '../../lib/daemon-api';
import './agent-management.css';

export function ArchivedAgents({
  onRestored,
  disabled,
}: {
  onRestored: (id: string) => void | Promise<void>;
  disabled?: boolean;
}) {
  const [agents, setAgents] = useState<ArchivedAgent[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void daemon.archivedAgents().then(
      (list) => {
        if (active) setAgents(list);
      },
      () => {
        if (active) setError('Could not check for archived agents.');
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);

  const recover = async ({ id, pendingErasure }: ArchivedAgent) => {
    if (busy || disabled) return;
    setBusy(id);
    setError(null);
    try {
      if (pendingErasure) {
        await daemon.deleteAgent(id);
      } else {
        await daemon.setAgentArchived(id, false);
        await onRestored(id);
      }
      setAgents((list) => list.filter((item) => item.id !== id));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(null);
    }
  };

  if (!agents.length && !error) return null;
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
      {error && (
        <div>
          <span role="alert">{error}</span>
          <Button
            type="button"
            className="ui-button"
            disabled={disabled || !!busy}
            onClick={() => {
              setError(null);
              setAttempt((n) => n + 1);
            }}
          >
            Refresh
          </Button>
        </div>
      )}
    </section>
  );
}
