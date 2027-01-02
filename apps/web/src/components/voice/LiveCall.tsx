import {
  useCallback,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { Button } from '@ui-sdk/react/button';
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogTitle,
} from '@ui-sdk/react/dialog';
import type { TalkController } from '../../hooks/useTalk';
import {
  accentHex,
  useAppearancePreferences,
} from '../../lib/appearance-preferences';
import { useAgentOrbStyle } from '../../lib/orb-style-preferences';
import { createCameraList } from '../../lib/live-screen';
import { AnimaWordmark } from '../AnimaWordmark';
import { AgentCharacter } from '../character/AgentCharacter';
import { PhosphorIcon } from '../PhosphorIcon';
import { CallTimer } from './CallTime';
import { talkMood } from './talk-mood';

function useScreenVideo(video: HTMLVideoElement | undefined) {
  return useCallback(
    (preview: HTMLDivElement | null) => {
      if (!preview || !video) return;
      preview.append(video);
      return () => video.remove();
    },
    [video],
  );
}

type View = NonNullable<NonNullable<TalkController['live']>['view']>;

function viewCopy(view: View, paused: boolean) {
  const camera = view.kind === 'camera';
  if (paused)
    return {
      title: camera ? 'Camera paused' : 'Sharing paused',
      detail: 'No new images or audio sent.',
    };
  return {
    title: camera ? 'Camera on' : view.surface + ' shared',
    detail: 'One frame per second · Review tasks before sending',
  };
}

export function SwitchCamera({ talk }: { talk: TalkController }) {
  const view = talk.live?.view;
  return view?.kind === 'camera' ? (
    <NextCamera talk={talk} deviceId={view.deviceId} />
  ) : null;
}

function NextCamera({
  talk,
  deviceId,
}: {
  talk: TalkController;
  deviceId?: string;
}) {
  const [list] = useState(createCameraList);
  const cameras = useSyncExternalStore(list.watch, list.read);
  if (cameras.length < 2) return null;
  const position = cameras.findIndex((c) => c.deviceId === deviceId);
  const next = cameras[(position + 1) % cameras.length];
  return (
    <Button
      className="studio-tool-button live-switch live-round"
      data-agent-hidden
      title={next.label ? 'Switch to ' + next.label : undefined}
      disabled={!talk.live?.ready || talk.live.selecting || talk.muted}
      onClick={() => talk.showCamera(next.deviceId)}
    >
      <PhosphorIcon name="again" />{' '}
      <span className="talk-label">Switch camera</span>
    </Button>
  );
}

export function LivePreview({ talk }: { talk: TalkController }) {
  const view = talk.live?.view;
  const preview = useScreenVideo(view?.video);
  const paused = talk.muted || talk.approval;
  if (!view) return null;
  const copy = viewCopy(view, paused);
  return (
    <>
      <div
        ref={preview}
        className="talk-preview"
        hidden={paused}
        data-agent-hidden
      />
      <div role="status" className="talk-view-status">
        <strong>{copy.title}</strong>
        <small>{copy.detail}</small>
      </div>
      <SwitchCamera talk={talk} />
    </>
  );
}

type RingMode = 'still' | 'starting' | 'mic' | 'anima' | 'off';

const TICKS = 120;
const TRAIL = TICKS / 2;
const RING = 176;
const REST = 3;
const REACH = 20;
const TURN = Math.PI * 2;

function ringPath(length: (tick: number) => number) {
  let path = '';
  for (let tick = 0; tick < TICKS; tick++) {
    const size = length(tick);
    if (size <= 0) continue;
    const angle = (tick / TICKS) * TURN;
    const x = -Math.sin(angle);
    const y = Math.cos(angle);
    path +=
      `M${(200 + RING * x).toFixed(1)} ${(200 + RING * y).toFixed(1)}` +
      `L${(200 + (RING + size) * x).toFixed(1)} ${(200 + (RING + size) * y).toFixed(1)}`;
  }
  return path;
}

const restingRing = ringPath(() => REST);

