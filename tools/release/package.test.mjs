import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import cargoConfig from '../../.cargo/config.toml';
import releaseConfig from '../../dist-workspace.toml';
import { rustNativeTools } from '../workspace-dev/src/rust-native-tools.ts';
import * as packaging from './package.mjs';
const { configuration, generateAssets } = packaging;

const template = readFileSync(
  new URL('./nsis-installer.nsi', import.meta.url),
  'utf8',
);

describe('native installer lifecycle', () => {
  test('installation and uninstall refuse a running Anima instead of terminating work', () => {
    const guard =
      template.match(/!macro CheckIfAppIsRunning\b([\s\S]*?)!macroend/)?.[1] ??
      '';
    expect(guard).toContain('FindProcess');
    expect(guard).not.toContain('KillProcess');
    expect(guard).toContain('Close Anima');
    expect(guard).toContain('SetErrorLevel 3');
    expect(guard).toContain('Abort');
    expect(template.match(/!insertmacro CheckIfAppIsRunning/g)?.length).toBe(2);
  });

  test('uninstall removes login startup only when it belongs to this installation', () => {
    expect(template).toContain(
      'ReadRegStr $R7 HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "AnimaOS"',
    );
    expect(template).toContain('StrCmp $R7');
    expect(template).toContain('supervise --background');
    expect(template).toContain(
      'DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "AnimaOS"',
    );
    expect(template).not.toContain('RmDir /r "{{unescape_dollar_sign this}}"');
  });

  test('silent installs compare the installed version before changing an installation', () => {
    const init =
      template.match(/Function \.onInit\b([\s\S]*?)FunctionEnd/)?.[1] ?? '';
    expect(init).toContain('Call EnforceInstalledVersion');
    expect(template).toContain('Function ReadInstalledVersion');
    expect(template).toContain('SetErrorLevel 4');
  });

  test('upgrade retains only matching login startup and retargets it after success', () => {
    const success =
      template.match(/Function \.onInstSuccess\b([\s\S]*?)FunctionEnd/)?.[1] ??
      '';
    expect(template).toContain('Var PreviousInstallDirectory');
    expect(template).toContain('Var PreviousAutostartCommand');
    expect(success).toContain('Call RestoreUpgradeAutostart');
    const restore =
      template.match(
        /Function RestoreUpgradeAutostart\b([\s\S]*?)FunctionEnd/,
      )?.[1] ?? '';
    expect(restore).toContain('$PreviousAutostartCommand');
    expect(restore).toContain('WriteRegStr HKCU');
    expect(restore).toContain('$INSTDIR');
  });

  test('explicit same-version maintenance uninstall exits after successful removal', () => {
    const leave =
      template.match(
        /Function PageLeaveReinstall\b([\s\S]*?)FunctionEnd/,
      )?.[1] ?? '';
    const success = leave.slice(leave.indexOf('Delete $R1'));
    expect(success).toMatch(/\$\{If\} \$R5 == "2"\s+Quit\s+\$\{EndIf\}/);
    expect(success.indexOf('Quit')).toBeLessThan(
      success.indexOf('reinst_done:'),
    );
  });

  test('uninstall removes only its matching remembered directory and an empty product key', () => {
    const uninstall =
      template.match(/Section Uninstall\b([\s\S]*?)SectionEnd/)?.[1] ?? '';
    expect(uninstall).toContain('ReadRegStr $R7 SHCTX "${MANUPRODUCTKEY}" ""');
    expect(uninstall).toContain(
      'StrCmp $R7 $INSTDIR 0 keep_other_install_directory',
    );
    expect(uninstall).toContain('DeleteRegValue SHCTX "${MANUPRODUCTKEY}" ""');
    expect(uninstall).toContain(
      'DeleteRegKey /ifempty SHCTX "${MANUPRODUCTKEY}"',
    );
    expect(uninstall).not.toMatch(/DeleteRegKey SHCTX "\$\{MANUPRODUCTKEY\}"/);
  });
});

