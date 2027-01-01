import { useSyncExternalStore } from 'react';

export interface PresenceSignals {
  speaking: boolean;
  waitingRunIds?: readonly string[];
  askingApprovalId?: string | null;
}

let signals: PresenceSignals = { speaking: false };
const listeners = new Set<() => void>();

function emit(next: PresenceSignals) {
  signals = next;
  for (const listener of listeners) listener();
}

export function setPresenceSpeaking(speaking: boolean) {
  if (signals.speaking === speaking) return;
  emit({ ...signals, speaking });
}

export function resetPresence() {
  emit({ speaking: false });
}

export function setPresenceWaitingForAnswer(waitingRunIds: readonly string[]) {
  if (JSON.stringify(signals.waitingRunIds ?? []) === JSON.stringify(waitingRunIds)) return;
  emit({ ...signals, waitingRunIds });
}

export function setPresenceAsking(askingApprovalId: string | null) {
  if ((signals.askingApprovalId ?? null) === askingApprovalId) return;
  emit({ ...signals, askingApprovalId });
}

export function usePresenceSignals(): PresenceSignals {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => signals,
  );
}

export type PresenceMode =
  | 'calm'
  | 'thinking'
  | 'speaking'
  | 'attention';

export function presenceMode({
  signals,
  running,
  waiting,
}: {
  signals: PresenceSignals;
  running: boolean;
  waiting: boolean;
}): PresenceMode {
  if (waiting || signals.waitingRunIds?.length) return 'attention';
  if (signals.speaking) return 'speaking';
  if (running) return 'thinking';
  return 'calm';
}

export function getPresenceSnapshotForTest(): PresenceSignals {
  return signals;
}