function VoiceRing({
  mode,
  level,
}: {
  mode: RingMode;
  level: RefObject<number>;
}) {
  const animate = useCallback(
    (path: SVGPathElement | null) => {
      if (!path) return;
      path.setAttribute('d', '');
      if (
        mode === 'still' ||
        mode === 'off' ||
        typeof requestAnimationFrame !== 'function'
      )
        return;
      const trail = new Float32Array(TRAIL + 1);
      let frame = 0;
      let drawn = 0;
      const draw = (now: number) => {
        frame = requestAnimationFrame(draw);
        if (now - drawn < 32) return;
        drawn = now;
        const seconds = now / 1000;
        if (mode === 'mic') {
          trail.copyWithin(1, 0);
          trail[0] = level.current * 0.75 + trail[1] * 0.25;
        }
        path.setAttribute(
          'd',
          ringPath((tick) => {
            const angle = (tick / TICKS) * TURN;
            let strength: number;
            if (mode === 'mic') {
              const step = Math.min(tick, TICKS - tick);
              strength = trail[step] * (1 - (step / TRAIL) * 0.6);
            } else if (mode === 'anima') {
              strength =
                0.16 +
                0.62 *
                  (0.5 + 0.5 * Math.sin(angle * 3 - seconds * 2.4)) *
                  (0.55 + 0.45 * Math.sin(seconds * 6.3 + angle * 5));
            } else {
              const behind = (((seconds * 2 - angle) % TURN) + TURN) % TURN;
              strength = behind < 1.5 ? (1 - behind / 1.5) * 0.55 : 0;
            }
            return strength < 0.04 ? 0 : REST + strength * REACH;
          }),
        );
      };
      frame = requestAnimationFrame(draw);
      return () => cancelAnimationFrame(frame);
    },
    [mode, level],
  );
  return (
    <svg viewBox="0 0 400 400" className="live-ring" aria-hidden="true">
      <path d={restingRing} />
      <path ref={animate} />
    </svg>
  );
}

function reducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function useMicLevel(talk: TalkController) {
  const level = useRef(0);
  const [appearance] = useAppearancePreferences();
  const hearing =
    !!talk.live?.ready && !talk.muted && !talk.live.selecting && !talk.approval;
  const moving = !appearance.reduceMotion;
  const meter = talk.meter;
  const listen = useCallback(
    (node: HTMLElement) => {
      if (!hearing || !moving || reducedMotion()) return;
      const stop = meter((rms) => {
        const value = Math.min(1, Math.sqrt(rms * 5));
        level.current = value;
        node.style.setProperty('--mic-level', value.toFixed(2));
      });
      return () => {
        stop();
        level.current = 0;
        node.style.removeProperty('--mic-level');
      };
    },
    [hearing, moving, meter],
  );
  return { level, moving, listen };
}

type Mic = ReturnType<typeof useMicLevel>;

function Presence({
  talk,
  mic,
  ring,
}: {
  talk: TalkController;
  mic: Mic;
  ring?: RingMode;
}) {
  const [appearance] = useAppearancePreferences();
  const style = useAgentOrbStyle(talk.agentId);
  const accent = style.color ?? accentHex(appearance);
  const mood = talkMood(talk);
  return (
    <div
      className="live-presence"
      aria-hidden="true"
      style={{ '--live-accent': accent } as CSSProperties}
    >
      {ring && <VoiceRing mode={ring} level={mic.level} />}
      <AgentCharacter
        className="live-voice-orb"
        agentId={talk.agentId}
        mood={mood}
        level={mood === 'listening' ? () => mic.level.current : undefined}
      />
    </div>
  );
}

function SharedView({ talk }: { talk: TalkController }) {
  const view = talk.live!.view!;
  const preview = useScreenVideo(view.video);
  return (
    <div className="live-view" data-kind={view.kind}>
      <div
        ref={preview}
        className="talk-preview"
        hidden={talk.muted}
        data-agent-hidden
      />
      {talk.muted && <PhosphorIcon name="pause" size={32} />}
    </div>
  );
}

function ViewStatus({ talk }: { talk: TalkController }) {
  const copy = viewCopy(talk.live!.view!, talk.muted);
  return (
    <div className="live-view-status" role="status" title={copy.detail}>
      {copy.title}
    </div>
  );
}

function useRestingPointer(on: boolean) {
  const [resting, setResting] = useState(false);
  const watch = useCallback(
    (node: HTMLElement) => {
      if (!on) return;
      const rest = () => window.setTimeout(() => setResting(true), 3_000);
      let timer = rest();
      const wake = () => {
        window.clearTimeout(timer);
        setResting(false);
        timer = rest();
      };
      const events = ['pointermove', 'pointerdown', 'keydown'] as const;
      for (const event of events) node.addEventListener(event, wake);
      return () => {
        window.clearTimeout(timer);
        setResting(false);
        for (const event of events) node.removeEventListener(event, wake);
      };
    },
    [on],
  );
  return { resting: on && resting, watch };
}

