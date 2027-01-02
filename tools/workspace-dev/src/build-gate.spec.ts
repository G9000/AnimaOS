import { randomUUID } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { admitRustBuild, BUILD_ADMITTED_ENV, enterGate, type BuildGateDependencies } from './build-gate.js';

const GIB = 1024 ** 3;

function pc(overrides: Partial<BuildGateDependencies> = {}) {
  let time = 0;
  const leave = vi.fn();
  const log = vi.fn();
  const gate: Partial<BuildGateDependencies> = {
    platform: 'win32',
    env: {},
    totalMemory: () => 64 * GIB,
    freeMemory: () => 20 * GIB,
    enter: vi.fn(async () => leave),
    sleep: async (ms) => { time += ms; },
    now: () => time,
    log,
    ...overrides,
  };
  return { gate, leave, log, waited: () => time };
}

afterEach(() => { vi.useRealTimers(); });

describe('Rust build gate', () => {
  it('starts at once when memory is free, then lets the next build in after a minute', async () => {
    vi.useFakeTimers();
    const { gate, leave, log, waited } = pc();
    await admitRustBuild(gate);
    expect(waited()).toBe(0);
    expect(log).not.toHaveBeenCalled();
    vi.advanceTimersByTime(59_000);
    expect(leave).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(leave).toHaveBeenCalledOnce();
  });

  it('lets the next build in as soon as a short one ends', async () => {
    vi.useFakeTimers();
    const { gate, leave } = pc();
    (await admitRustBuild(gate))();
    expect(leave).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(120_000);
    expect(leave).toHaveBeenCalledOnce();
  });

  it('never holds others back on a quiet PC', async () => {
    const { gate, leave } = pc({ freeMemory: () => 45 * GIB });
    await admitRustBuild(gate);
    expect(leave).toHaveBeenCalledOnce();
  });

  it('waits for memory, says so once a minute and keeps its turn', async () => {
    const readings = [...Array<number>(90).fill(2 * GIB), 12 * GIB];
    const { gate, log, waited } = pc({ freeMemory: () => readings.shift()! });
    await admitRustBuild(gate);
    expect(waited()).toBe(90_000);
    expect(log).toHaveBeenCalledTimes(2);
    expect(log.mock.calls[0]![0]).toContain('2.0 GiB is free and a build needs 10.0 GiB');
    expect(gate.enter).toHaveBeenCalledOnce();
  });

  it('waits its turn while another build is starting, even with memory free', async () => {
    const leave = vi.fn();
    const turns = [undefined, undefined, leave];
    const { gate, log, waited } = pc({ enter: async () => turns.shift() });
    await admitRustBuild(gate);
    expect(waited()).toBe(2_000);
    expect(log.mock.calls[0]![0]).toContain('another Rust build');
  });

  it('asks a smaller PC for a quarter of its memory', async () => {
    const { gate, waited } = pc({ totalMemory: () => 16 * GIB, freeMemory: () => 4 * GIB });
    await admitRustBuild(gate);
    expect(waited()).toBe(0);
  });

  it('gives up with a clear reason and passes its turn on', async () => {
    const { gate, leave } = pc({ freeMemory: () => GIB });
    await expect(admitRustBuild(gate)).rejects.toThrow(/waited 30 minutes.*1\.0 GiB of memory is free/);
    expect(leave).toHaveBeenCalledOnce();
  });

  it.each([
    ['a nested command', { env: { [BUILD_ADMITTED_ENV]: '1' } }],
    ['CI', { env: { CI: '1' } }],
    ['macOS', { platform: 'darwin' as const }],
  ])('does not hold up %s', async (_name, overrides) => {
    const { gate } = pc({ freeMemory: () => 0, ...overrides });
    await admitRustBuild(gate);
    expect(gate.enter).not.toHaveBeenCalled();
  });

  it.runIf(process.platform === 'win32')('shares one real turn between builds', async () => {
    // Why: a real build on this PC must not hold up the test.
    const name = `\\\\.\\pipe\\anima-gate-spec-${randomUUID()}`;
    const plenty = { env: {}, enter: () => enterGate(name), totalMemory: () => 64 * GIB, freeMemory: () => 20 * GIB, log: vi.fn() };
    const first = await admitRustBuild(plenty);
    let second: (() => void) | undefined;
    const waiting = admitRustBuild({ ...plenty, sleep: () => new Promise((done) => setTimeout(done, 20)) })
      .then((done) => { second = done; });
    await new Promise((done) => setTimeout(done, 100));
    expect(second).toBeUndefined();
    first();
    await waiting;
    second!();
  });
});
