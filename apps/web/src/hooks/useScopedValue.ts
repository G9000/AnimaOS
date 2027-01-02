import { useState } from 'react';
import { useRenderScope } from './useRenderScope';

export function useScopedValue<T>(
  create: () => T,
  ...scope: readonly unknown[]
): T {
  const owner = useRenderScope(...scope);
  const [made, setMade] = useState(() => ({ owner, value: create() }));
  if (made.owner === owner) return made.value;
  const next = { owner, value: create() };
  setMade(next);
  return next.value;
}
