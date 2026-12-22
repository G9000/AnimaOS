import { useState } from 'react';

export function useVoiceMeter() {
  const [levels, setLevels] = useState<number[]>([]);
  return {
    levels,
    reset: () => setLevels([]),
    onLevel: (rms: number) => {
      // Compress the dynamic range so quiet speech still registers.
      const level = Math.min(1, Math.sqrt(rms * 5));
      setLevels((history) => [...history.slice(-2), level]);
    },
  };
}

// Reuse the same paths for every microphone sample.
const ribbon = (
  <svg viewBox="0 0 240 64" preserveAspectRatio="none" fill="none">
    {Array.from({ length: 19 }, (_, index) => {
      const depth = (index - 9) / 9;
      const left = 27 + 15 * Math.sin(depth * 1.5);
      const crest = 32 - 28 * Math.sin(depth * 1.6 + 0.47);
      const right = 30 + 12 * Math.cos(depth * 2.7);
      return (
        <path
          key={index}
          vectorEffect="non-scaling-stroke"
          stroke={depth < -0.58 ? 'var(--color-ink)' : 'var(--color-accent)'}
          opacity={0.55 + 0.35 * Math.abs(depth)}
          d={`M0 32 C32 ${38 + depth * 6} 38 ${left} ${52 + 8 * depth} ${left}
              C${74 + 6 * depth} ${left} ${103 + 28 * depth} ${crest} ${132 + 24 * depth} ${crest}
              C${168 + 16 * depth} ${crest} 174 ${right} ${196 + 5 * depth} ${right}
              C214 ${right} 226 32 240 32`}
        />
      );
    })}
  </svg>
);

export function VoiceMeter({ levels }: { levels: readonly number[] }) {
  // The two preceding samples soften the fall between syllables.
  const level = Math.max(
    levels.at(-1) ?? 0,
    (levels.at(-2) ?? 0) * 0.65,
    (levels.at(-3) ?? 0) * 0.3,
  );
  return (
    <span className="voice-level" aria-hidden="true">
      <span
        style={{
          height: Math.round(2 + level * 54),
          opacity: 0.62 + 0.38 * level,
        }}
      >
        {ribbon}
      </span>
    </span>
  );
}
