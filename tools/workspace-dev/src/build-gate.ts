import { createServer } from 'node:net';
import { freemem, totalmem } from 'node:os';

const GIB = 1024 ** 3;
// Why: checking the workspace compiles the daemon twice at once, at 5 to 7 GiB each.
const BUILD_MEMORY_BYTES = 10 * GIB;
// Why: a compiler keeps growing for minutes, so the last build must show up in the
// free memory reading before the next one is measured.
const SETTLE_MS = 60_000;
const POLL_MS = 1_000;
const ANNOUNCE_MS = 60_000;
const GIVE_UP_MS = 30 * 60_000;
const GATE = '\\\\.\\pipe\\anima-rust-build-gate';

export const BUILD_ADMITTED_ENV = 'ANIMA_RUST_BUILD_ADMITTED';

export interface BuildGateDependencies {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  freeMemory: () => number;
  totalMemory: () => number;
  enter: () => Promise<(() => void) | undefined>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  log: (message: string) => void;
}

const gib = (bytes: number) => `${(bytes / GIB).toFixed(1)} GiB`;

// Why: Windows drops the pipe when its owner exits, so a crash cannot leave the gate shut.
export function enterGate(name = GATE): Promise<(() => void) | undefined> {
  return new Promise((done, reject) => {
    const server = createServer();
    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE' || error.code === 'EACCES') done(undefined);
      else reject(error);
    });
    server.listen(name, () => {
      server.unref();
      done(() => server.close());
    });
  });
}

export async function admitRustBuild(
  overrides: Partial<BuildGateDependencies> = {},
): Promise<() => void> {
  const gate: BuildGateDependencies = {
    platform: process.platform,
    env: process.env,
    freeMemory: freemem,
    totalMemory: totalmem,
    enter: enterGate,
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    now: Date.now,
    log: console.warn,
    ...overrides,
  };
  // Why: other systems report cached files as used memory, so the reading means little there.
  if (gate.platform !== 'win32' || gate.env.CI || gate.env[BUILD_ADMITTED_ENV]) {
    return () => undefined;
  }

  const needed = Math.min(BUILD_MEMORY_BYTES, gate.totalMemory() / 4);
  const started = gate.now();
  let announced = -Infinity;
  let leave: (() => void) | undefined;
  try {
    while (true) {
      leave ??= await gate.enter();
      const free = gate.freeMemory();
      if (leave && free >= needed) {
        const open = leave;
        if (free >= needed * 4) {
          open();
          return () => undefined;
        }
        const settled = setTimeout(open, SETTLE_MS);
        settled.unref?.();
        return () => {
          clearTimeout(settled);
          open();
        };
      }
      const now = gate.now();
      if (now - started >= GIVE_UP_MS) {
        throw new Error(
          `This Rust build waited 30 minutes without starting: ${gib(free)} of memory is free and a build needs ${gib(needed)}. Close some sessions or other builds, then run it again.`,
        );
      }
      if (now - announced >= ANNOUNCE_MS) {
        announced = now;
        gate.log(
          leave
            ? `[rust-build] Waiting for memory: ${gib(free)} is free and a build needs ${gib(needed)}.`
            : '[rust-build] Waiting for another Rust build to get going.',
        );
      }
      await gate.sleep(POLL_MS);
    }
  } catch (error) {
    leave?.();
    throw error;
  }
}
