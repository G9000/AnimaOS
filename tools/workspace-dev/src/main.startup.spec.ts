import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dependencies = vi.hoisted(() => ({
  home: vi.fn(),
  processes: vi.fn(),
  browser: vi.fn(),
}));
vi.mock('./owner-console.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./owner-console.js')>()),
  openConsoleBrowser: dependencies.browser,
}));
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  homedir: dependencies.home,
}));
vi.mock('./process.js', () => ({
  runManagedProcesses: dependencies.processes,
}));

import { run } from './main.js';
import { prepareOwnerCredentials } from './owner-console.js';

let home: string;
let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'anima-dev-startup-'));
  dependencies.home.mockReturnValue(home);
  dependencies.processes.mockReset();
  dependencies.browser.mockReset().mockResolvedValue(undefined);
  vi.stubEnv('ANIMA_LOCAL_ADMIN_TOKEN_FILE', undefined);
  vi.stubEnv('ANIMA_LOCAL_ADMIN_TOKEN', undefined);
  vi.stubEnv('ANIMAOS_RS_CONTROL_PLANE_FILE', undefined);
  vi.stubEnv('ANIMAOS_RS_API_KEY', undefined);
  log = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function reachableDaemon(ownerAccepted: boolean) {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      if (url.endsWith('/api/health')) return Response.json({ status: 'ok' });
      return ownerAccepted
        ? Response.json({ draining: false, inFlight: {} })
        : Response.json(
            { error: 'local owner authorization required' },
            { status: 403 },
          );
    }),
  );
  return requests;
}

