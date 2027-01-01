import { useEffect, useRef, useState } from 'react';
import { dropAgentPicture, useAgentPicture } from '../../hooks/useAgentPicture';
import { useLatest } from '../../hooks/useLatest';
import {
  accentHex,
  useAppearancePreferences,
} from '../../lib/appearance-preferences';
import {
  CHARACTER_BODIES,
  characterBody,
  characterGrain,
  characterTemperament,
  orbEnergy,
  orbPixel,
  useAgentOrbStyle,
  type AgentOrbStyle,
} from '../../lib/orb-style-preferences';
import { HaloOrb } from '../halo/HaloOrb';
import { pixelOrb } from '../PixelArt';
import { pictureBody, type PictureBody } from './character-picture';
import type { CharacterMood } from './character-pose';
import {
  ALERT_COLOR,
  characterStageReady,
  PICTURE_BODY,
  showCharacter,
  type CharacterView,
} from './character-stage';

/** The solid body made from a picture, once it is ready. */
export function usePictureBody(src: string | null): PictureBody | null {
  const [made, setMade] = useState<{ src: string; body: PictureBody }>();
  useEffect(() => {
    if (!src || !characterStageReady()) return;
    let current = true;
    pictureBody(src).then(
      (body) => {
        if (current) setMade({ src, body });
      },
      () => {
        if (current) dropAgentPicture(src);
      },
    );
    return () => {
      current = false;
    };
  }, [src]);
  return made && made.src === src ? made.body : null;
}

/**
 * An agent, drawn as the character or picture its owner chose and acting out
 * what it is doing. The words beside it carry the meaning, so assistive
 * technology skips it. Reduced motion holds each mood still.
 */
export function AgentCharacter({
  agentId,
  mood = 'idle',
  look,
  still = false,
  dozes = false,
  level,
  className = '',
}: {
  agentId: string;
  mood?: CharacterMood;
  /** A look being tried out, before it is saved. */
  look?: AgentOrbStyle;
  still?: boolean;
  /** Naps after the owner has been away for a while. */
  dozes?: boolean;
  /** How loud the voice is, 0 to 1, when the caller measures it. */
  level?: () => number;
  className?: string;
}) {
  const [appearance] = useAppearancePreferences();
  const saved = useAgentOrbStyle(agentId);
  const style = look ?? saved;
  const src = useAgentPicture(
    characterBody(style, true) === 'picture' ? agentId : null,
  );
  const body = characterBody(style, src !== null);
  const picture = usePictureBody(src);
  const accent = style.color ?? accentHex(appearance);
  const [ready] = useState(characterStageReady);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const redraw = useRef<(() => void) | null>(null);
  const held = still || appearance.reduceMotion;
  const drawn = ready && body !== 'orb' && (body !== 'picture' || !!picture);
  const view = useLatest<CharacterView>({
    body:
      body === 'picture'
        ? PICTURE_BODY
        : CHARACTER_BODIES.findIndex((item) => item.id === body),
    accent,
    mood,
    temperament: characterTemperament(style.motion),
    grain: characterGrain(style.grain),
    still: held,
    dozes,
    level,
    picture: (body === 'picture' && picture) || undefined,
    original: style.original,
    eyes: style.eyes ?? { on: !!picture?.cut, x: 0, y: 0 },
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!drawn || !canvas) return;
    const shown = showCharacter(canvas, () => view.current);
    redraw.current = shown?.redraw ?? null;
    return () => {
      redraw.current = null;
      shown?.leave();
    };
  }, [drawn, view]);

  // A still character changes only when its look or mood does.
  const pose = JSON.stringify([style, body, accent, mood, held]);
  useEffect(() => redraw.current?.(), [pose, picture]);

  if (body === 'orb')
    return (
      <HaloOrb
        className={className}
        accent={mood === 'needs' ? ALERT_COLOR : accent}
        energy={
          mood === 'asleep'
            ? 0.1
            : mood === 'idle'
              ? orbEnergy(style.motion)
              : Math.max(0.75, orbEnergy(style.motion))
        }
        pixel={orbPixel(style.grain)}
      />
    );
  return (
    <div
      className={`halo-orb agent-character ${className}`}
      data-motion="agent-orb"
      data-body={body}
      data-mood={mood}
      data-original={(body === 'picture' && style.original) || undefined}
      data-fallback={!ready || undefined}
      style={{ ['--halo-accent' as string]: accent }}
      aria-hidden
    >
      {drawn ? (
        <canvas ref={canvasRef} />
      ) : body === 'picture' && src ? (
        <img src={src} alt="" onError={() => dropAgentPicture(src)} />
      ) : (
        pixelOrb
      )}
    </div>
  );
}
