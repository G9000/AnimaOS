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
    </div>
  );
}

/**
 * A lens onto the orb's own face: the portrait is drawn at the orb's size and
 * position, then cropped, so the lens lines up with the orb behind it.
 */
function Lens({
  rect,
  face,
  energy,
}: {
  rect: [x: number, y: number, w: number, h: number];
  face: [x: number, y: number, size: number];
  energy: number;
}) {
  return (
    <div className="ob-window ob-lens" style={at(...rect)}>
      <div className="ob-lens__clip">
        <HaloOrb
          portrait={FACE}
          energy={energy}
          pixel={2}
          mix={0.1}
          className="ob-stage__orb"
          style={at(face[0], face[1], face[2], face[2])}
        />
      </div>
    </div>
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

/** The orb's frame and the portrait window: the same two boxes on every step. */
const FRAME = [589, 180, 500, 500] as const;
const PORTRAIT = [1069, 140, 180, 180] as const;

/**
 * The stage beside the setup form. Every step after the welcome keeps the orb
 * in one frame and anima's portrait in one window; only what they show changes:
 * the eyes while it thinks, the face when you meet, the mouth when it speaks.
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
  const framed = (
    energy: number,
    portrait: HaloPortrait,
    options: { accent?: boolean; zoom?: number; tag?: ReactNode } = {},
  ) => (
    <>
      <div
        className={`ob-frame${options.accent ? ' ob-frame--accent' : ''}`}
        style={at(...FRAME)}
      >
        <HaloOrb
          energy={energy}
          mix={0.18}
          zoom={options.zoom}
          className="ob-frame__orb"
        />
        {options.tag}
      </div>
      <Window
        portrait={portrait}
        className="ob-window--accent"
        style={at(...PORTRAIT)}
        energy={Math.min(energy, 0.6)}
      />
    </>
  );
  return (
    <div className="onboarding__scene" data-step={step}>
      {(step === 'welcome' || step === 'existing') && (
        <div className="ob-stage" aria-hidden="true">
          <i className="ob-stage__glow" style={at(350, -54, 940, 940)} />
          <HaloOrb
            energy={0.45}
            mix={0.18}
            className="ob-stage__orb"
            style={at(500, 96, 640, 640)}
          />
          <Lens
            rect={[622, 324, 406, 160]}
            face={[-122, -228, 640]}
            energy={0.45}
          />
          <Window
            portrait={crop(3.6, 0.415, 0.42)}
            className="ob-window--accent"
            style={at(968, 174, 150, 170)}
          />
          <span className="ob-mono" style={at(176, 812)}>
            Two minutes. No sign-up.
          </span>
        </div>
      )}
      {step === 'model' && (
        <div className="ob-stage" aria-hidden="true">
          {framed(0.8, crop(3.2, 0.41, 0.42))}
          {modelLabel && (
            <div className="ob-note" style={at(968, 596, 300)}>
              <span className="onboarding__kicker">Thinks with</span>
              <strong>{modelLabel}</strong>
              {sourceLabel && <span>{sourceLabel}</span>}
            </div>
          )}
          <span className="ob-mono" style={at(589, 700)}>
            Keys stay on this computer.
          </span>
        </div>
      )}
      {step === 'you' && (
        <div className="ob-stage">
          <div className="ob-deco" aria-hidden="true">
            {framed(0.8, crop(1.8, 0.45, 0.43, 1.15))}
          </div>
          {children}
        </div>
      )}
      {step === 'access' && (
        <div className="ob-stage">
          <div className="ob-deco" aria-hidden="true">
            {framed(0.6, crop(3.2, 0.41, 0.42), {
              accent: true,
              tag: (
                <Tag>
                  Home folder
                  {rootPath && (
                    <span className="ob-tag__path">
                      {rootPath.replace(/^\\\\\?\\/, '')}
                    </span>
                  )}
                </Tag>
              ),
            })}
            <p className="ob-mono ob-outside" style={at(589, 700)}>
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
            {framed(0.75, crop(3.4, 0.38, 0.71))}
          </div>
          {children}
        </div>
      )}
    </div>
  );
}
