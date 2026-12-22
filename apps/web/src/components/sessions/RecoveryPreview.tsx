import { useEffect, useRef, useState } from 'react';
import type {
  ActionReceipt,
  RunRecoverySummary,
  WorkspaceFileResponse,
} from '@animaos/sdk';
import { daemon } from '../../lib/daemon-api';
import { toolLabel } from '../../lib/tool-labels';

const fileWrites = new Set([
  'write_file',
  'edit_file',
  'multi_edit',
]);

function savedFilePath(receipt: ActionReceipt): string | null {
  if (receipt.argumentsTruncated) return null;
  try {
    const path: unknown = JSON.parse(receipt.argumentsPreview)?.file_path;
    return typeof path === 'string' && path.trim() ? path : null;
  } catch {
    return null;
  }
}

export function RecoveryPreview({ view }: { view: RunRecoverySummary }) {
  const evidence = view.evidence;
  const receipts = evidence?.actionReceipts ?? [];
  const successful = receipts.filter(
    (receipt) => receipt.status === 'succeeded',
  );
  const needsReview = receipts.filter(
    (receipt) => receipt.status !== 'succeeded' || fileWrites.has(receipt.name),
  );
  const pending = (evidence?.checkpoint?.intendedTools ?? []).filter(
    (tool) => !receipts.some((receipt) => receipt.toolCallId === tool.callId),
  );
  const earlier = evidence?.unreceiptedTools ?? [];
  const omitted = evidence?.omittedUnreceiptedToolCount ?? 0;

  return (
    <section className="outcome-section" aria-label="Recovery preview">
      <h3 className="outcome-section-title">Recorded successes</h3>
      {successful.length > 0 ? (
        <p>
          {successful.map((receipt) => toolLabel(receipt.name)).join(', ')}{' '}
          reported success. Check current state before relying on the result.
        </p>
      ) : (
        <p>No successful action receipts are available.</p>
      )}
      <h3 className="outcome-section-title">What runs again</h3>
      <p>
        The agent will review the original request and inspect current state
        using any saved progress. The actions it takes will depend on what it
        finds.
      </p>
      {pending.length > 0 && (
        <p>
          The saved checkpoint requested{' '}
          {pending.map((tool) => toolLabel(tool.name)).join(', ')}. These
          actions may run in the new attempt.
        </p>
      )}
      <h3 className="outcome-section-title">Needs owner review</h3>
      {needsReview.length > 0 && (
        <ul>
          {needsReview.map((receipt) => (
            <li key={receipt.toolCallId}>
              {receipt.status === 'succeeded' ? (
                <p>
                  {toolLabel(receipt.name)} reported success. Verify the current
                  file before relying on the write.
                </p>
              ) : (
                <p>
                  {toolLabel(receipt.name)} reported{' '}
                  {receipt.status === 'failed' ? 'failure' : 'no outcome'}. Its
                  effects are uncertain.
                </p>
              )}
              {fileWrites.has(receipt.name) && (
                <InspectRecoveryFile receipt={receipt} />
              )}
            </li>
          ))}
        </ul>
      )}
      {(pending.length > 0 || earlier.length > 0 || omitted > 0) && (
        <p>
          Check actions without recorded outcomes before continuing
          {earlier.length > 0 &&
            `, including ${earlier.map(toolLabel).join(', ')}`}
          {omitted > 0 && ` and ${omitted} more`}.
        </p>
      )}
      {needsReview.length === 0 &&
        pending.length === 0 &&
        earlier.length === 0 &&
        omitted === 0 && (
          <p>Check current state for effects missing from the saved record.</p>
        )}
    </section>
  );
}

function InspectRecoveryFile({ receipt }: { receipt: ActionReceipt }) {
  const [file, setFile] = useState<WorkspaceFileResponse | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const path = savedFilePath(receipt);
  if (!path)
    return (
      <p>Check the saved action details and inspect the target in Files.</p>
    );

  const inspect = async () => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setLoading(true);
    setFile(null);
    setError('');
    try {
      const next = await daemon.readWorkspaceFile(path, {
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setFile(next);
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className="studio-tool-button"
        disabled={loading}
        onClick={() => void inspect()}
      >
        Inspect file {path} in current workspace
      </button>
      {loading && <p role="status">Reading the current file.</p>}
      {error && <p role="alert">File inspection failed. {error}</p>}
      {file && (
        <div className="outcome-receipt-details">
          {file.previewKind === 'download' ? (
            <p>Open Files to download this saved file.</p>
          ) : (
            <>
              <p>
                Current workspace file contents
                {file.truncated ? ' (shortened)' : ''}. Confirm the workspace and
                file, then compare these contents with the intended change.
              </p>
              <pre>{file.content}</pre>
            </>
          )}
        </div>
      )}
    </>
  );
}
