import { useMemo, useState } from 'react';
import {
  SharedConversationClient,
  type SharedConversation as SharedConversationInfo,
  type SharedConversationPage,
} from '@animaos/sdk';
import { ConsoleEntry } from '../ConsoleEntry';
import './conversation-sharing.css';
import { useResource } from '../../hooks/useResource';

// Why: this must mount before any owner sign-in or SDK call.
export function SharedConversation({
  shareId,
  baseUrl = '',
}: {
  shareId: string;
  baseUrl?: string;
}) {
  return (
    <ViewerAccess
      key={`${baseUrl}:${shareId}`}
      shareId={shareId}
      baseUrl={baseUrl}
    />
  );
}

interface SharedRead {
  info: SharedConversationInfo;
  page: SharedConversationPage;
}

function ViewerAccess({
  shareId,
  baseUrl,
}: {
  shareId: string;
  baseUrl: string;
}) {
  const [viewerId, setViewerId] = useState('');
  const [secret, setSecret] = useState('');
  const [client, setClient] = useState<SharedConversationClient | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const load = useMemo(
    () =>
      client &&
      (async (signal: AbortSignal): Promise<SharedRead> => {
        const [info, page] = await Promise.all([
          client.get(shareId, signal),
          client.messages(shareId, { signal }),
        ]);
        return { info, page };
      }),
    [client, shareId],
  );
  const shared = useResource(load);
  const { info, page } = shared.data ?? {};
  const busy = shared.loading || loadingEarlier;
  const error =
    shared.error === undefined
      ? null
      : shared.error instanceof Error
        ? shared.error.message
        : 'The shared conversation could not be loaded.';

  const signOut = () => {
    setClient(null);
    setLoadingEarlier(false);
    setSecret('');
    setViewerId('');
  };

  const loadEarlier = async () => {
    if (!client || !page?.nextBefore || busy) return;
    setLoadingEarlier(true);
    shared.setError(undefined);
    try {
      const earlier = await client.messages(shareId, {
        before: page.nextBefore,
      });
      shared.setData(
        (known) =>
          known && {
            ...known,
            page: {
              ...earlier,
              messages: [
                ...earlier.messages,
                ...known.page.messages.filter(
                  (message) =>
                    !earlier.messages.some((old) => old.id === message.id),
                ),
              ],
            },
          },
      );
    } catch (failure) {
      shared.setData(undefined);
      shared.setError(failure);
    } finally {
      if (shared.isCurrent()) setLoadingEarlier(false);
    }
  };

  return (
    <ConsoleEntry title={info?.title ?? 'Shared conversation'} reading={client !== null}>
      <p className="share-scope">
        Read-only access to one conversation. Attachments, tool output, and
        private activity are omitted.
      </p>
      {!client ? (
        <form
          className="share-login"
          onSubmit={(event) => {
            event.preventDefault();
            if (!viewerId.trim() || !secret.trim()) return;
            setClient(
              new SharedConversationClient({
                baseUrl,
                viewerId: viewerId.trim(),
                secret: secret.trim(),
              }),
            );
            setSecret('');
          }}
        >
          <p>
            Enter the viewer ID and secret the owner gave you separately from
            this link.
          </p>
          <label>
            Viewer ID
            <input
              className="field"
              value={viewerId}
              onChange={(event) => setViewerId(event.target.value)}
              autoComplete="off"
              required
            />
          </label>
          <label>
            Viewer secret
            <input
              className="field"
              type="password"
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              autoComplete="off"
              required
            />
          </label>
          <button
            type="submit"
            className="ui-button is-primary"
            disabled={!viewerId.trim() || !secret.trim()}
          >
            Open conversation
          </button>
        </form>
      ) : (
        <>
          <div className="share-viewer-controls">
            <span>
              {info ? `Viewing as ${info.viewerName}` : 'Viewer access'}
            </span>
            <button
              type="button"
              className="ui-button"
              disabled={busy}
              onClick={shared.restart}
              aria-label="Refresh conversation"
            >
              Refresh
            </button>
            <button
              type="button"
              className="ui-button"
              onClick={signOut}
            >
              Sign out
            </button>
          </div>
          {page?.nextBefore && (
            <button
              type="button"
              className="ui-button"
              disabled={busy}
              onClick={() => void loadEarlier()}
            >
              Load earlier messages
            </button>
          )}
          <section
            className="share-transcript"
            aria-label="Shared transcript"
            aria-busy={busy}
          >
            {page?.messages.map((message) => (
              <article key={message.id} data-role={message.role}>
                <strong>
                  {message.role === 'user' ? 'User' : 'Assistant'}
                </strong>
                <p>{message.text}</p>
              </article>
            ))}
            {page?.messages.length === 0 && (
              <p>No user or assistant text in this page.</p>
            )}
          </section>
        </>
      )}
      {busy && <p role="status">Loading conversation…</p>}
      {error && <p role="alert">{error}</p>}
    </ConsoleEntry>
  );
}
