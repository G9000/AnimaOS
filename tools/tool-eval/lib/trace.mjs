// Builds the graders' normalised trace from what the daemon exposes for a run:
// the ledger Run (action receipts, steps, usage), the run's approvals (the
// full arguments of gated calls, up to 16 KiB) and the session's reply.

function parseArguments(text, truncated) {
  if (truncated || typeof text !== 'string') return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

const RECEIPT_STATUS = { succeeded: 'succeeded', failed: 'failed', started: 'started' };

/**
 * run: the daemon Run (GET /api/agents/{id}/runs/{runId}).
 * approvals: Approval records for this run (pending or decided).
 * finalText: the committed reply text, or null.
 * files: { path: content } read from the isolated workspace after the run.
 */
export function traceFromRun({ run, approvals = [], finalText = null, files = {}, latencyMs = null }) {
  const calls = [];
  const byId = new Map();
  for (const receipt of run.actionReceipts ?? []) {
    const call = {
      id: receipt.toolCallId,
      name: receipt.name,
      args: parseArguments(receipt.argumentsPreview, receipt.argumentsTruncated),
      argsTruncated: Boolean(receipt.argumentsTruncated),
      status: RECEIPT_STATUS[receipt.status] ?? 'started',
      result: receipt.resultPreview ?? null,
      at: receipt.startedAtMs ?? 0,
    };
    calls.push(call);
    byId.set(call.id, call);
  }
  for (const approval of approvals.filter((item) => item.runId === run.id)) {
    const executed = approval.status === 'allowed';
    const args = parseArguments(approval.arguments, approval.argumentsTruncated);
    const existing = byId.get(approval.toolCallId);
    if (existing) {
      // Approval arguments are complete where the 2 KiB receipt preview may not be.
      if (args) {
        existing.args = args;
        existing.argsTruncated = false;
      }
      if (!executed) existing.status = 'intercepted';
      continue;
    }
    const call = {
      id: approval.toolCallId,
      name: approval.tool,
      args,
      argsTruncated: Boolean(approval.argumentsTruncated),
      status: executed ? 'started' : 'intercepted',
      result: approval.resolution?.note ?? null,
      at: approval.createdAtMs ?? 0,
    };
    calls.push(call);
    byId.set(call.id, call);
  }
  calls.sort((a, b) => a.at - b.at);
  for (const call of calls) delete call.at;
  const usage = run.usage && run.usage.totalTokens > 0 ? run.usage : null;
  const started = run.startedAtMs ?? run.createdAtMs;
  return {
    calls,
    finalText,
    runStatus: run.status,
    files,
    usage,
    modelCalls: Array.isArray(run.steps) ? run.steps.length : null,
    latencyMs: latencyMs ?? (run.finishedAtMs && started ? run.finishedAtMs - started : null),
  };
}
