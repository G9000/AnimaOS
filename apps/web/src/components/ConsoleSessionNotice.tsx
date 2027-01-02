import { useCallback } from 'react';

import { useResource } from '../hooks/useResource';
import { LAUNCH_CODE_SPENT_WARNING, type ConsoleSessionClaim } from '../lib/console-session';
import { ErrorBanner } from './ui-bits';

export function ConsoleSessionNotice({
  claim,
}: {
  claim: Promise<ConsoleSessionClaim>;
}) {
  const load = useCallback(() => claim, [claim]);
  const { data: outcome, setData } = useResource(load);
  const warning =
    outcome?.kind === 'refused' && outcome.warning === LAUNCH_CODE_SPENT_WARNING
      ? outcome.warning
      : null;

  if (!warning) return null;
  return (
    <div
      role="alert"
      className="absolute inset-x-0 top-3 z-50 mx-auto w-full max-w-xl px-4"
    >
      <ErrorBanner message={warning} onDismiss={() => setData(undefined)} />
    </div>
  );
}
