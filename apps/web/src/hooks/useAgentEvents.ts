import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { DaemonHttpError, type AgentEvent } from '@animaos/sdk';

import { daemon } from '../lib/daemon-api';
import {
  EMPTY_LIVE_STATE,
  applyEvent,
  trimCommittedRun,
  type LiveState,
} from '../lib/session-events';

export const STREAM_RETRY_MIN_MS = 1_000;
export const STREAM_RETRY_MAX_MS = 30_000;

// Why: a stream that only ever resyncs is failing,
// so it must slow down like any other drop.
export const RESYNC_BACKOFF_AFTER = 3;

// Why: a snapshot alone does not prove health, or a
// dropping stream would retry forever at full speed.
export const STREAM_HEALTHY_AFTER_MS = 10_000;

export type AgentStreamStatus =
  | 'connecting'
  | 'open'
  | 'reconnecting'
  | 'unsupported';

interface StreamSnapshot {
  status: AgentStreamStatus;
  state: LiveState;
}

export interface AgentEventsView extends StreamSnapshot {
  trimFinishedRun: (runId: string) => void;
}

export function retryDelay(
  attempt: number,
  random: () => number = Math.random,
): number {
  const step = Math.min(
    STREAM_RETRY_MAX_MS,
    STREAM_RETRY_MIN_MS * 2 ** attempt,
  );
  return Math.max(
    STREAM_RETRY_MIN_MS,
    Math.round(step / 2 + random() * (step / 2)),
  );
}

function nextFrame(callback: () => void): () => void {
  if (typeof window.requestAnimationFrame === 'function') {
    const handle = window.requestAnimationFrame(callback);
    return () => window.cancelAnimationFrame(handle);
  }
  const handle = window.setTimeout(callback, 16);
  return () => window.clearTimeout(handle);
}

// Why: a 404 alone cannot tell a deleted
// agent from a daemon without this route.
async function agentExists(agentId: string): Promise<boolean> {
  try {
    await daemon.getAgent(agentId);
    return true;
  } catch {
    return false;
  }
}

const streams = new Map<string, AgentStream>();

class AgentStream {
  private status: AgentStreamStatus = 'connecting';
  private state: LiveState = EMPTY_LIVE_STATE;
  private published: StreamSnapshot = {
    status: 'connecting',
    state: EMPTY_LIVE_STATE,
  };
  private readonly listeners = new Set<() => void>();
  private readonly eventListeners = new Set<(event: AgentEvent) => void>();
  private holders = 0;
  private controller: AbortController | null = null;
  private retryTimer: number | undefined;
  private healthyTimer: number | undefined;
  private cancelFrame: (() => void) | null = null;
  private failures = 0;
  private consecutiveResyncs = 0;

  constructor(readonly agentId: string) {}

  readonly snapshot = (): StreamSnapshot => this.published;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  listen(listener: (event: AgentEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  trim(runId: string): void {
    const next = trimCommittedRun(this.state, runId);
    if (next === this.state) return;
    this.state = next;
    this.publish();
  }

  retain(): void {
    this.holders += 1;
    if (this.holders > 1) return;
    streams.set(this.agentId, this);
    this.connect();
  }

  release(): void {
    this.holders -= 1;
    if (this.holders > 0) return;
    this.controller?.abort();
    this.controller = null;
    if (this.retryTimer !== undefined) window.clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.clearHealthyTimer();
    this.cancelFrame?.();
    this.cancelFrame = null;
    if (streams.get(this.agentId) === this) streams.delete(this.agentId);
  }

  private connect(): void {
    this.retryTimer = undefined;
    const controller = new AbortController();
    this.controller = controller;
    this.armHealthyTimer(controller);
    void this.read(controller);
  }

  private armHealthyTimer(controller: AbortController): void {
    this.clearHealthyTimer();
    this.healthyTimer = window.setTimeout(() => {
      this.healthyTimer = undefined;
      if (this.controller === controller) this.failures = 0;
    }, STREAM_HEALTHY_AFTER_MS);
  }

  private clearHealthyTimer(): void {
    if (this.healthyTimer !== undefined) window.clearTimeout(this.healthyTimer);
    this.healthyTimer = undefined;
  }

  private async read(controller: AbortController): Promise<void> {
    let resync = false;
    try {
      for await (const event of daemon.agentEvents(this.agentId, {
        signal: controller.signal,
      })) {
        if (controller.signal.aborted) return;
        if (event.type === 'stream.snapshot') {
          this.status = 'open';
        } else if (event.type !== 'stream.resync') {
          this.consecutiveResyncs = 0;
          this.failures = 0;
        }
        this.state = applyEvent(this.state, event);
        this.publish();
        for (const listener of this.eventListeners) {
          try {
            listener(event);
          } catch (error) {
            console.error(error);
          }
        }
        if (event.type === 'stream.resync') {
          resync = true;
          this.consecutiveResyncs += 1;
          break;
        }
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof DaemonHttpError && error.status === 404) {
        const exists = await agentExists(this.agentId);
        if (controller.signal.aborted || this.controller !== controller) return;
        if (exists) {
          this.controller = null;
          this.status = 'unsupported';
          this.publish();
          return;
        }
      } else {
        console.warn(
          `useAgentEvents: event stream for agent "${this.agentId}" failed`,
          error,
        );
      }
    }
    if (controller.signal.aborted || this.controller !== controller) return;
    controller.abort();
    this.controller = null;
    if (resync && this.consecutiveResyncs <= RESYNC_BACKOFF_AFTER) {
      this.connect();
      return;
    }
    this.status = 'reconnecting';
    this.publish();
    this.retryTimer = window.setTimeout(
      () => this.connect(),
      retryDelay(this.failures),
    );
    this.failures += 1;
  }

  private publish(): void {
    if (this.cancelFrame) return;
    this.cancelFrame = nextFrame(() => {
      this.cancelFrame = null;
      this.published = { status: this.status, state: this.state };
      for (const listener of this.listeners) listener();
    });
  }
}

function streamFor(agentId: string): AgentStream {
  let stream = streams.get(agentId);
  if (!stream) {
    stream = new AgentStream(agentId);
    streams.set(agentId, stream);
  }
  return stream;
}

const IDLE: StreamSnapshot = { status: 'connecting', state: EMPTY_LIVE_STATE };
const subscribeNowhere = () => () => undefined;
const idleSnapshot = () => IDLE;

export function useAgentEvents(
  agentId: string | null,
  onEvent?: (event: AgentEvent) => void,
): AgentEventsView {
  const stream = agentId ? streamFor(agentId) : null;
  const onEventRef = useRef(onEvent);
  useEffect(() => {
    onEventRef.current = onEvent;
  });
  useEffect(() => {
    if (!stream) return;
    const stopListening = stream.listen((event) => onEventRef.current?.(event));
    stream.retain();
    return () => {
      stopListening();
      stream.release();
    };
  }, [stream]);
  const snapshot = useSyncExternalStore(
    stream ? stream.subscribe : subscribeNowhere,
    stream ? stream.snapshot : idleSnapshot,
  );
  const trimFinishedRun = useCallback(
    (runId: string) => stream?.trim(runId),
    [stream],
  );
  return { ...snapshot, trimFinishedRun };
}
