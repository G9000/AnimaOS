import { useCallback } from 'react';
import { DaemonHttpError, type Automation } from '@animaos/sdk';

import { COMPANION_UNREACHABLE, formatWhen } from '../../lib/approvals';
import { RUN_OUTCOME_LABELS } from '../../lib/automations';
import type { AutomationCardActions } from '../../lib/automation-cards';
import { useResource } from '../../hooks/useResource';
import { DeliveryReceipt } from './DeliveryReceipt';
import { daemon } from '../../lib/daemon-api';
import { revealInvisible } from '../../lib/skills';

export type ShowInChat = (target: {
  automationId: string;
  runId?: string | null;
}) => void;

export function AutomationHistory({
  agentId,
  automation,
  version,
  online,
  onResend,
  onClose,
  onShowInChat,
}: {
  agentId: string;
  automation: Automation;
  version: number;
  online: boolean;
  onResend?: AutomationCardActions['onResend'];
  onClose: () => void;
  onShowInChat: ShowInChat;
}) {
  const contentKey = JSON.stringify([agentId, automation.id, version, online]);

  return (
    <aside
      className="automation-history"
      aria-label={`History of ${revealInvisible(automation.name).text}`}
    >
      <div className="automation-history-header">
        <h3>History</h3>
        <button type="button" className="studio-tool-button" onClick={onClose}>
          Close history
        </button>
      </div>
      <AutomationHistoryContent
        key={contentKey}
        agentId={agentId}
        automation={automation}
        online={online}
        onResend={onResend}
        onShowInChat={onShowInChat}
      />
    </aside>
  );
}

function AutomationHistoryContent({
  agentId,
  automation,
  online,
  onResend,
  onShowInChat,
}: {
  agentId: string;
  automation: Automation;
  online: boolean;
  onResend?: AutomationCardActions['onResend'];
  onShowInChat: ShowInChat;
}) {
  const load = useCallback(
    (signal: AbortSignal) =>
      daemon.automationHistory(agentId, automation.id, { signal }),
    [agentId, automation.id],
  );
  const { data: runs, error: failure } = useResource(online ? load : null);
  const error =
    failure === undefined
      ? null
      : failure instanceof DaemonHttpError
        ? failure.message
        : COMPANION_UNREACHABLE;

  if (!online)
    return <p className="automations-empty">History is unavailable offline.</p>;

  return (
    <>
      {error && (
        <p className="automations-error" role="alert">
          {error}
        </p>
      )}
      {!runs && !error && <p className="automations-empty">Loading…</p>}
      {runs?.length === 0 && (
        <p className="automations-empty">It has not run yet.</p>
      )}
      {runs && runs.length > 0 && (
        <ul className="automation-history-list">
          {runs.map((run) => (
            <li key={run.id} className="automation-history-run">
              <span>{formatWhen(run.firedAtMs)}</span>
              {run.outcome === 'failed' &&
              run.errorCode === 'schedule_run_interrupted' ? (
                <>
                  <span data-outcome="failed">Needs review</span>
                  <p>
                    Some actions may have already happened. Check what it did in
                    the main chat, and anything it touched, before using Run now
                    or Resume.
                  </p>
                </>
              ) : (
                <span data-outcome={run.outcome}>
                  {RUN_OUTCOME_LABELS[run.outcome]}
                </span>
              )}
              {run.outcome !== 'silent' && (
                <DeliveryReceipt
                  automation={automation}
                  online={online}
                  onResend={onResend}
                  event={automation.deliveries?.find(
                    (event) => event.occurrenceId === run.id,
                  )}
                />
              )}
              {run.manual && <span className="automation-badge">Run now</span>}
              {run.errorCode && <code>{run.errorCode}</code>}
              {run.outcome !== 'silent' && (
                <button
                  type="button"
                  className="studio-tool-button"
                  onClick={() =>
                    onShowInChat({
                      automationId: automation.id,
                      runId: run.runId,
                    })
                  }
                >
                  Show in chat
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
