import '../workspace.css';
import { ViewHarness } from '../ViewHarness';
import { ConsoleSessionNotice } from '../components/ConsoleSessionNotice';
import type { ConsoleSessionClaim } from '../lib/console-session';

export function App({
  consoleClaim,
}: {
  consoleClaim?: Promise<ConsoleSessionClaim>;
}) {
  return (
    <div className="app-viewport safe-app-frame relative flex flex-col overflow-hidden bg-abyss font-sans text-ink antialiased">
      {consoleClaim && <ConsoleSessionNotice claim={consoleClaim} />}
      <ViewHarness />
    </div>
  );
}
