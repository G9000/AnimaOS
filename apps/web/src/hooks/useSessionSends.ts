import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  DaemonConnectionError,
  DaemonHttpError,
  type RunMode,
  type StartRunResult,
  type UploadedAttachment,
  type BrowserSelection,
  type PreviewEditContext,
  type OutcomeDefinition,
  validPreviewEditContext,
} from '@animaos/sdk';

import { daemon } from '../lib/daemon-api';
import {
  rememberRunAttachments,
  EMPTY_RUN_ATTACHMENTS,
  type KnownRunAttachments,
} from '../lib/run-attachments';
import {
  attachmentMetadata,
  validAttachmentId,
  MAX_DRAFT_ATTACHMENTS,
} from '../lib/attachments';
import { localTimeZone } from '../lib/automations';

export interface SendAttachments {
  attachmentIds: string[];
  attachments?: UploadedAttachment[];
}

/** Automatic retries of a send that may not have arrived (spec §15.5). */
export const SEND_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000];

/** A message on its way to a session's runs route (spec §4.2). */
export interface SessionSend {
  /** The Idempotency-Key; also the committed message's `clientRequestId`. */
  key: string;
  agentId: string;
  sessionId: string;
  /** The chat state the send belongs to (ViewHarness's `chatKey`). */
  conversation: string;
  text: string;
  attachmentIds?: string[];
  attachments?: UploadedAttachment[];
  mode: RunMode;
  /** The skill a `/skill` message was sent with (spec §8.3). */
  skill?: string;
  /** One in-memory owner selection; never restored from sessionStorage. */
  browserSelection?: BrowserSelection;
  /** Exact data restriction, retained across retry and recovery without adding grants. */
  documentEditContext?: PreviewEditContext;
  /** An explicit per-message definition, frozen before the first admission attempt. */
  outcome?: OutcomeDefinition;
  /** Plan mode when this message was sent; not restored after a reload. */
  plan?: boolean;
  /** Telegram errors are scrubbed of bot tokens before they are shown. */
  telegram: boolean;
  /** Native Discord setup errors use static safe UI messages. */
  discord?: boolean;
  createdAtMs: number;
  /** Failed attempts so far. */
  failures: number;
  /** Set once a steer joined a run, until that run applies or ends it. */
  steeringRunId: string | null;
}

export type NewSessionSend = Omit<
  SessionSend,
  'createdAtMs' | 'failures' | 'steeringRunId'
>;

/** A failure a retry may fix: the request may not have reached the daemon,
 *  or a gateway stopped waiting. Any other answer is the daemon's last word. */
export function isRetryableSendError(error: unknown): boolean {
  if (error instanceof DaemonConnectionError) return true;
  return (
    error instanceof DaemonHttpError &&
    (error.status === 408 || error.status === 502 || error.status === 504)
  );
}

export interface SessionSendCallbacks {
  onAccepted: (send: SessionSend, result: StartRunResult) => void;
  onFailed: (send: SessionSend, error: unknown) => void;
  /** A send still unaccepted when the page last closed (spec §15.5, S3b-A):
   *  handed back once, on the next load, for the recovery panel to offer. */
  onRestore?: (send: PersistedSend) => void;
}

function laneOf(send: Pick<SessionSend, 'agentId' | 'sessionId'>): string {
  return `${send.agentId}\u0000${send.sessionId}`;
}

/** Enough of an unaccepted send to offer it back in the recovery panel:
 *  never its mode, telegram flag, retry count, or steer state. */
export interface PersistedSend {
  /** Reused as the resend's Idempotency-Key, so it joins rather than
   *  doubles a request that did reach the daemon. */
  key: string;
  text: string;
  /** The chat it belongs to (ViewHarness's chatKey). */
  conversation: string;
  createdAtMs: number;
  agentId?: string;
  sessionId?: string;
  attachmentIds?: string[];
  attachments?: UploadedAttachment[];
  skill?: string;
  documentEditContext?: PreviewEditContext;
  outcome?: OutcomeDefinition;
}

const PENDING_SENDS_STORAGE_KEY = 'animaos.pendingSends';

