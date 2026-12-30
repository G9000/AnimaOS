import {
  copyFileSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, defaultBinaryPath, validateBuildInfo } from './package.mjs';
import { checksumFor, installerName } from './windows-updates.mjs';

function windowsSignTool() {
  const supplied = process.env.ANIMA_WINDOWS_SIGNTOOL_PATH;
  if (supplied) {
    if (!isAbsolute(supplied))
      throw new Error('Use an absolute path for SignTool');
    return supplied;
  }
  const root = join(
    process.env['ProgramFiles(x86)'],
    'Windows Kits',
    '10',
    'bin',
  );
  const tool = readdirSync(root)
    .filter((s) => /^\d+(\.\d+){3}$/.test(s))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .map((v) => join(root, v, 'x64', 'signtool.exe'))
    .find((p) => existsSync(p));
  if (!tool)
    throw new Error(
      'Install the Windows SDK or set ANIMA_WINDOWS_SIGNTOOL_PATH',
    );
  return tool;
}

function execute(program, args) {
  const info = args[0] === 'build-info';
  const result = spawnSync(program, args, {
    cwd: ROOT,
    windowsHide: true,
    encoding: 'utf8',
    stdio: info ? 'pipe' : 'inherit',
    timeout: info ? 10_000 : 600_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`${args[0]} failed with exit code ${result.status}`);
  return result.stdout;
}

export function certify({
  directory,
  version,
  binary,
  signer,
  signTool,
  run = execute,
  phase = 'all',
  timestamp = 'http://timestamp.digicert.com',
}) {
  const name = installerName(version);
  if (phase !== 'check-build' && !/^[0-9a-fA-F]{40}$/.test(signer ?? ''))
    throw new Error(
      'Set ANIMA_WINDOWS_CERT_SHA1 to the code signing certificate thumbprint',
    );
  if (!/^https?:\/\//.test(timestamp))
    throw new Error('Expected an RFC 3161 timestamp URL');
  if (
    ![
      'all',
      'check-build',
      'sign-app',
      'package',
      'sign-setup',
      'verify',
    ].includes(phase)
  )
    throw new Error('Invalid Windows signing phase');
  const app = join(directory, 'app', 'anima.exe');
  const assets = join(directory, 'assets');
  const setup = join(assets, name);
  const validateApp = (path) => {
    const info = JSON.parse(run(path, ['build-info']));
    validateBuildInfo(info, version);
    if (
      info.updateChannel !==
      (version.includes('-preview.') ? 'preview' : 'stable')
    )
      throw new Error('The app does not use the requested update channel');
  };
  const sign = (path) => {
    run(signTool, [
      'sign',
      '/sha1',
      signer,
      '/fd',
      'SHA256',
      '/tr',
      timestamp,
      '/td',
      'SHA256',
      path,
    ]);
    run(signTool, ['verify', '/pa', '/all', '/tw', path]);
  };
  if (phase === 'all' || phase === 'check-build') validateApp(binary);
  if (phase === 'all' || phase === 'sign-app') {
    mkdirSync(join(directory, 'app'), { recursive: true });
    copyFileSync(binary, app, constants.COPYFILE_EXCL);
    sign(app);
  }
  if (phase === 'all' || phase === 'package') {
    validateApp(app);
    mkdirSync(assets);
    run(process.execPath, [
      'tools/release/package.mjs',
      '--binary',
      app,
      '--output',
      assets,
    ]);
  }
  if (phase === 'all' || phase === 'sign-setup') sign(setup);
  if (phase === 'all' || phase === 'verify') {
    run(app, ['verify-installer', setup]);
    writeFileSync(
      setup + '.sha256',
      checksumFor(version, readFileSync(setup)),
      { flag: 'wx' },
    );
  }
  return setup;
}

if (import.meta.main) {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('Use Windows x64 to sign Anima');
  const version = process.env.ANIMA_WINDOWS_VERSION;
  installerName(version);
  const phase = process.argv[2] ?? 'all';
  const setup = certify({
    version,
    phase,
    binary: defaultBinaryPath(),
    directory: join(ROOT, 'target', 'windows-updates', version),
    signer: process.env.ANIMA_WINDOWS_CERT_SHA1,
    signTool: windowsSignTool(),
    timestamp: process.env.ANIMA_WINDOWS_TIMESTAMP_URL || undefined,
  });
  if (phase === 'all' || phase === 'verify') console.log('Verified ' + setup);
}