describe('existing daemon owner bootstrap', () => {
  it('explains that the running daemon must stop when its owner file is missing', async () => {
    reachableDaemon(false);
    await expect(run(['--console'])).rejects.toThrow(/Stop the running daemon/);
    expect(log).not.toHaveBeenCalled();
    expect(dependencies.browser).not.toHaveBeenCalled();
    expect(dependencies.processes).not.toHaveBeenCalled();
  });

  it('refuses to print a signed link when the running daemon uses another key', async () => {
    prepareOwnerCredentials({}, home, true);
    reachableDaemon(false);
    await expect(run(['--console'])).rejects.toThrow(
      /does not accept.*owner credentials/,
    );
    expect(log).not.toHaveBeenCalled();
    expect(dependencies.processes).not.toHaveBeenCalled();
  });

  it('verifies native owner access without browser metadata or redirect forwarding', async () => {
    const owner = prepareOwnerCredentials({}, home, true);
    const requests = reachableDaemon(true);
    await run(['--console']);
    const probe = requests.find(({ url }) => url.endsWith('/api/system/drain'));
    expect(probe).toBeDefined();
    const headers = new Headers(probe?.init?.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${owner.token}`);
    expect(headers.has('origin')).toBe(false);
    expect(probe?.init?.redirect).toBe('error');
    expect(dependencies.browser).toHaveBeenCalledWith(
      expect.stringContaining('http://localhost:4200/?anima-login='),
    );
    expect(dependencies.processes).not.toHaveBeenCalled();
  });

  it('keeps the optional API key separate from the owner credential', async () => {
    const owner = prepareOwnerCredentials({}, home, true);
    vi.stubEnv('ANIMAOS_RS_API_KEY', 'synthetic-api-key');
    const requests = reachableDaemon(true);
    await run(['--console']);
    const headers = new Headers(
      requests.find(({ url }) => url.endsWith('/api/system/drain'))?.init
        ?.headers,
    );
    expect(headers.get('authorization')).toBe(`Bearer ${owner.token}`);
    expect(headers.get('x-api-key')).toBe('synthetic-api-key');
  });
});

describe('independent development services', () => {
  it('--all starts one Rust daemon, the console and both docs sites', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    );
    dependencies.processes.mockResolvedValue(undefined);
    await run(['--host', 'rust', '--all', '--no-open']);
    expect(dependencies.processes).toHaveBeenCalledOnce();
    expect(
      dependencies.processes.mock.calls[0]?.[0].map(
        (p: { name: string }) => p.name,
      ),
    ).toEqual([
      'rust-daemon',
      '@animaos/web',
      '@animaos/docs',
      '@animaos/contributor-docs',
    ]);
  });

  it('--docs skips daemon probes and owner bootstrap', async () => {
    const fetch = vi.fn().mockRejectedValue(new Error('No daemon needed'));
    vi.stubGlobal('fetch', fetch);
    dependencies.processes.mockResolvedValue(undefined);
    await run(['--docs']);
    expect(fetch).not.toHaveBeenCalled();
    expect(dependencies.browser).not.toHaveBeenCalled();
    expect(dependencies.processes).toHaveBeenCalledOnce();
    expect(
      dependencies.processes.mock.calls[0]?.[0].map(
        (p: { name: string }) => p.name,
      ),
    ).toEqual(['@animaos/docs', '@animaos/contributor-docs']);
    expect(log).not.toHaveBeenCalled();
  });

  it('rejects conflicting service selections before startup', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No network')));
    await expect(run(['--docs', '--all'])).rejects.toThrow(/Choose one/);
    expect(dependencies.processes).not.toHaveBeenCalled();
  });

  it('rejects unknown options without starting the default app', async () => {
    const fetch = vi.fn().mockRejectedValue(new Error('No network'));
    vi.stubGlobal('fetch', fetch);
    await expect(run(['--unknown'])).rejects.toThrow(
      /Unknown development option/,
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(dependencies.processes).not.toHaveBeenCalled();
  });
});

function holdServicesOpen() {
  let finish!: () => void;
  const running = new Promise<void>((resolve) => {
    finish = resolve;
  });
  dependencies.processes.mockReturnValue(running);
  return finish;
}

describe('automatic owner console', () => {
  it('passes --no-build only to a new daemon and warns about skipped Rust changes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    );
    dependencies.processes.mockResolvedValue(undefined);
    await run(['--no-build']);
    const [daemon, web] = dependencies.processes.mock.calls[0][0];
    expect(daemon.args).toEqual([
      'run',
      '--filter',
      'rust-daemon',
      'dev',
      '--no-build',
    ]);
    expect(web.args).not.toContain('--no-build');
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/last build.*Rust changes/i),
    );
  });

  it('opens promptly when a warm daemon starts between one-second polls', async () => {
    vi.useFakeTimers();
    let listening = false;
    const finishServices = holdServicesOpen();
    vi.stubGlobal('fetch', async () => {
      if (!listening) throw new Error('ECONNREFUSED');
      return new Response(null, { status: 200 });
    });
    const running = run([]);
    try {
      await vi.advanceTimersByTimeAsync(1_010);
      expect(dependencies.browser).not.toHaveBeenCalled();
      listening = true;
      await vi.advanceTimersByTimeAsync(250);
      expect(dependencies.browser).toHaveBeenCalledOnce();
    } finally {
      finishServices();
      await running;
    }
  });

  it('waits on the daemon directly during a long build before probing Vite', async () => {
    vi.useFakeTimers();
    const daemon = 'http://127.0.0.1:8080/api/health';
    const proxy = 'http://localhost:4200/api/health';
    let listening = false;
    const finishServices = holdServicesOpen();
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      requests.push(url);
      if (!listening) throw new Error('ECONNREFUSED');
      return new Response(null, { status: 200 });
    });
    const running = run([]);
    try {
      await vi.advanceTimersByTimeAsync(5_000);
      const initialProbes = requests.length;
      expect(initialProbes).toBeLessThanOrEqual(2 + 5_000 / 250);
      await vi.advanceTimersByTimeAsync(55_000);
      expect(dependencies.processes).toHaveBeenCalledOnce();
      expect(requests).not.toContain(proxy);
      expect(requests.length - initialProbes).toBeLessThanOrEqual(55);
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/daemon.*30s/i));
      expect(dependencies.browser).not.toHaveBeenCalled();
      listening = true;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(requests.slice(-2)).toEqual([daemon, proxy]);
      expect(dependencies.browser).toHaveBeenCalledOnce();
    } finally {
      finishServices();
      await running;
    }
  });

  it('stops waiting and reports a failed build without opening a page', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    );
    dependencies.processes.mockRejectedValue(new Error('cargo build failed'));
    await expect(run([])).rejects.toThrow('cargo build failed');
    expect(vi.getTimerCount()).toBe(0);
    expect(dependencies.browser).not.toHaveBeenCalled();
  });

  it('opens one signed page only after the frontend proxy is ready', async () => {
    prepareOwnerCredentials({}, home, true);
    let ready = false;
    const finishServices = holdServicesOpen();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url === 'http://localhost:4200/api/health')
          return new Response(null, { status: ready ? 200 : 503 });
        if (url.endsWith('/api/health')) return Response.json({ status: 'ok' });
        return Response.json({ draining: false, inFlight: {} });
      }),
    );
    const running = run([]);
    try {
      await vi.waitFor(() =>
        expect(dependencies.processes).toHaveBeenCalledOnce(),
      );
      expect(dependencies.browser).not.toHaveBeenCalled();
      ready = true;
      await vi.waitFor(() =>
        expect(dependencies.browser).toHaveBeenCalledOnce(),
      );
      expect(dependencies.browser).toHaveBeenCalledWith(
        expect.stringContaining('http://localhost:4200/?anima-login='),
      );
      expect(log.mock.calls.flat().join(' ')).not.toContain('anima-login=');
    } finally {
      finishServices();
      await running;
    }
  });

  it('prints a fresh manual link without opening when --no-open is requested', async () => {
    prepareOwnerCredentials({}, home, true);
    reachableDaemon(true);
    await run(['--console', '--no-open']);
    expect(dependencies.browser).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('anima-login='));
  });

  it('keeps the server workflow available and mints a fresh fallback after browser failure', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const started = Date.UTC(2026, 9, 26, 0, 0);
    vi.setSystemTime(started);
    prepareOwnerCredentials({}, home, true);
    reachableDaemon(true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    dependencies.browser.mockImplementation(async () => {
      vi.setSystemTime(started + 20_000);
      throw new Error('Native error containing a sensitive launch argument');
    });
    await run(['--console']);
    expect(dependencies.browser).toHaveBeenCalledOnce();
    const fallback = log.mock.calls
      .flat()
      .find(
        (value: unknown) =>
          typeof value === 'string' && value.includes('?anima-login='),
      );
    expect(fallback).toBeDefined();
    const issued = new URL(fallback as string).searchParams
      .get('anima-login')!
      .split('.')[0];
    expect(Number(issued)).toBe((started + 20_000) / 1000);
    expect(warn.mock.calls.flat().join(' ')).not.toContain('sensitive');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('automatically'));
  });
});