/** Recovery preserves public criteria exactly; the daemon still owns full admission validation. */
function persistedOutcome(value: unknown): value is OutcomeDefinition {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  if (!Array.isArray(item.criteria) || item.criteria.length === 0 || item.criteria.length > 16 ||
    (item.maxCorrections !== undefined && (!Number.isInteger(item.maxCorrections) || Number(item.maxCorrections) < 0 || Number(item.maxCorrections) > 2)) ||
    (item.acceptance !== undefined && item.acceptance !== 'report_only' && item.acceptance !== 'owner_required')) return false;
  if (JSON.stringify(value).length > 65_536) return false;
  const text = (field: unknown, limit: number) => typeof field === 'string' && field.length > 0 && field.length <= limit;
  const sha = (field: unknown) => typeof field === 'string' && /^[a-f0-9]{64}$/i.test(field);
  return item.criteria.every((raw: unknown) => {
    if (!raw || typeof raw !== 'object') return false;
    const criterion = raw as Record<string, unknown>;
    if (!text(criterion.id, 128)) return false;
    switch (criterion.kind) {
      case 'file_exists': return text(criterion.path, 512);
      case 'source_coverage': return true;
      case 'response_text': return text(criterion.contains, 8192);
      case 'file_text': return text(criterion.path, 512) && text(criterion.contains, 8192);
      case 'file_sha256': return text(criterion.path, 512) && sha(criterion.sha256);
      case 'file_json': return text(criterion.path, 512) && typeof criterion.pointer === 'string' && criterion.pointer.length <= 512 && 'expected' in criterion;
      case 'document': return text(criterion.path, 512) && ['complete_rendering', 'recalculated_without_errors'].includes(String(criterion.check));
      case 'artifact_inspection': return sha(criterion.reportSha256) && sha(criterion.subjectSha256) && ['complete_rendering', 'recalculated_without_errors'].includes(String(criterion.locator));
      case 'quality': return text(criterion.rubric, 8192);
      default: return false;
    }
  });
}

function decodePersistedSend(value: unknown): PersistedSend | null {
  if (typeof value !== 'object' || value === null) return null;
  const item = value as Record<string, unknown>;
  if (
    !(
      typeof item.key === 'string' &&
      item.key.length > 0 &&
      item.key.length <= 512 &&
      typeof item.text === 'string' &&
      item.text.length <= 200_000 &&
      typeof item.conversation === 'string' &&
      item.conversation.length > 0 &&
      item.conversation.length <= 1024 &&
      Number.isSafeInteger(item.createdAtMs) &&
      (item.createdAtMs as number) >= 0
    )
  )
    return null;
  const base: PersistedSend = {
    key: item.key,
    text: item.text,
    conversation: item.conversation,
    createdAtMs: item.createdAtMs as number,
  };
  if (item.outcome !== undefined) {
    if (item.documentEditContext !== undefined || item.browserSelection !== undefined) return null;
    if (!persistedOutcome(item.outcome) || typeof item.agentId !== 'string' || !validAttachmentId(item.agentId) || typeof item.sessionId !== 'string' || !validAttachmentId(item.sessionId) || item.conversation !== `${item.agentId}\u0000session:${item.sessionId}`) return null;
    base.outcome = item.outcome;
    base.agentId = item.agentId;
    base.sessionId = item.sessionId;
  }
  if (item.documentEditContext !== undefined) {
    if (!validPreviewEditContext(item.documentEditContext) || typeof item.agentId !== 'string' || !validAttachmentId(item.agentId) || typeof item.sessionId !== 'string' || !validAttachmentId(item.sessionId) || item.conversation !== `${item.agentId}\u0000session:${item.sessionId}`) return null;
    base.documentEditContext = item.documentEditContext;
    base.agentId = item.agentId; base.sessionId = item.sessionId;
  } else if (item.text.includes('BEGIN_PREVIEW_EDIT_CONTEXT')) return null;
  if (item.skill !== undefined) {
    if (
      typeof item.skill !== 'string' ||
      !/^[a-z0-9][a-z0-9-]{0,63}$/.test(item.skill)
    )
      return null;
    base.skill = item.skill;
  }
  if (item.attachmentIds === undefined && item.attachments === undefined)
    return base;
  if (
    !Array.isArray(item.attachmentIds) ||
    item.attachmentIds.length > MAX_DRAFT_ATTACHMENTS ||
    !item.attachmentIds.every(validAttachmentId) ||
    new Set(item.attachmentIds).size !== item.attachmentIds.length
  )
    return null;
  if (
    item.attachmentIds.length === 0 &&
    (item.attachments === undefined ||
      (Array.isArray(item.attachments) && item.attachments.length === 0))
  )
    return base;
  if (
    typeof item.agentId !== 'string' ||
    !validAttachmentId(item.agentId) ||
    typeof item.sessionId !== 'string' ||
    !validAttachmentId(item.sessionId) ||
    item.conversation !== `${item.agentId}\u0000session:${item.sessionId}`
  )
    return null;
  if (
    item.attachments !== undefined &&
    (!Array.isArray(item.attachments) ||
      item.attachments.length > MAX_DRAFT_ATTACHMENTS)
  )
    return null;
  const attachments =
    (item.attachments as unknown[] | undefined)?.map(attachmentMetadata) ?? [];
  const attachmentIds = item.attachmentIds as string[];
  if (
    attachments.some(
      (attachment) => !attachment || !attachmentIds.includes(attachment.id),
    ) ||
    new Set(attachments.map((attachment) => attachment?.id)).size !==
      attachments.length
  )
    return null;
  return {
    ...base,
    agentId: item.agentId,
    sessionId: item.sessionId,
    attachmentIds: [...item.attachmentIds],
    attachments: attachments as UploadedAttachment[],
  };
}

