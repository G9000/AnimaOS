import { useSyncExternalStore } from 'react';
import { lazyView } from '../lib/lazy-view';
import { SharedConversation } from '../components/sessions/SharedConversation';
import { claimConsoleSession } from '../lib/console-session';
import { ConsoleEntry } from '../components/ConsoleEntry';
import { OwnerApiKeyGate } from '../components/OwnerApiKeyGate';
import { clearOwnerApiKey, ownerApiKeyHeaders } from '../lib/owner-api-key';
import { isViewerHash } from '../lib/hash-route';

const App = lazyView(
  async () => (await import('./app')).App,
  <ConsoleEntry title="Open your Anima console" checking>
    <p role="status">Loading console…</p>
  </ConsoleEntry>,
);

let ownerClaim: ReturnType<typeof claimConsoleSession> | undefined;
const currentHash = () => window.location.hash;
const dropOwnerKeyOnViewer = () => {
  if (isViewerHash(currentHash())) clearOwnerApiKey();
};
const subscribe = (notify: () => void) => {
  const update = () => {
    dropOwnerKeyOnViewer();
    notify();
  };
  dropOwnerKeyOnViewer();
  window.addEventListener('hashchange', update);
  return () => window.removeEventListener('hashchange', update);
};

// Why: a viewer route must not mount owner sign-in, transport or tool UI.
export function AppEntry() {
  const hash = useSyncExternalStore(subscribe, currentHash, () => '');
  if (isViewerHash(hash)) {
    const id = /^#\/shared\/(share-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.exec(hash)?.[1];
    return id ? (
      <SharedConversation key={id} shareId={id} />
    ) : (
      <ConsoleEntry title="Shared conversation">
        <p role="alert">This shared conversation link is invalid.</p>
      </ConsoleEntry>
    );
  }
  ownerClaim ??= claimConsoleSession(window, (url, init) => globalThis.fetch(url, {
    ...init,
    headers: {
      ...ownerApiKeyHeaders(),
      ...Object.fromEntries(new Headers(init?.headers).entries()),
      'x-anima-remember-browser': '1',
    },
  }));
  return (
    <OwnerApiKeyGate sessionClaim={ownerClaim}>
      <App consoleClaim={ownerClaim} />
    </OwnerApiKeyGate>
  );
}