describe('native package configuration', () => {
  test('Windows update versions are scoped to the Windows installer', () => {
    const value = '0.1.1-preview.42';
    expect(packaging.packageVersion('win32', value)).toBe(value);
    expect(packaging.packageVersion('win32', '1.2.3')).toBe('1.2.3');
    expect(packaging.packageVersion('linux', value)).toBe(
      packaging.packageVersion('linux'),
    );
    for (const bad of [
      '1.2.3-beta.1',
      '1.2.3+4',
      '1.2.3-preview.01',
      '1.2.3\n',
      '65536.0.1',
      '01.0.1',
    ]) {
      expect(() => packaging.packageVersion('win32', bad)).toThrow('version');
    }
    expect(template).toContain(
      'VIAddVersionKey "InternalName" "dev.animaos.anima.windows-x64.setup"',
    );
    expect(template).toContain(
      'VIAddVersionKey "OriginalFilename" "anima_${VERSION}_x64-setup.exe"',
    );
  });

  test('publishes only a plan tag matching the workspace release version', () => {
    expect(
      packaging.validateReleasePlan({ announcement_tag: 'v0.1.0' }, '0.1.0'),
    ).toBe('v0.1.0');
    expect(() =>
      packaging.validateReleasePlan({ announcement_tag: 'v9.9.9' }, '0.1.0'),
    ).toThrow('does not match');
    expect(() =>
      packaging.validateReleasePlan(
        { announcement_tag: 'v0.1.0\nextra' },
        '0.1.0',
      ),
    ).toThrow('does not match');
    expect(() => packaging.validateReleasePlan({}, '0.1.0')).toThrow(
      'does not match',
    );
  });

  test('refuses portable or UI-less binaries and a different release version', () => {
    const valid = { version: '0.1.0', bundledUi: true, nativeInstall: true };
    expect(() =>
      packaging.validateBuildInfo({ ...valid, nativeInstall: false }, '0.1.0'),
    ).toThrow('native-install');
    expect(() =>
      packaging.validateBuildInfo({ ...valid, bundledUi: false }, '0.1.0'),
    ).toThrow('bundled-ui');
    expect(() => packaging.validateBuildInfo(valid, '9.9.9')).toThrow(
      'version',
    );
    expect(() => packaging.validateBuildInfo(valid, '0.1.0')).not.toThrow();
  });

  test('selects package formats and preserves the app identity on each supported host', () => {
    const notice =
      'packages/core-rust/crates/anima-model-adapters/WHISPER-NOTICE';
    expect(releaseConfig.dist.include).toContain(notice);
    expect(existsSync(join(packaging.ROOT, notice))).toBe(true);
    for (const [platform, arch, formats] of [
      ['win32', 'x64', ['nsis']],
      ['linux', 'x64', ['deb', 'appimage']],
      ['darwin', 'arm64', ['app', 'dmg']],
      ['darwin', 'x64', ['app', 'dmg']],
    ]) {
      const config = configuration(
        platform,
        arch,
        '/build/anima',
        '/packages',
        '/icons',
      );
      expect(config.formats).toEqual(formats);
      expect(config.resources).toContainEqual({
        src: join(packaging.ROOT, notice),
        target: 'WHISPER-NOTICE.txt',
      });
      expect(config.identifier).toBe('dev.animaos.anima');
      expect(config.binaries).toEqual([{ path: 'anima', main: true }]);
      expect(config.nsis?.appdataPaths).toBeUndefined();
    }
    const windows = configuration(
      'win32',
      'x64',
      '/build/anima.exe',
      '/packages',
      '/icons',
    );
    expect(windows.nsis.installMode).toBe('currentUser');
    expect(windows.windows.allowDowngrades).toBe(false);
    expect(() =>
      configuration('linux', 'arm64', '/build/anima', '/packages', '/icons'),
    ).toThrow('not configured');
  });

  test('declares the libraries of the packaged executable, including its C++ runtime', () => {
    const binary = resolve('build with spaces', 'anima');
    let root;
    const libraries = packaging.debianDependencies(
      binary,
      (program, args, options) => {
        expect(program).toBe('dpkg-shlibdeps');
        expect(args).toEqual(['-O', '-e' + binary]);
        root = options.cwd;
        expect(readFileSync(join(root, 'debian/control'), 'utf8')).toContain(
          'Package: anima\nArchitecture: amd64',
        );
        return {
          status: 0,
          stderr: 'warning about a diverted library',
          stdout:
            'shlibs:Depends=libc6 (>= 2.39), libgcc-s1 (>= 4.2), libstdc++6 (>= 13)\n',
        };
      },
    );
    expect(existsSync(root)).toBe(false);
    const linux = configuration(
      'linux',
      'x64',
      binary,
      '/packages',
      '/icons',
      libraries,
    );
    expect(linux.deb.depends).toEqual([
      'libc6 (>= 2.39)',
      'libgcc-s1 (>= 4.2)',
      'libstdc++6 (>= 13)',
      'xdg-utils',
    ]);
  });

  test('refuses to guess a Debian dependency floor after an unavailable or incomplete scan', () => {
    for (const result of [
      { error: new Error('missing executable') },
      { status: 2, stderr: 'library not found' },
      { status: 0, stdout: 'shlibs:Depends=libgcc-s1' },
      { status: 0, stdout: 'shlibs:Depends=libc6 (>= 2.35)\nOther: value' },
    ]) {
      let root;
      expect(() =>
        packaging.debianDependencies('anima', (_, __, options) => {
          root = options.cwd;
          return result;
        }),
      ).toThrow('dpkg-shlibdeps');
      expect(existsSync(root)).toBe(false);
    }
  });

  test('provides a real square PNG and six-size ICO without external image tooling', () => {
    const directory = mkdtempSync(join(tmpdir(), 'anima-package-icons-'));
    try {
      generateAssets(directory);
      const png = readFileSync(join(directory, 'anima-512.png'));
      expect(png.subarray(1, 4).toString()).toBe('PNG');
      expect(png.readUInt32BE(16)).toBe(512);
      expect(png.readUInt32BE(20)).toBe(512);
      const ico = readFileSync(join(directory, 'anima.ico'));
      expect(ico.readUInt16LE(2)).toBe(1);
      expect(ico.readUInt16LE(4)).toBe(6);
      expect(ico.readUInt32LE(18)).toBe(102);
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
});

test('native package defaults use the release output from the shared Cargo configuration', () => {
  const target = cargoConfig.build['target-dir'];
  expect(target).toBeDefined();
  for (const platform of ['win32', 'linux', 'darwin']) {
    expect(packaging.defaultBinaryPath(platform)).toBe(
      resolve(
        packaging.ROOT,
        target,
        'release',
        platform === 'win32' ? 'anima.exe' : 'anima',
      ),
    );
  }
});

const cmake =
  process.env.CMAKE ??
  rustNativeTools(packaging.ROOT).CMAKE ??
  Bun.which('cmake');

test.skipIf(!cmake)(
  'Whisper optimizes MSVC releases without overriding custom flags',
  () => {
    const hook = cargoConfig.env['CMAKE_PROJECT_whisper.cpp_INCLUDE'];
    expect(hook.relative).toBe(true);
    execFileSync(cmake, [
      `-DWHISPER_INCLUDE=${resolve(packaging.ROOT, hook.value)}`,
      '-P',
      join(packaging.ROOT, 'tools/release/whisper-flags.test.cmake'),
    ]);
  },
);
