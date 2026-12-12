import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ spawnSync: vi.fn(), spawn: vi.fn(), existsSync: vi.fn() }));
vi.mock('node:child_process', () => ({ spawnSync: native.spawnSync, spawn: native.spawn }));
vi.mock('node:fs', () => ({ existsSync: native.existsSync }));

import {
  codesignArgs,
  DAEMON_SIGNING_IDENTIFIER,
  findDaemonExecutable,
  main,
  parseDaemonDevArgs,
  resolveSigningIdentity,
  SIGNING_IDENTITY_ENV,
} from './rust-daemon-dev.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe('cached daemon startup', () => {
  it('uses the managed debug executable without building or signing it again', () => {
    const target = join(process.cwd(), 'custom-target');
    vi.stubEnv('CARGO_TARGET_DIR', target);
    native.existsSync.mockReturnValue(true);
    native.spawn.mockImplementation(() => { throw new Error('spawn intercepted'); });
    expect(() => main(['--no-build'])).toThrow('spawn intercepted');
    const binary = process.platform === 'win32' ? 'anima-daemon.exe' : 'anima-daemon';
    expect(native.spawn.mock.calls[0][0]).toBe(join(target, 'debug', binary));
    expect(native.spawnSync).not.toHaveBeenCalled();
  });

  it('explains how to build a missing binary without silently compiling', () => {
    vi.stubEnv('CARGO_TARGET_DIR', process.cwd());
    native.existsSync.mockReturnValue(false);
    expect(() => main(['--no-build'])).toThrow(/bun dev.*without --no-build/);
    expect(native.spawnSync).not.toHaveBeenCalled();
    expect(native.spawn).not.toHaveBeenCalled();
  });
});

describe('rust daemon dev signing', () => {
  it('builds through the live cache guard before launching the runtime', () => {
    native.spawnSync.mockReturnValue({ status: 0, stdout: JSON.stringify({ reason: 'compiler-artifact', target: { name: 'anima-daemon', kind: ['bin'] }, executable: '/cache/debug/anima-daemon' }) });
    main(['--build-only']);
    expect(native.spawnSync.mock.calls[0][0]).toBe(process.execPath);
    expect(native.spawnSync.mock.calls[0][1]).toEqual(expect.arrayContaining(['--rust-cache', 'dev', '--', 'cargo', 'build', '--message-format=json-render-diagnostics']));
    const args: string[] = native.spawnSync.mock.calls[0][1];
    expect(args.slice(args.indexOf('--config'), args.indexOf('--config') + 2)).toEqual([
      '--config', 'profile.dev.package.anima-daemon.incremental=true',
    ]);
    expect(native.spawnSync.mock.calls[0][2].env.CARGO_INCREMENTAL).toBe(process.env.CARGO_INCREMENTAL);
  });
  it('signs only on macOS when the identity variable is set', () => {
    const env = { [SIGNING_IDENTITY_ENV]: '  AnimaOS Dev Signing  ' };

    expect(resolveSigningIdentity(env, 'darwin')).toBe('AnimaOS Dev Signing');
    expect(resolveSigningIdentity(env, 'linux')).toBeNull();
    expect(resolveSigningIdentity(env, 'win32')).toBeNull();
    expect(resolveSigningIdentity({}, 'darwin')).toBeNull();
    expect(
      resolveSigningIdentity({ [SIGNING_IDENTITY_ENV]: '   ' }, 'darwin')
    ).toBeNull();
  });

  it('re-signs with a fixed identifier so the designated requirement is stable', () => {
    expect(codesignArgs('AnimaOS Dev Signing', '/repo/target/cargo/debug/anima-daemon')).toEqual([
      '--force',
      '--sign',
      'AnimaOS Dev Signing',
      '--identifier',
      DAEMON_SIGNING_IDENTIFIER,
      '/repo/target/cargo/debug/anima-daemon',
    ]);
  });

  it('finds the daemon binary in cargo JSON output', () => {
    const output = [
      JSON.stringify({
        reason: 'compiler-artifact',
        target: { name: 'anima_daemon', kind: ['lib'] },
        executable: null,
      }),
      'not json',
      JSON.stringify({
        reason: 'compiler-artifact',
        target: { name: 'anima-daemon', kind: ['bin'] },
        executable: '/custom-target/debug/anima-daemon',
      }),
      JSON.stringify({ reason: 'build-finished', success: true }),
    ].join('\n');

    expect(findDaemonExecutable(output)).toBe('/custom-target/debug/anima-daemon');
    expect(findDaemonExecutable('')).toBeNull();
  });

  it('separates launcher flags from daemon arguments', () => {
    expect(parseDaemonDevArgs([])).toEqual({ mode: 'run', daemonArgs: [] });
    expect(parseDaemonDevArgs(['--build-only'])).toEqual({
      mode: 'build',
      daemonArgs: [],
    });
    expect(parseDaemonDevArgs(['--', '--build-only'])).toEqual({
      mode: 'run',
      daemonArgs: ['--build-only'],
    });
  });
});
