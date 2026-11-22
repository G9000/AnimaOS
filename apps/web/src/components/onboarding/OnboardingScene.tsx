import type { CSSProperties, ReactNode } from 'react';
import { HaloOrb, type HaloPortrait } from '../halo/HaloOrb';

export type SceneStep =
  'welcome' | 'existing' | 'model' | 'you' | 'access' | 'voice';

const FACE: HaloPortrait = {
  src: '/anima-keyart.webp',
  reveal: 1,
  zoom: 1,
  cx: 0.34,
  cy: 0.45,
  contrast: 1.3,
  mask: 1,
};

/** A rectangle on the orb, as fractions of the orb's box. */
type Rect = readonly [x: number, y: number, w: number, h: number];

/**
 * What each step frames: the face on arrival, the head while it thinks, the
 * eyes when you meet, a boundary around its home, the mouth when it speaks.
 */
const FRAMES: Record<
  SceneStep,
  {
    index: string;
    label: string;
    rect: Rect;
    energy: number;
    accent?: boolean;
    /** A plain boundary rather than a lens onto the face. */
    boundary?: boolean;
    note?: string;
  }
> = {
  welcome: {
    index: '00',
    label: '✦ Hello',
    rect: [0.19, 0.36, 0.62, 0.25],
    energy: 0.45,
    note: 'Two minutes. No sign-up.',
  },
  existing: {
    index: '00',
    label: '✦ Welcome back',
    rect: [0.19, 0.36, 0.62, 0.25],
    energy: 0.45,
    note: 'Nothing in the folder is changed.',
  },
  model: {
    index: '01',
    label: 'Brain',
    rect: [0.27, 0.17, 0.46, 0.22],
    energy: 0.8,
    note: 'Keys stay on this computer.',
  },
  you: {
    index: '02',
    label: 'You',
    rect: [0.24, 0.36, 0.52, 0.15],
    energy: 0.6,
    note: 'Change any of this later in Settings.',
  },
  access: {
    index: '03',
    label: 'Home folder',
    rect: [0.2, 0.2, 0.6, 0.6],
    energy: 0.6,
    accent: true,
    boundary: true,
    note: 'Everything outside it stays closed unless you add it.',
  },
  voice: {
    index: '04',
    label: 'Voice',
    rect: [0.36, 0.7, 0.3, 0.14],
    energy: 0.75,
    accent: true,
  },
};

/** Selection handles: square marks on the corners of the live item. */
function Handles() {
  return (
    <>
      {(['tl', 'tr', 'bl', 'br'] as const).map((corner) => (
        <span key={corner} className="ob-handle" data-corner={corner} />
      ))}
    </>
  );
}

/**
 * The stage beside the setup card: anima's orb with one frame on it, and a
 * column of cards showing what the owner's choices add up to.
 */
export function OnboardingScene({
  step,
  rootPath,
  lively = false,
  children,
}: {
  step: SceneStep;
  rootPath: string;
  /** The orb picks up while anima is speaking. */
  lively?: boolean;
  children?: ReactNode;
}) {
  const frame = FRAMES[step];
  const [x, y, w, h] = frame.rect;
  const energy = lively ? 1 : frame.energy;
  const path = rootPath.replace(/^\\\\\?\\/, '');
  return (
    <div className="onboarding__scene" data-step={step}>
      <div className="ob-stage">
        <div className="ob-stage__figure" aria-hidden="true">
          <div className="ob-orb">
            <i className="ob-orb__glow" />
            <HaloOrb energy={energy} mix={0.18} className="ob-orb__halo" />
            <div
              className={`ob-lens${frame.accent ? ' ob-lens--accent' : ''}${frame.boundary ? ' ob-lens--boundary' : ''}`}
              style={
                { '--lx': x, '--ly': y, '--lw': w, '--lh': h } as CSSProperties
              }
            >
              {!frame.boundary && (
                <div className="ob-lens__clip">
                  <HaloOrb
                    portrait={FACE}
                    energy={energy}
                    pixel={2}
                    mix={0.1}
                    className="ob-lens__orb"
                  />
                </div>
              )}
              <Handles />
              <span className="ob-caption">
                <i>{frame.index}</i>
                <b data-hot={frame.accent || step === 'welcome' || undefined}>
                  {frame.label}
                </b>
                {step === 'access' && path && (
                  <span className="ob-caption__path">{path}</span>
                )}
              </span>
            </div>
          </div>
          {frame.note && <p className="ob-mono ob-stage__note">{frame.note}</p>}
        </div>
        {children ? <div className="ob-stage__side">{children}</div> : null}
      </div>
    </div>
  );
}
