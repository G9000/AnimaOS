import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { consoleLaunchUrl, openConsoleBrowser, prepareOwnerCredentials } from './owner-console.js';
import {
  getHostDefinition,
  hostProcessEnv,
  type HostDefinition,
  type HostKey,
} from './hosts.js';
import {
  runManagedProcesses,
  type ManagedProcessDefinition,
} from './process.js';

export interface WorkspaceDevPlan {
  host: HostDefinition;
  processes: ManagedProcessDefinition[];
}

export type DevSurface = 'app' | 'docs' | 'game' | 'playground' | 'all';

export interface WorkspaceDevPlanOptions {
  surface?: DevSurface;
  reuseExistingHost?: boolean;
  noBuild?: boolean;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  ownerEnv?: Record<string, string>;
}

export function parseHostArg(argv: string[]): HostKey {
  const hostFlagIndex = argv.findIndex((value) => value === '--host');
  const nextValue = hostFlagIndex >= 0 ? argv[hostFlagIndex + 1] : undefined;

  if (!nextValue) {
    return 'rust';
  }

  return nextValue as HostKey;
}

export function buildWorkspaceDevPlan(
  hostName: string,
  options: WorkspaceDevPlanOptions = {},
): WorkspaceDevPlan {
  const host = getHostDefinition(hostName);

  const surface = options.surface ?? 'app';
  const assistant =
    surface === 'app' || surface === 'playground' || surface === 'all';
  const processes: ManagedProcessDefinition[] = [];

  if (assistant && !options.reuseExistingHost) {
    processes.push({
      name: host.projectName,
      command: 'bun',
      args: ['run', '--filter', host.projectName, 'dev', ...(options.noBuild ? ['--no-build'] : [])],
      env: {
        ...hostProcessEnv(host, options.env, options.homeDir),
        ...options.ownerEnv,
      },
    });
  }

  const browserEnv = { UI_BACKEND_ORIGIN: host.baseUrl, VITE_HOST_KEY: host.key };
  if (surface === 'app' || surface === 'all') {
    processes.push({
      name: '@animaos/web',
      command: 'bun',
      args: ['run', '--filter', '@animaos/web', 'dev'],
      env: browserEnv,
    });
  }
  if (surface === 'playground' || surface === 'all') {
    processes.push({
      name: '@animaos/playground',
      command: 'bun',
      args: ['run', '--filter', '@animaos/playground', 'dev'],
      env: browserEnv,
    });
  }
  if (surface === 'docs' || surface === 'all') {
    for (const name of ['@animaos/docs', '@animaos/contributor-docs']) {
      processes.push({
        name,
        command: 'bun',
        args: ['run', '--filter', name, 'dev'],
      });
    }
  }
  if (surface === 'game' || surface === 'all') {
    processes.push({
      name: 'Village game',
      command: 'bun',
      args: ['run', 'dev'],
      cwd: fileURLToPath(new URL('../../../poc/village/', import.meta.url)),
    });
  }

  return {
    host,
    processes,
  };
}

function parseSurface(argv: string[]): DevSurface {
  const flags = [
    ['--docs', 'docs'],
    ['--game', 'game'],
    ['--playground', 'playground'],
    ['--all', 'all'],
  ] as const;
  const selected = flags.filter(([flag]) => argv.includes(flag));
  if (selected.length > 1) {
    throw new Error(
      'Choose one development service: --docs, --game, --playground or --all.',
    );
  }
  return selected[0]?.[1] ?? 'app';
}

