import type { CSSProperties, ReactNode } from 'react';
import { HaloOrb, type HaloPortrait } from '../halo/HaloOrb';

export type SceneStep =
  | 'welcome'
  | 'existing'
  | 'model'
  | 'you'
  | 'access'
  | 'voice';

const KEYART = '/anima-keyart.webp';
const FACE: HaloPortrait = {
  src: KEYART,
  reveal: 1,
  zoom: 1,
  cx: 0.34,
  cy: 0.45,
  contrast: 1.3,
  mask: 1,
};
const crop = (
  zoom: number,
  cx: number,
  cy: number,
  contrast = 1.3,
): HaloPortrait => ({
  src: KEYART,
  reveal: 1,
  zoom,
  cx,
  cy,
  contrast,
  mask: 0,
});

/** Places a node in the 1408 x 868 design stage, in design pixels. */
const at = (x: number, y: number, w?: number, h?: number): CSSProperties =>
  ({
    '--x': x,
    '--y': y,
    ...(w === undefined ? {} : { '--w': w }),
    ...(h === undefined ? {} : { '--h': h }),
  }) as CSSProperties;

function Handles() {
  return (
    <>
      <span className="ob-handle" data-corner="tl" />
      <span className="ob-handle" data-corner="tr" />
      <span className="ob-handle" data-corner="bl" />
      <span className="ob-handle" data-corner="br" />
    </>
  );
}

/** A framed window onto anima: the orb dissolving into the portrait. */
function Window({
  portrait,
  className = '',
  style,
  energy = 0.4,
  pixel = 2,
}: {
  portrait: HaloPortrait;
  className?: string;
  style?: CSSProperties;
  energy?: number;
  pixel?: number;
}) {
  return (
    <div className={`ob-window ${className}`} style={style}>
      <HaloOrb
        portrait={portrait}
        energy={energy}
        pixel={pixel}
        mix={0.1}
        className="ob-window__orb"
      />
      <Handles />
    </div>
  );
}

/**
 * A lens onto the orb's own face: the portrait is drawn at the orb's size and
 * position, then cropped, so the lens lines up with the orb behind it. `inset`
 * is the lens's corner measured from the orb's corner.
 */
function Lens({
  inset,
  size,
  energy,
  accent = false,
}: {
  inset: [x: number, y: number];
  size: [w: number, h: number];
  energy: number;
  accent?: boolean;
}) {
  return (
    <div
      className={`ob-window ob-lens${accent ? ' ob-window--accent' : ''}`}
      style={at(HERO[0] + inset[0], HERO[1] + inset[1], size[0], size[1])}
    >
      <div className="ob-lens__clip">
        <HaloOrb
          portrait={FACE}
          energy={energy}
          pixel={2}
          mix={0.1}
          className="ob-stage__orb"
          style={at(-inset[0], -inset[1], HERO[2], HERO[2])}
        />
      </div>
      <Handles />
    </div>
  );
}

/** A numbered annotation beside a window. `hot` marks the live one. */
function Caption({
  x,
  y,
  index,
  children,
  hot = false,
}: {
  x: number;
  y: number;
  index: string;
  children: ReactNode;
  hot?: boolean;
}) {
  return (
    <span className="ob-caption" style={at(x, y)}>
      <i>{index}</i>
      <b data-hot={hot || undefined}>{children}</b>
    </span>
  );
}

function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="ob-tag">
      <i aria-hidden="true" />
      {children}
    </span>
  );
}

/**
 * Two things hold still from step to step, so the art never jumps: the orb's
 * centre and the side card. Every rectangle below is derived from them.
 */
const ORB_X = 839;
const ORB_Y = 430;
const CARD_X = 1000;
const CARD_Y = 596;
const CARD_W = 300;

/** A box of the given size centred on the orb. */
const centred = (w: number, h = w) =>
  [ORB_X - w / 2, ORB_Y - h / 2, w, h] as const;

/** The bare orb of the welcome and voice steps, and the glow behind it. */
const HERO = centred(640);
const GLOW = centred(940);
/** The square the orb thinks in, and the tall one that is its home folder. */
const FRAME = centred(500);
const HOME = centred(280, 420);
/** The windows and the side card share one right-hand column edge. */
const COLUMN = CARD_X + CARD_W;

