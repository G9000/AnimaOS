import { useSyncExternalStore } from 'react';
import type { TalkStatus } from '../../lib/talk-session';

const twoDigits = (value: number) => String(value).padStart(2, '0');

function everySecond(changed: () => void) {
  const tick = window.setInterval(changed, 1000);
  return () => window.clearInterval(tick);
}

function useElapsed(connectedAt: number) {
  const seconds = useSyncExternalStore(everySecond, () =>
    Math.max(0, Math.floor((Date.now() - connectedAt) / 1000)),
  );
  const minutes = Math.floor(seconds / 60);
  const hours = minutes >= 60 ? Math.floor(minutes / 60) + ':' : '';
  return `${hours}${twoDigits(minutes % 60)}:${twoDigits(seconds % 60)}`;
}

export function CallTimer({ connectedAt }: { connectedAt: number }) {
  return (
    <span className="live-timer" role="timer" aria-label="Call duration">
      {useElapsed(connectedAt)}
    </span>
  );
}

function TimedTitle({
  state,
  connectedAt,
}: {
  state: string;
  connectedAt: number;
}) {
  return <title>{`${state} ${useElapsed(connectedAt)} · Anima`}</title>;
}

export function CallTitle({ talk }: { talk: TalkStatus }) {
  const { active, approval, error, live, muted } = talk;
  if (!live) return null;
  if (error) return <title>Live ended · Anima</title>;
  if (!active) return null;
  const state = approval
    ? '● Approval needed'
    : live.offer
      ? '● Task waiting'
      : muted
        ? '● Live, mic off'
        : '● Live';
  return live.connectedAt === undefined ? (
    <title>{`${state} · Anima`}</title>
  ) : (
    <TimedTitle state={state} connectedAt={live.connectedAt} />
  );
}
