import { useCallback, useState } from 'react';
import type { ConversationShareCreated, ConversationShareGrant } from '@animaos/sdk';
import { useResource } from '../../hooks/useResource';
import { chatSharesApi } from '../../lib/daemon-api';
import { useModalDialog } from '../../hooks/useModalDialog';
import { XIcon } from '../icons';
import './conversation-sharing.css';

export function shareConversationUrl(shareId: string): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = `/shared/${encodeURIComponent(shareId)}`;
  return url.toString();
}

export function ShareConversationDialog(props: { agentId: string; sessionId: string; title: string; clearGeneration: number; onClose: () => void }) {
  return <ShareAccess key={`${props.agentId}:${props.sessionId}:${props.clearGeneration}`} {...props} />;
}

function showCredential(section: HTMLElement | null) {
  section?.focus({ preventScroll: true });
  section?.scrollIntoView?.({ block: 'start' });
}

function ShareAccess({ agentId, sessionId, title, clearGeneration, onClose }: { agentId: string; sessionId: string; title: string; clearGeneration: number; onClose: () => void }) {
  const dialog = useModalDialog();
  const load = useCallback(
    async (signal: AbortSignal): Promise<ConversationShareGrant[]> =>
      (await chatSharesApi.list(agentId, sessionId, signal)).grants,
    [agentId, sessionId],
  );
  const { data: grants = null, error: failure, isCurrent, setData, setError } = useResource(load);
  const error = failure === undefined ? null : typeof failure === 'string' ? failure : failure instanceof Error ? failure.message : 'Viewer access could not be loaded.';
  const [viewerName, setViewerName] = useState('');
  const [created, setCreated] = useState<ConversationShareCreated | null>(null);
  const [busy, setBusy] = useState(false);

  const issue = async () => {
    if (busy || !viewerName.trim()) return;
    setBusy(true); setError(undefined); setCreated(null);
    try {
      const result = await chatSharesApi.create(agentId, sessionId, { viewerName: viewerName.trim(), clearGeneration });
      if (!isCurrent()) return;
      setCreated(result); setViewerName(''); setData((known) => [...(known ?? []), result.grant]);
    } catch (failure) { setError(failure instanceof Error ? failure : 'Viewer access could not be created.'); }
    finally { setBusy(false); }
  };

  const revoke = async (shareId: string) => {
    if (busy) return;
    setBusy(true); setError(undefined);
    try {
      const result = await chatSharesApi.revoke(agentId, sessionId, shareId);
      if (!isCurrent()) return;
      setData(result.grants); if (created?.grant.id === shareId) setCreated(null);
    } catch (failure) { setError(failure instanceof Error ? failure : 'Viewer access could not be revoked.'); }
    finally { setBusy(false); }
  };

  const copy = async (value: string) => {
    try { await navigator.clipboard.writeText(value); }
    catch { setError('Copy is unavailable. Select and copy the displayed value.'); }
  };

  return (
    <dialog
      ref={dialog}
      className="share-dialog"
      aria-modal="true"
      aria-labelledby="share-title"
      onCancel={onClose}
    >
      <header>
        <h2 id="share-title">Share conversation</h2>
        <button type="button" className="ui-button is-quiet" aria-label="Close sharing" onClick={onClose}>
          <XIcon size={16} />
        </button>
      </header>
      <p>
        Give a viewer read-only access to “{title}”. Only user and assistant text
        is shared. Attachments, tool output, and private activity are omitted.
      </p>
      <p>
        Access includes future messages in this chat until you revoke it or
        clear the chat. The viewer’s browser must reach this Anima installation.
      </p>
      <form onSubmit={(event) => { event.preventDefault(); void issue(); }}>
        <label>
          Viewer name
          <input
            className="field"
            value={viewerName}
            maxLength={80}
            onChange={(event) => setViewerName(event.target.value)}
            placeholder="Name for this viewer"
            required
          />
        </label>
        <button type="submit" className="ui-button is-primary" disabled={busy || !viewerName.trim()}>
          Create viewer access
        </button>
      </form>
      {created && (
        <section ref={showCredential} tabIndex={-1} className="share-new-credential" aria-label="New viewer access">
          <strong role="status">Copy the secret now. It is shown only once.</strong>
          <label>Share link<input className="field" readOnly value={shareConversationUrl(created.grant.id)} /></label>
          <button type="button" className="ui-button" onClick={() => void copy(shareConversationUrl(created.grant.id))}>
            Copy share link
          </button>
          <label>Viewer ID<input className="field" readOnly value={created.grant.viewerId} /></label>
          <label>Viewer secret<input className="field" readOnly value={created.secret} /></label>
          <button
            type="button"
            className="ui-button"
            onClick={() => void copy(`Viewer ID: ${created.grant.viewerId}\nViewer secret: ${created.secret}`)}
          >
            Copy viewer credentials
          </button>
          <p>The link contains no secret. Give the viewer their ID and secret separately.</p>
        </section>
      )}
      <section aria-label="Conversation viewers">
        <h3>Viewers</h3>
        {grants === null && !error && <p>Loading viewers…</p>}
        {grants?.length === 0 && <p>No viewers have access.</p>}
        {grants?.map((grant) => (
          <div className="share-viewer" key={grant.id}>
            <span>
              <strong>{grant.viewerName}</strong>
              <small>{grant.active ? 'Read-only access' : 'Access ended'}</small>
            </span>
            {grant.active && (
              <>
                <button
                  type="button"
                  className="ui-button"
                  aria-label={`Copy link for ${grant.viewerName}`}
                  onClick={() => void copy(shareConversationUrl(grant.id))}
                >
                  Copy link
                </button>
                <button
                  type="button"
                  className="ui-button is-danger"
                  disabled={busy}
                  aria-label={`Revoke ${grant.viewerName}`}
                  onClick={() => void revoke(grant.id)}
                >
                  Revoke
                </button>
              </>
            )}
          </div>
        ))}
      </section>
      {error && <p role="alert">{error}</p>}
    </dialog>
  );
}
