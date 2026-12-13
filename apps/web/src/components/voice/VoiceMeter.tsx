import { useState } from 'react';

const BARS = 24;

export function useVoiceMeter() {
  const [levels, setLevels] = useState<number[]>([]);
  return {
    levels,
    reset: () => setLevels([]),
    onLevel: (rms: number) => {
      // Compress the dynamic range so quiet speech still registers.
      const level = Math.min(1, Math.sqrt(rms * 5));
      setLevels((history) => [...history.slice(1 - BARS), level]);
    },
  };
}

export function VoiceMeter({ levels }: { levels: readonly number[] }) {
  return (
    <span className="voice-level" aria-hidden="true">
      {Array.from({ length: BARS }, (_, index) => {
        const level = levels[levels.length - BARS + index] ?? 0;
        return (
          <span key={index} style={{ height: Math.round(3 + level * 19) }} />
        );
      })}
    </span>
  );
}
