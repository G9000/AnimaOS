import { useState } from 'react';

export function useResetOnChange(
  values: readonly unknown[],
  reset: () => void,
): void {
  const [previous, setPrevious] = useState<readonly unknown[] | null>(null);
  if (
    previous !== null &&
    previous.length === values.length &&
    previous.every((value, index) => Object.is(value, values[index]))
  )
    return;
  setPrevious(values);
  reset();
}
