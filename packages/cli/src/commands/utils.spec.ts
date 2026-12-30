import { expect, it } from 'vitest';
import { displayTokenCount, toRuntimeTaskResult } from './utils.js';

it('labels unavailable and partial token counts while preserving reported zeros', () => {
  const zero = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  expect(displayTokenCount(zero, false)).toBe('0');
  expect(displayTokenCount(zero)).toBe('unavailable');
  expect(displayTokenCount({ ...zero, usageStatus: 'known' })).toBe('0');
  expect(displayTokenCount({ ...zero, usageStatus: 'unknown' })).toBe(
    'unavailable',
  );
  expect(
    displayTokenCount({ ...zero, totalTokens: 8, usageStatus: 'partial' }),
  ).toBe('8 reported');
});

it('converts nullable daemon result fields at the runtime display boundary', () => {
  expect(
    toRuntimeTaskResult({
      status: 'success',
      data: { text: 'done' },
      error: null,
      durationMs: 7,
    }),
  ).toEqual({ status: 'success', data: { text: 'done' }, durationMs: 7 });
  expect(
    toRuntimeTaskResult({
      status: 'error',
      data: null,
      error: 'failed',
      durationMs: 8,
    }),
  ).toEqual({ status: 'error', error: 'failed', durationMs: 8 });
});