export async function run(argv: string[]): Promise<void> {
  const surface = parseSurface(argv);
  const hostName = parseHostArg(argv);
  const host = getHostDefinition(hostName);
  if (surface === 'docs' || surface === 'game') {
    if (argv.includes('--console')) {
      throw new Error('--console requires the app or playground development service.');
    }
    await runManagedProcesses(
      buildWorkspaceDevPlan(hostName, { surface }).processes,
    );
    return;
  }
  const reuseExistingHost = await isHostReachable(host.baseUrl);
  const consoleOnly = argv.includes('--console');
  if (consoleOnly && !reuseExistingHost)
    throw new Error(
      'Start bun dev before requesting a fresh owner console link.',
    );
  let owner: ReturnType<typeof prepareOwnerCredentials>;
  try {
    owner = prepareOwnerCredentials(process.env, homedir(), !reuseExistingHost);
  } catch (error) {
    if (!reuseExistingHost) throw error;
    throw new Error(
      `A daemon is already running at ${host.baseUrl}, but bun dev cannot load its owner credentials. ` +
        'Stop the running daemon with its launcher, then run bun dev again; or set ANIMA_LOCAL_ADMIN_TOKEN_FILE to the token file it uses.',
    );
  }
  if (
    reuseExistingHost &&
    !(await acceptsOwnerCredentials(
      host.baseUrl,
      owner.token,
      process.env.ANIMAOS_RS_API_KEY,
    ))
  ) {
    throw new Error(
      `The daemon at ${host.baseUrl} does not accept the configured owner credentials. ` +
        'Set ANIMA_LOCAL_ADMIN_TOKEN_FILE to its matching token file, or stop the running daemon with its launcher before starting bun dev.',
    );
  }
  const consoleOrigin = surface === 'playground'
    ? 'http://localhost:4201'
    : 'http://localhost:4200';
  const refreshCommand = surface === 'playground'
    ? 'bun dev --playground --console'
    : 'bun dev --console';
  const showConsole = async () => {
    if (!argv.includes('--no-open')) {
      console.log('Opening your approved Anima console…');
      try {
        await openConsoleBrowser(consoleLaunchUrl(consoleOrigin, owner.token));
        return;
      } catch {
        console.warn('Could not open your browser automatically. Use the owner console link below.');
      }
    }
    // A failed opener may have consumed the first link's TTL; mint this only now.
    console.log('Owner console link (expires in 15 seconds; refresh with ' + refreshCommand + '):');
    console.log(consoleLaunchUrl(consoleOrigin, owner.token));
  };
  if (consoleOnly) {
    await showConsole();
    return;
  }
  const noBuild = argv.includes('--no-build');
  const plan = buildWorkspaceDevPlan(hostName, {
    surface,
    reuseExistingHost,
    noBuild,
    ownerEnv: owner.daemonEnv,
  });
  const stopAnnouncement = new AbortController();
  if (!reuseExistingHost) {
    console.log(noBuild
      ? 'Starting the daemon from the last build. New Rust changes will be skipped.'
      : 'Starting the Rust daemon. Rebuilding after Rust changes can take several minutes.');
  }
  const announcement = announceWhenReady(
    host.baseUrl,
    consoleOrigin,
    stopAnnouncement.signal,
    showConsole,
  );
  try {
    await runManagedProcesses(plan.processes);
  } finally {
    stopAnnouncement.abort();
    await announcement;
  }
}

async function announceWhenReady(
  daemonOrigin: string,
  origin: string,
  signal: AbortSignal,
  announce: () => Promise<void>,
): Promise<void> {
  const started = Date.now();
  let nextUpdate = started + 30_000;
  while (!signal.aborted) {
    // Vite logs a proxy error for every probe while Cargo is still building.
    const daemonReady = await isHostReachable(daemonOrigin);
    if (signal.aborted) return;
    if (daemonReady && (await isHostReachable(origin))) {
      if (!signal.aborted) await announce();
      return;
    }
    const now = Date.now();
    if (!signal.aborted && now >= nextUpdate) {
      const service = daemonReady ? 'the console proxy' : 'the Rust daemon';
      console.log(`Waiting for ${service} (${Math.floor((now - started) / 1000)}s elapsed)…`);
      nextUpdate = now + 30_000;
    }
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const warmStart = now - started < 5_000;
      const timer = setTimeout(finish, daemonReady || warmStart ? 250 : 1_000);
      signal.addEventListener('abort', finish, { once: true });
      if (signal.aborted) finish();
    });
  }
}

async function isHostReachable(baseUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl}/api/health`, {
      signal: AbortSignal.timeout(2_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function acceptsOwnerCredentials(
  baseUrl: string,
  token: string,
  apiKey?: string,
): Promise<boolean> {
  try {
    const headers = new Headers({ authorization: `Bearer ${token}` });
    if (apiKey) headers.set('x-api-key', apiKey);
    const response = await fetch(`${baseUrl}/api/system/drain`, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(2_000),
    });
    if (!response.ok) return false;
    const body: unknown = await response.json();
    return (
      typeof body === 'object' &&
      body !== null &&
      'draining' in body &&
      typeof body.draining === 'boolean' &&
      'inFlight' in body &&
      typeof body.inFlight === 'object' &&
      body.inFlight !== null &&
      !Array.isArray(body.inFlight)
    );
  } catch {
    return false;
  }
}

const isEntrypoint =
  (
    import.meta as ImportMeta & {
      main?: boolean;
    }
  ).main === true;

if (isEntrypoint) {
  void run(process.argv.slice(2)).catch((error: unknown) => {
    const message =
      error instanceof Error ? error.message : 'workspace-dev failed';
    console.error(message);
    process.exitCode = 1;
  });
}
