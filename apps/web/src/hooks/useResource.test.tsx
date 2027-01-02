import { StrictMode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { LoadResource, ResourceState } from '../lib/resource';
import { useResource } from './useResource';

function deferredLoad() {
  const calls: {
    signal: AbortSignal;
    version: unknown;
    resolve: (value: string) => void;
    reject: (cause: unknown) => void;
  }[] = [];
  const load: LoadResource<string> = (signal, _current, version) =>
    new Promise((resolve, reject) => {
      calls.push({ signal, version, resolve, reject });
    });
  return { calls, load };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test('reads once and shows what came back', async () => {
  const { calls, load } = deferredLoad();
  const view = renderHook(() => useResource(load));
  expect(view.result.current).toMatchObject({ data: undefined, loading: true });
  await act(async () => calls[0].resolve('a'));
  expect(view.result.current).toMatchObject({ data: 'a', loading: false });
  expect(calls).toHaveLength(1);
});

test('strict mode leaves one live read', async () => {
  const { calls, load } = deferredLoad();
  const view = renderHook(() => useResource(load), { wrapper: StrictMode });
  const live = calls.filter((call) => !call.signal.aborted);
  expect(live).toHaveLength(1);
  await act(async () => live[0].resolve('a'));
  expect(view.result.current.data).toBe('a');
});

test('a new load starts empty and ignores the old answer', async () => {
  const first = deferredLoad();
  const second = deferredLoad();
  const view = renderHook(({ load }) => useResource(load), {
    initialProps: { load: first.load },
  });
  view.rerender({ load: second.load });
  expect(first.calls[0].signal.aborted).toBe(true);
  await act(async () => first.calls[0].resolve('old'));
  expect(view.result.current).toMatchObject({ data: undefined, loading: true });
  await act(async () => second.calls[0].resolve('new'));
  expect(view.result.current.data).toBe('new');
});

test('a new version reads again and keeps what is shown', async () => {
  const { calls, load } = deferredLoad();
  const loading: boolean[] = [];
  const view = renderHook(
    ({ version }) => {
      const resource = useResource(load, { version });
      loading.push(resource.loading);
      return resource;
    },
    { initialProps: { version: 1 } },
  );
  await act(async () => calls[0].resolve('a'));
  loading.length = 0;
  view.rerender({ version: 2 });
  expect(loading.every(Boolean)).toBe(true);
  expect(view.result.current).toMatchObject({ data: 'a', loading: true });
  expect(calls[1].version).toBe(2);
  await act(async () => calls[1].resolve('b'));
  expect(view.result.current).toMatchObject({ data: 'b', loading: false });
});

test('a failed read keeps the data until it starts over', async () => {
  const { calls, load } = deferredLoad();
  const view = renderHook(() => useResource(load));
  await act(async () => calls[0].resolve('a'));
  act(() => {
    void view.result.current.refresh();
  });
  await act(async () => calls[1].reject('offline'));
  expect(view.result.current).toMatchObject({ data: 'a', error: 'offline' });
  act(() => {
    void view.result.current.restart();
  });
  expect(view.result.current).toMatchObject({
    data: undefined,
    error: undefined,
    loading: true,
  });
});

test('nothing is read while it is off or has no load', () => {
  const { calls, load } = deferredLoad();
  const off = renderHook(() => useResource(load, { enabled: false }));
  const none = renderHook(() => useResource<string>(null));
  act(() => {
    void off.result.current.refresh();
  });
  expect(calls).toHaveLength(0);
  expect(off.result.current.loading).toBe(false);
  expect(none.result.current.loading).toBe(false);
});

test('repeats until told to stop and stops when it closes', async () => {
  let reads = 0;
  const load = async () => ++reads;
  const nextRead = (settled: ResourceState<number>) =>
    settled.reads < 3 ? 1000 : null;
  const view = renderHook(() => useResource(load, { nextRead }));
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(view.result.current).toMatchObject({ data: 3, reads: 3 });
  await act(async () => view.result.current.refresh());
  expect(view.result.current).toMatchObject({ data: 4, reads: 1 });
  view.unmount();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(reads).toBe(4);
});

test('a late change for something no longer shown is not shown', async () => {
  const first = deferredLoad();
  const second = deferredLoad();
  const view = renderHook(({ load }) => useResource(load), {
    initialProps: { load: first.load },
  });
  const old = view.result.current;
  expect(old.isCurrent()).toBe(true);
  view.rerender({ load: second.load });
  act(() => old.setData('late'));
  act(() => {
    void old.refresh();
  });
  expect(old.isCurrent()).toBe(false);
  expect(first.calls).toHaveLength(1);
  expect(view.result.current.data).toBeUndefined();
});