/** Where a step's card sits on the stage: the same place on every step. */
export const STAGE_CARD = at(CARD_X, CARD_Y, CARD_W);

/**
 * The stage beside the setup form. Each step has its own composition: the bare
 * orb with a lens on its eyes, the orb thinking in a square frame, the narrow
 * frame of its home folder, the bare orb with a lens on its mouth.
 */
export function OnboardingScene({
  step,
  modelLabel,
  sourceLabel,
  rootPath,
  children,
}: {
  step: SceneStep;
  modelLabel: string;
  sourceLabel: string;
  rootPath: string;
  children?: ReactNode;
}) {
  const hero = (energy: number) => (
    <>
      <i className="ob-stage__glow" style={at(...GLOW)} />
      <HaloOrb
        energy={energy}
        mix={0.18}
        className="ob-stage__orb"
        style={at(...HERO)}
      />
    </>
  );
  const frame = (
    <div className="ob-frame" style={at(...FRAME)}>
      <HaloOrb energy={0.8} mix={0.18} className="ob-frame__orb" />
    </div>
  );
  return (
    <div className="onboarding__scene" data-step={step}>
      {(step === 'welcome' || step === 'existing') && (
        <div className="ob-stage" aria-hidden="true">
          {hero(0.45)}
          <Lens inset={[122, 228]} size={[406, 160]} energy={0.45} />
          <Caption x={HERO[0] + 122} y={HERO[1] + 400} index="01" hot>
            Hello
          </Caption>
          <Window
            portrait={crop(3.6, 0.415, 0.42)}
            className="ob-window--accent"
            style={at(HERO[0] + 468, HERO[1] + 78, 150, 170)}
          />
          <Caption x={HERO[0] + 626} y={HERO[1] + 78} index="02">
            4×
          </Caption>
          <span className="ob-mono" style={at(176, 812)}>
            Two minutes. No sign-up.
          </span>
        </div>
      )}
      {step === 'model' && (
        <div className="ob-stage" aria-hidden="true">
          {frame}
          <Window
            portrait={crop(3.2, 0.41, 0.42)}
            className="ob-window--accent"
            style={at(FRAME[0] + 480, FRAME[1] - 40, 180, 140)}
          />
          {modelLabel && (
            <div className="ob-note" style={STAGE_CARD}>
              <span className="onboarding__kicker">Thinks with</span>
              <strong>{modelLabel}</strong>
              {sourceLabel && <span>{sourceLabel}</span>}
            </div>
          )}
          <span className="ob-mono" style={at(FRAME[0], FRAME[1] + 520)}>
            Keys stay on this computer.
          </span>
        </div>
      )}
      {step === 'you' && (
        <div className="ob-stage">
          <div className="ob-deco" aria-hidden="true">
            {frame}
            <Window
              portrait={crop(1.8, 0.45, 0.43, 1.15)}
              className="ob-window--accent"
              style={at(FRAME[0] + 515, FRAME[1] - 16, 144, 224)}
              energy={0.35}
              pixel={1.5}
            />
          </div>
          {children}
        </div>
      )}
      {step === 'access' && (
        <div className="ob-stage">
          <div className="ob-deco" aria-hidden="true">
            <div className="ob-frame ob-frame--accent" style={at(...HOME)}>
              <HaloOrb energy={0.6} mix={0.18} className="ob-frame__orb" />
              <Handles />
              <Tag>
                Home folder
                {rootPath && (
                  <span className="ob-tag__path">
                    {rootPath.replace(/^\\\\\?\\/, '')}
                  </span>
                )}
              </Tag>
            </div>
            <Window
              portrait={crop(4.6, 0.57, 0.65, 1.45)}
              className="ob-window--accent"
              style={at(COLUMN - 300, HOME[1] - 72, 300, 104)}
              energy={0.6}
              pixel={3}
            />
            <p
              className="ob-mono ob-outside"
              style={at(HOME[0], HOME[1] + HOME[3] + 16)}
            >
              Everything else on this computer
              <br />
              can’t be opened unless you add it.
            </p>
          </div>
          {children}
        </div>
      )}
      {step === 'voice' && (
        <div className="ob-stage">
          <div className="ob-deco" aria-hidden="true">
            {hero(0.75)}
            <Lens inset={[237, 454]} size={[218, 90]} energy={0.75} accent />
          </div>
          {children}
        </div>
      )}
    </div>
  );
}