export function LiveCall({
  talk,
  onMinimize,
  onBack,
  setup,
  controls,
  children,
}: {
  talk: TalkController;
  onMinimize: () => void;
  onBack?: () => void;
  setup?: ReactNode;
  controls: ReactNode;
  children: ReactNode;
}) {
  const mic = useMicLevel(talk);
  const live = talk.live;
  const shared = !!live?.view;
  const waiting = !setup && !live?.ready && !live?.selecting;
  const { resting, watch } = useRestingPointer(
    shared && !talk.muted && !live?.offer && !live?.ending,
  );
  const { listen } = mic;
  const layout = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      const stops = [listen(node), watch(node)];
      return () => {
        for (const stop of stops) stop?.();
      };
    },
    [listen, watch],
  );
  const tone = talk.muted
    ? 'off'
    : waiting
      ? 'wait'
      : live?.hearing
        ? 'you'
        : talk.speaking || live?.ending
          ? 'anima'
          : 'idle';
  const ring: RingMode =
    setup || !mic.moving || live?.selecting
      ? 'still'
      : tone === 'off'
        ? 'off'
        : waiting
          ? 'starting'
          : talk.speaking && !live?.hearing
            ? 'anima'
            : 'mic';
  return (
    <Dialog
      open
      closeOnOutsidePress={false}
      onOpenChange={(open) => {
        if (!open) talk.close();
      }}
    >
      <DialogBackdrop className="live-call-backdrop" />
      <DialogContent className="live-call ph-dark" initialFocus="content">
        <div
          ref={layout}
          className="live-layout"
          role="group"
          aria-label="Talk"
          data-setup={!!setup || undefined}
          data-sharing={shared || undefined}
          data-paused={talk.muted || undefined}
          data-idle={resting || undefined}
          data-tone={setup ? undefined : tone}
        >
          <header>
            <div className="live-identity">
              <DialogTitle className="live-title" aria-label="Anima Live">
                <AnimaWordmark /> Live
              </DialogTitle>
              {live?.connectedAt !== undefined && (
                <CallTimer connectedAt={live.connectedAt} />
              )}
              {shared && <ViewStatus talk={talk} />}
            </div>
            {setup ? (
              <div className="live-navigation">
                {onBack && (
                  <Button className="live-quiet" onClick={onBack}>
                    <PhosphorIcon name="left" /> Back
                  </Button>
                )}
                <Button
                  className="live-quiet"
                  aria-keyshortcuts="Escape"
                  onClick={talk.close}
                >
                  <PhosphorIcon name="close" /> Cancel
                </Button>
              </div>
            ) : (
              <div className="live-navigation">
                <SwitchCamera talk={talk} />
                <Button className="live-quiet live-round" onClick={onMinimize}>
                  <PhosphorIcon name="chat" />{' '}
                  <span className="talk-label">Show chat</span>
                </Button>
              </div>
            )}
          </header>
          <div className="live-center">
            <div className="live-visual">
              {shared ? (
                <SharedView talk={talk} />
              ) : (
                <div className="live-orb-stage">
                  <Presence talk={talk} mic={mic} ring={ring} />
                </div>
              )}
            </div>
            {setup ?? (
              <div className="live-conversation">
                <div className="live-status">
                  {shared && <Presence talk={talk} mic={mic} />}
                  <div className="live-state" role="status">
                    {talk.label}
                  </div>
                </div>
                {children}
                {waiting && (
                  <div className="live-hint">
                    Loading a voice model can take about 45 seconds.
                  </div>
                )}
                {live?.ready &&
                  !shared &&
                  !talk.muted &&
                  !live.selecting &&
                  !live.ending &&
                  !live.caption &&
                  !live.offer &&
                  !live.progress &&
                  !live.notice && (
                    <div className="live-hint">
                      {live.model && !live.model.tasks
                        ? 'Just talk. End the call with the red button.'
                        : 'Say goodbye in your language to end the call.'}
                    </div>
                  )}
              </div>
            )}
          </div>
          {!setup && <footer>{controls}</footer>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