function loadPendingSends(): PersistedSend[] {
  try {
    const raw = window.sessionStorage.getItem(PENDING_SENDS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed
          .slice(0, 200)
          .map(decodePersistedSend)
          .filter((item): item is PersistedSend => item !== null)
      : [];
  } catch {
    return [];
  }
}

function savePendingSends(sends: readonly PersistedSend[]): void {
  try {
    if (sends.length === 0)
      window.sessionStorage.removeItem(PENDING_SENDS_STORAGE_KEY);
    else
      window.sessionStorage.setItem(
        PENDING_SENDS_STORAGE_KEY,
        JSON.stringify(sends),
      );
  } catch {
    // Storage is full or blocked: unaccepted sends live in memory only.
  }
}

function toPersisted(send: SessionSend): PersistedSend {
  return {
    key: send.key,
    text: send.text,
    conversation: send.conversation,
    createdAtMs: send.createdAtMs,
    ...(send.skill ? { skill: send.skill } : {}),
    ...(send.documentEditContext ? { documentEditContext: send.documentEditContext, agentId: send.agentId, sessionId: send.sessionId } : {}),
    ...(send.outcome ? { outcome: send.outcome, agentId: send.agentId, sessionId: send.sessionId } : {}),
    ...(send.attachmentIds?.length
      ? {
          agentId: send.agentId,
          sessionId: send.sessionId,
          attachmentIds: [...send.attachmentIds],
          attachments: (send.attachments ?? [])
            .map(attachmentMetadata)
            .filter((item): item is UploadedAttachment => item !== null),
        }
      : {}),
  };
}

/** Sends in flight: one request at a time per session, so the daemon
 *  accepts a session's messages in the order they were written (spec §4.3). */
export class SendQueue {
  private sends: SessionSend[] = [];
  private knownAttachments: KnownRunAttachments = EMPTY_RUN_ATTACHMENTS;
  readonly attachmentSnapshot = () => this.knownAttachments;
  private readonly listeners = new Set<() => void>();
  private readonly busy = new Set<string>();
  /** Retries waiting to fire: each holds its send's lane busy. */
  private readonly timers = new Map<number, { lane: string; key: string }>();
  private closed = false;
  private restored = false;

  constructor(private callbacks: SessionSendCallbacks) {}

  setCallbacks(callbacks: SessionSendCallbacks): void {
    this.callbacks = callbacks;
  }

  readonly snapshot = (): readonly SessionSend[] => this.sends;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly send = (input: NewSessionSend): void => {
    if (this.sends.some((item) => item.key === input.key)) return;
    if (input.outcome && (input.telegram || input.discord || input.mode !== 'queue' ||
        input.browserSelection || input.documentEditContext || !persistedOutcome(input.outcome) ||
        input.conversation !== `${input.agentId}\u0000session:${input.sessionId}`)) {
      this.callbacks.onFailed({ ...input, createdAtMs: Date.now(), failures: 0, steeringRunId: null }, new Error('Success criteria require a new web chat message.'));
      return;
    }
    if ((input.documentEditContext !== undefined && (!validPreviewEditContext(input.documentEditContext) || input.telegram || input.discord || input.mode !== 'queue' || input.skill || input.browserSelection || input.attachmentIds?.length || input.conversation !== `${input.agentId}\u0000session:${input.sessionId}`)) || (!input.documentEditContext && input.text.includes('BEGIN_PREVIEW_EDIT_CONTEXT'))) {
      this.callbacks.onFailed({ ...input, createdAtMs: Date.now(), failures: 0, steeringRunId: null }, new Error('This edit needs a current content selection in its original web chat. Select the content again.'));
      return;
    }
    this.knownAttachments = rememberRunAttachments(
      this.knownAttachments,
      input.agentId,
      input.sessionId,
      `request:${input.key}`,
      input.attachments ?? [],
    );
    this.set([
      ...this.sends,
      {
        ...input,
        ...(input.outcome ? { outcome: JSON.parse(JSON.stringify(input.outcome)) as OutcomeDefinition } : {}),
        ...(input.documentEditContext ? { documentEditContext: JSON.parse(JSON.stringify(input.documentEditContext)) as PreviewEditContext } : {}),
        ...(input.browserSelection
          ? {
              browserSelection: {
                policyId: input.browserSelection.policyId,
                ...(input.browserSelection.profileId === undefined
                  ? {}
                  : { profileId: input.browserSelection.profileId }),
                selectedInputIds: [...input.browserSelection.selectedInputIds],
              },
            }
          : {}),
        ...(input.attachmentIds
          ? { attachmentIds: [...input.attachmentIds] }
          : {}),
        ...(input.attachments
          ? {
              attachments: input.attachments
                .map(attachmentMetadata)
                .filter((item): item is UploadedAttachment => item !== null),
            }
          : {}),
        createdAtMs: Date.now(),
        failures: 0,
        steeringRunId: null,
      },
    ]);
    this.pump(laneOf(input));
  };

  /** Drops a send's bubble: accepted, failed, or its steer applied. */
  readonly settle = (key: string): void => {
    if (this.sends.some((item) => item.key === key))
      this.set(this.sends.filter((item) => item.key !== key));
  };

  /** The owner takes back a send the daemon has not accepted (spec §15.3,
   *  S3b-I): it leaves the queue, its retry with it, and is returned for the
   *  recovery panel. A request already on its way may still land; its key,
   *  kept with the text, makes a resend join rather than double it. A steer
   *  the daemon took is not the page's to cancel. */
  readonly cancel = (key: string): SessionSend | null => {
    const send = this.current(key);
    if (!send || send.steeringRunId !== null) return null;
    const lane = laneOf(send);
    let retryCleared = false;
    for (const [timer, pending] of this.timers) {
      if (pending.key !== key) continue;
      window.clearTimeout(timer);
      this.timers.delete(timer);
      retryCleared = true;
    }
    this.settle(key);
    if (retryCleared) {
      this.busy.delete(lane);
      this.pump(lane);
    }
    return send;
  };

  /** Forgets a deleted companion's sends. */
  readonly forgetAgent = (agentId: string): void => {
    if (this.sends.some((item) => item.agentId === agentId))
      this.set(this.sends.filter((item) => item.agentId !== agentId));
  };

  open(): void {
    this.closed = false;
    // Once per instance (a page load), not on React's StrictMode
    // close-then-reopen: the first read already emptied storage.
    if (!this.restored) {
      this.restored = true;
      const leftOver = loadPendingSends();
      if (leftOver.length > 0) {
        savePendingSends([]);
        for (const send of leftOver) this.callbacks.onRestore?.(send);
      }
    }
    for (const lane of new Set(this.sends.map(laneOf))) this.pump(lane);
  }

  /** Stops retrying; `open` resumes (React may close and reopen on mount). */
  close(): void {
    this.closed = true;
    for (const [timer, { lane }] of this.timers) {
      window.clearTimeout(timer);
      this.busy.delete(lane);
    }
    this.timers.clear();
  }

  private set(next: SessionSend[]): void {
    this.sends = next;
    // A steer the daemon already holds (`steeringRunId`) is not saved: a
    // reload must never offer it again as if it were never delivered.
    savePendingSends(
      next.filter((item) => item.steeringRunId === null).map(toPersisted),
    );
    for (const listener of this.listeners) listener();
  }

  private current(key: string): SessionSend | undefined {
    return this.sends.find((item) => item.key === key);
  }

  private patch(key: string, patch: Partial<SessionSend>): void {
    this.set(
      this.sends.map((item) =>
        item.key === key ? { ...item, ...patch } : item,
      ),
    );
  }

  private pump(lane: string): void {
    if (this.closed || this.busy.has(lane)) return;
    const next = this.sends.find(
      (item) => laneOf(item) === lane && item.steeringRunId === null,
    );
    if (next) void this.attempt(next);
  }

  private async attempt(send: SessionSend): Promise<void> {
    const lane = laneOf(send);
    this.busy.add(lane);
    let result: StartRunResult;
    try {
      result = await daemon.startRun(
        send.agentId,
        send.sessionId,
        {
          text: send.text,
          ...(send.attachmentIds?.length
            ? { attachmentIds: send.attachmentIds }
            : {}),
          mode: send.mode,
          ...(send.skill ? { skill: send.skill } : {}),
          ...(send.plan !== undefined ? { plan: send.plan } : {}),
          ...(send.browserSelection
            ? { browserSelection: send.browserSelection }
            : {}),
          ...(send.documentEditContext ? { documentEditContext: send.documentEditContext } : {}),
          ...(send.outcome ? { outcome: send.outcome } : {}),
          timeZone: localTimeZone(),
        },
        send.key,
      );
    } catch (error) {
      this.failed(send, error);
      return;
    }
    this.busy.delete(lane);
    // A closed queue keeps the send: reopened, it sends the same key again
    // and the daemon answers with the run it already accepted.
    if (this.closed) return;
    // A send forgotten meanwhile (its companion was deleted) is not reported.
    if (this.current(send.key)) {
      if (!result.steer)
        this.knownAttachments = rememberRunAttachments(
          this.knownAttachments,
          send.agentId,
          send.sessionId,
          `run:${result.run.id}`,
          send.attachments ?? [],
        );
      if (result.steer) this.patch(send.key, { steeringRunId: result.run.id });
      else this.settle(send.key);
      this.callbacks.onAccepted(send, result);
    }
    this.pump(lane);
  }

  private failed(send: SessionSend, error: unknown): void {
    const lane = laneOf(send);
    if (this.closed || !this.current(send.key)) {
      this.busy.delete(lane);
      this.pump(lane);
      return;
    }
    const failures = send.failures + 1;
    if (
      isRetryableSendError(error) &&
      failures <= SEND_RETRY_DELAYS_MS.length
    ) {
      this.patch(send.key, { failures });
      const timer = window.setTimeout(
        () => {
          this.timers.delete(timer);
          this.busy.delete(lane);
          const latest = this.current(send.key);
          if (latest && !this.closed) void this.attempt(latest);
          else this.pump(lane);
        },
        SEND_RETRY_DELAYS_MS[failures - 1],
      );
      this.timers.set(timer, { lane, key: send.key });
      return;
    }
    this.busy.delete(lane);
    this.settle(send.key);
    this.callbacks.onFailed({ ...send, failures: failures - 1 }, error);
    this.pump(lane);
  }
}

/** The page's sends (spec §15.5): each session's messages in order, retried
 *  with their key, shown as pending bubbles until the daemon accepts them. */
export function useSessionSends(callbacks: SessionSendCallbacks) {
  const [queue] = useState(() => new SendQueue(callbacks));
  useEffect(() => {
    queue.setCallbacks(callbacks);
  });
  useEffect(() => {
    queue.open();
    return () => queue.close();
  }, [queue]);
  const sends = useSyncExternalStore(queue.subscribe, queue.snapshot);
  return {
    sends,
    knownRunAttachments: queue.attachmentSnapshot(),
    send: queue.send,
    settle: queue.settle,
    cancel: queue.cancel,
    forgetAgent: queue.forgetAgent,
  };
}
