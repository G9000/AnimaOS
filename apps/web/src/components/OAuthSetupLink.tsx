import { createContext, useContext } from 'react';

export type OAuthProvider = 'google' | 'microsoft';

export const OAuthSetupContext = createContext<
  ((provider: OAuthProvider) => void) | null
>(null);

export function OAuthSetupLink({
  provider,
  lead,
}: {
  provider: OAuthProvider;
  lead?: string;
}) {
  const open = useContext(OAuthSetupContext);
  const name = provider === 'google' ? 'Google' : 'Microsoft';
  return (
    <div className="connections-setup-hint">
      <p>{lead ?? `Connecting needs your ${name} app credentials first.`}</p>
      {open && (
        <button type="button" onClick={() => open(provider)}>
          Add {name} credentials
        </button>
      )}
    </div>
  );
}
