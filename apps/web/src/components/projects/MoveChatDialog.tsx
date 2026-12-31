import { useEffect, useState } from 'react';
import { Button } from '@ui-sdk/react/button';
import type { ProjectSummary, Session } from '@animaos/sdk';
import { useModalDialog } from '../../hooks/useModalDialog';
import { daemon } from '../../lib/daemon-api';
import './projects.css';

export function canMoveProjectChat(session: Session): boolean {
  return (
    session.kind === 'chat' &&
    !session.mainChat &&
    !session.parentRunId &&
    ['web', 'api', 'import'].includes(session.origin) &&
    session.activeRuns === 0
  );
}

export function MoveChatDialog({
  session,
  onClose,
  onMoved,
  onOpenProjects,
}: {
  session: Session;
  onClose: () => void;
  onMoved: (session: Session) => void;
  onOpenProjects: () => void;
}) {
  const dialog = useModalDialog();
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [selected, setSelected] = useState(session.projectId ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const control = new AbortController();
    void daemon.projects.list(session.agentId, { signal: control.signal }).then(
      (items) => {
        if (!control.signal.aborted) setProjects(items);
      },
      (failure: unknown) => {
        if (!control.signal.aborted) {
          setError(
            failure instanceof Error ? failure.message : String(failure),
          );
        }
      },
    );
    return () => control.abort();
  }, [session.agentId]);

  const destination = projects?.find((project) => project.id === selected);
  const canMove =
    canMoveProjectChat(session) &&
    selected !== (session.projectId ?? '') &&
    (!selected || !!destination);
  const empty = projects?.length === 0 && !session.projectId;

  async function move() {
    if (busy || !canMove) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await daemon.setSessionProject(
        session.agentId,
        session.id,
        {
          projectId: selected || null,
          expectedBindingRevision: session.projectBindingRevision ?? 0,
          ...(destination
            ? { expectedProjectRevision: destination.revision }
            : {}),
        },
      );
      onMoved(updated);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="ui-dialog project-move"
      aria-modal="true"
      aria-labelledby="move-chat-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onKeyDown={(event) => {
        // History has its own document-level keyboard handler.
        if (event.key === 'Tab' || event.key === 'Escape')
          event.stopPropagation();
      }}
    >
      <h2 id="move-chat-title">Move chat to project</h2>
      {empty ? (
        <p>
          No projects are available for this agent. Create one or add the agent
          to an existing project, then return to this chat.
        </p>
      ) : projects ? (
        <>
          <p>
            “{session.title}” stays with its current agent.
            {session.projectId &&
              ' Pins from this chat will no longer be available in the previous project.'}
          </p>
          <label>
            Project
            <select
              className="field"
              autoFocus
              disabled={busy}
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
            >
              {session.projectId ? (
                <option value="">No project</option>
              ) : (
                <option value="" disabled>
                  Choose a project
                </option>
              )}
              {session.projectId &&
                !projects.some((item) => item.id === session.projectId) && (
                  <option value={session.projectId}>Current project</option>
                )}
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.title}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : !error ? (
        <p role="status">Loading projects…</p>
      ) : null}
      {error && <p role="alert">{error}</p>}
      <div className="ui-dialog-actions">
        <Button className="ui-button" disabled={busy} onClick={onClose}>
          {error && !projects ? 'Close' : 'Cancel'}
        </Button>
        {empty ? (
          <Button
            className="ui-button is-primary"
            onClick={() => {
              onClose();
              onOpenProjects();
            }}
          >
            Open projects
          </Button>
        ) : (
          projects && (
            <Button
              className="ui-button is-primary"
              disabled={busy || !canMove}
              onClick={move}
            >
              {busy ? 'Moving…' : 'Move chat'}
            </Button>
          )
        )}
      </div>
    </dialog>
  );
}
