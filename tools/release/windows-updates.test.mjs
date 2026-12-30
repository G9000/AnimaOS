import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { certify } from './sign-windows.mjs';
import {
  candidateVersion,
  checksumFor,
  installerName,
  publish,
  requireSuccessfulMain,
} from './windows-updates.mjs';

const sha = 'a'.repeat(40);
const version = '0.1.1-preview.42';
const setup = 'anima_0.1.1-preview.42_x64-setup.exe';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const installer = Buffer.from('signed package');
const checksum = Buffer.from(`${digest(installer)}  ${setup}\n`);
const file = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

test('versions advance from the workspace release and use the source CI run number', () => {
  expect(candidateVersion('0.1.0', 'preview', 42)).toBe(version);
  expect(candidateVersion('0.1.0', 'stable', 42)).toBe('0.1.0');
  expect(installerName(version)).toBe(setup);
  expect(installerName('0.1.1-preview.0')).toBe(
    'anima_0.1.1-preview.0_x64-setup.exe',
  );
  expect(() => checksumFor(version, { length: 256 * 1024 * 1024 + 1 })).toThrow(
    'download limit',
  );
  expect(() => checksumFor(version, Buffer.alloc(0))).toThrow('download limit');
  for (const invalid of [
    '0.1',
    '0.1.02',
    '0.1.2+z',
    '0.1.2-rc.1',
    '../x',
    '0.1.65535',
  ]) {
    expect(() => candidateVersion(invalid, 'preview', 5)).toThrow();
  }
  for (const invalid of [0, -1, 0.5, 'new', Infinity]) {
    expect(() => candidateVersion('0.1.0', 'preview', invalid)).toThrow();
  }
  expect(() => candidateVersion('0.1.0', 'nightly', 42)).toThrow();
});

test('both channels require current main and a successful trusted push to CI', async () => {
  const ci = {
    head_sha: sha,
    head_branch: 'main',
    event: 'push',
    conclusion: 'success',
    head_repository: { full_name: 'G9000/AnimaOS' },
    run_number: 42,
  };
  const check = (commit, run) =>
    requireSuccessfulMain(
      async (path) =>
        path === '/commits/main' ? { sha: commit } : { workflow_runs: [run] },
      sha,
    );
  expect(await check(sha, ci)).toBe(42);
  await expect(check('b'.repeat(40), ci)).rejects.toThrow();
  for (const changes of [
    { head_sha: 'b'.repeat(40) },
    { head_branch: 'feature' },
    { event: 'pull_request' },
    { conclusion: 'failure' },
    { conclusion: null },
    { head_repository: { full_name: 'fork/AnimaOS' } },
  ]) {
    await expect(check(sha, { ...ci, ...changes })).rejects.toThrow();
  }
});

function feed(previous = '0.1.1-preview.9', candidate = version) {
  let sequence = 0;
  const tag = candidate.includes('-preview.')
    ? 'windows-preview'
    : 'windows-stable';
  const assetName = installerName(candidate);
  const asset = (name, bytes) => ({
    name,
    id: ++sequence,
    size: bytes.length,
    digest: 'sha256:' + digest(bytes),
    state: 'uploaded',
  });
  const old = previous && installerName(previous);
  const release = {
    tag_name: tag,
    name: `Anima ${previous} for Windows`,
    id: 10,
    draft: false,
    prerelease: true,
    assets: previous
      ? [asset(old, installer), asset(old + '.sha256', checksum)]
      : [],
  };
  const operations = [];
  const api = async (path, method = 'GET', body) => {
    operations.push([method, path]);
    if (path === '/releases/tags/' + tag)
      return previous ? structuredClone(release) : null;
    if (path === '/git/ref/tags/' + tag) return null;
    if (path === '/releases?per_page=100') return [];
    if (path === '/releases' && method === 'POST') {
      expect(body).toMatchObject({
        draft: true,
        prerelease: true,
        tag_name: tag,
        target_commitish: sha,
      });
      return Object.assign(release, body);
    }
    if (path.startsWith('/releases/10/assets?name=')) {
      const uploaded = asset(path.split('=')[1], body);
      release.assets.push(uploaded);
      return uploaded;
    }
    if (path === '/releases/10' && method === 'GET')
      return structuredClone(release);
    if (path === '/git/refs/tags/' + tag && method === 'PATCH') {
      expect(body).toEqual({ sha, force: false });
      return;
    }
    if (path === '/releases/10' && method === 'PATCH') {
      expect(release.assets.map((a) => a.name)).toContain(assetName);
      expect(release.assets.map((a) => a.name)).toContain(
        assetName + '.sha256',
      );
      expect(body).toMatchObject({
        name: `Anima ${candidate} for Windows`,
        draft: false,
        prerelease: true,
        make_latest: 'false',
      });
      return Object.assign(release, body);
    }
    if (path.startsWith('/releases/assets/') && method === 'DELETE') {
      expect(release.name).toBe(`Anima ${candidate} for Windows`);
      release.assets = release.assets.filter(
        (a) => a.id !== Number(path.split('/').pop()),
      );
      return;
    }
    throw new Error('unexpected request ' + method + ' ' + path);
  };
  const run = (options = {}) =>
    publish({
      api,
      current: async () => {},
      sha,
      version: candidate,
      installer,
      checksum: Buffer.from(`${digest(installer)}  ${assetName}\n`),
      ...options,
    });
  return { api, operations, release, run };
}

test('initial draft and rolling feeds expose only complete Windows releases', async () => {
  for (const previous of [null, '0.1.1-preview.9']) {
    const { operations, release, run } = feed(previous);
    await run();
    expect(release.assets.map((a) => a.name)).toEqual([
      setup + '.sha256',
      setup,
    ]);
    expect(release.draft).toBe(false);
    expect(release.name).toBe(`Anima ${version} for Windows`);
    expect(
      operations.filter(
        ([method, path]) => method === 'PATCH' && path === '/releases/10',
      ),
    ).toHaveLength(1);
  }
});

test('an interrupted first release can resume on the next push without leaving stale assets', async () => {
  const { api, release, run, operations } = feed(null);
  const from = 'b'.repeat(40);
  Object.assign(release, {
    draft: true,
    name: 'Anima 0.1.1-preview.41 for Windows',
    target_commitish: from,
    body: `Signed Windows x64 installer built from [bbbbbbbb](https://github.com/G9000/AnimaOS/commit/${from}).`,
    assets: [
      { id: 51, name: 'anima_0.1.1-preview.41_x64-setup.exe.sha256' },
      { id: 52, name: 'anima_0.1.1-preview.40_x64-setup.exe' },
    ],
  });
  await run({
    api: async (...args) =>
      args[0] === '/releases?per_page=100'
        ? [structuredClone(release)]
        : api(...args),
  });
  expect(release.target_commitish).toBe(sha);
  expect(release.draft).toBe(false);
  expect(release.assets.map((a) => a.name)).toEqual([setup + '.sha256', setup]);
  expect(operations).not.toContainEqual(['POST', '/releases']);
});

test('an unrecognized draft cannot be repurposed as a Windows feed', async () => {
  const { api, release, run, operations } = feed(null);
  await expect(
    run({
      api: async (...args) =>
        args[0] === '/releases?per_page=100'
          ? [
              {
                ...release,
                draft: true,
                target_commitish: sha,
                body: 'private draft',
              },
            ]
          : api(...args),
    }),
  ).rejects.toThrow('already owns');
  expect(operations.every(([method]) => method === 'GET')).toBe(true);
});

test('explicit stable release only updates windows-stable and keeps the general latest feed untouched', async () => {
  const { run, release, operations } = feed('0.1.0', '0.2.0');
  await run();
  expect(release.name).toBe('Anima 0.2.0 for Windows');
  expect(release.prerelease).toBe(true);
  expect(operations).toContainEqual(['PATCH', '/git/refs/tags/windows-stable']);
  expect(JSON.stringify(operations)).not.toContain('windows-preview');
});

test('production signing and publishing stay behind the successful trusted push or explicit stable gates', () => {
  const workflow = Bun.YAML.parse(
    file('../../.github/workflows/windows-updates.yml'),
  );
  expect(workflow.on.workflow_run).toEqual({
    workflows: ['CI'],
    types: ['completed'],
    branches: ['main'],
  });
  expect(Object.keys(workflow.on).sort()).toEqual([
    'workflow_dispatch',
    'workflow_run',
  ]);
  const { build, sign, publish } = workflow.jobs;
  for (const gate of [
    "github.repository == 'G9000/AnimaOS'",
    "github.ref == 'refs/heads/main'",
    "vars.ANIMA_WINDOWS_PREVIEW_ENABLED == 'true'",
    "vars.ANIMA_WINDOWS_STABLE_ENABLED == 'true'",
    "github.event.workflow_run.event == 'push'",
    "github.event.workflow_run.path == '.github/workflows/ci.yml'",
    'github.event.workflow_run.head_repository.full_name == github.repository',
    'github.event.workflow_run.head_sha == github.sha',
    "github.event.workflow_run.conclusion == 'success'",
  ])
    expect(build.if).toContain(gate);
  expect(sign.needs).toBe('build');
  expect(sign.environment).toContain("'windows-preview' || 'windows-stable'");
  expect(publish.needs).toEqual(['build', 'sign']);
  expect(workflow.permissions.contents).toBe('read');
  expect(publish.permissions.contents).toBe('write');
  expect(publish.concurrency['cancel-in-progress']).toBe(false);
  expect(JSON.stringify([build, publish])).not.toContain('secrets.');
  expect(
    sign.steps
      .filter((s) => JSON.stringify(s).includes('secrets.'))
      .map((s) => s.run),
  ).toEqual([
    './tools/release/sign-windows-ci.ps1 sign-app',
    './tools/release/sign-windows-ci.ps1 sign-setup',
  ]);
  for (const job of Object.values(workflow.jobs)) {
    expect(
      job.steps
        .filter((s) => s.uses)
        .every((s) => /@[0-9a-f]{40}$/.test(s.uses)),
    ).toBe(true);
    const checkout = job.steps.find((s) =>
      s.uses?.startsWith('actions/checkout@'),
    );
    expect(checkout.with).toMatchObject({
      ref: '${{ env.SOURCE_SHA }}',
      'persist-credentials': false,
    });
    expect(job.steps.some((s) => s['continue-on-error'] || s.if)).toBe(false);
  }
  const steps = sign.steps.map((s) => s.run || s.uses).join('\n');
  expect(steps).toMatch(
    /sign-app[\s\S]*package[\s\S]*sign-setup[\s\S]*verify[\s\S]*-BuildPreviousFixture -VerifySignedBuild[\s\S]*upload-artifact/,
  );
  const upload = (job) =>
    job.steps.find((s) => s.uses?.startsWith('actions/upload-artifact@')).with;
  const download = (job) =>
    job.steps.find((s) => s.uses?.startsWith('actions/download-artifact@'))
      .with;
  expect(upload(build).path.trim().split('\n')).toEqual([
    'target/cargo/release/anima.exe',
    'target/tools/bin/cargo-packager.exe',
  ]);
  expect(download(sign)).toEqual({ name: upload(build).name, path: 'target' });
  const output = `target/windows-updates/${version}/assets/${setup}`;
  expect(
    upload(sign)
      .path.trim()
      .replaceAll('${{ env.ANIMA_WINDOWS_VERSION }}', version)
      .split('\n'),
  ).toEqual([output, output + '.sha256']);
  expect(download(publish)).toEqual({
    name: upload(sign).name,
    path: 'windows-assets',
  });
  expect(
    build.steps.find((s) => s.run?.includes('build-native')).run,
  ).toContain('sign-windows.mjs check-build');
  expect(
    build.steps.find((s) => s.run?.includes('--features native-install')).run,
  ).toContain('--test first_launch --test cli_client');
  const upgrade = file('./test-windows-upgrade.ps1');
  expect(upgrade).toContain('Get-PreviousFixtureVersion $config.version');
  expect(upgrade).toContain('[semver]$oldVersion -ge [semver]$newVersion');
  expect(upgrade).toContain('& $exe verify-installer $new.FullName');
  expect(upgrade).toContain('$hash -ne $expectedHash');
});

test('same version, downgrade, wrong channel and corrupt checksum never overwrite a published update', async () => {
  for (const prior of [
    version,
    '0.1.1-preview.101',
    '0.1.2-preview.1',
    '0.1.1',
  ]) {
    const { run, operations } = feed(prior);
    await expect(run()).rejects.toThrow();
    expect(operations.every(([method]) => method === 'GET')).toBe(true);
  }
  const { run, operations } = feed();
  await expect(run({ checksum: Buffer.from('broken') })).rejects.toThrow();
  expect(operations).toEqual([]);
});

test('stale builds, interrupted uploads and wrong server digests cannot activate an update', async () => {
  for (const fault of ['stale', 'interrupted', 'digest', 'missing']) {
    const { run, release, operations, api } = feed();
    await expect(
      run({
        current: async () => {
          if (fault === 'stale' && release.assets.length > 2)
            throw new Error('stale');
        },
        api: async (...args) => {
          if (args[0].endsWith('=' + setup) && fault === 'interrupted')
            throw new Error('disconnected');
          const result = await api(...args);
          if (args[0].endsWith('=' + setup) && fault === 'digest')
            result.digest = 'sha256:bad';
          if (args[0] === '/releases/10' && !args[1] && fault === 'missing')
            result.assets.pop();
          return result;
        },
      }),
    ).rejects.toThrow();
    expect(
      operations.some(([method]) => method === 'PATCH' || method === 'DELETE'),
    ).toBe(false);
    expect(release.name).toBe('Anima 0.1.1-preview.9 for Windows');
  }
});

test('the release job refuses wrong-version, wrong-channel and unbundled builds before signing', () => {
  for (const changes of [
    { version: '0.1.0' },
    { updateChannel: 'stable' },
    { nativeInstall: false },
    { bundledUi: false },
  ]) {
    const run = (_program, args) => {
      expect(args).toEqual(['build-info']);
      return JSON.stringify({
        version,
        updateChannel: 'preview',
        bundledUi: true,
        nativeInstall: true,
        ...changes,
      });
    };
    expect(() =>
      certify({
        phase: 'check-build',
        directory: tmpdir(),
        binary: 'anima.exe',
        version,
        run,
      }),
    ).toThrow();
  }
});

test.each(['local', 'CI'])(
  '%s signing verifies both signatures and the embedded updater before generating the checksum',
  (mode) => {
    const directory = mkdtempSync(join(tmpdir(), 'anima-sign-test-'));
    try {
      const binary = join(directory, 'anima.exe');
      writeFileSync(binary, 'unsigned');
      const signer = 'a'.repeat(40);
      const called = [];
      const run = (program, args) => {
        if (program === 'signtool.exe') {
          const path = args.at(-1);
          called.push(
            args[0] + (path.endsWith('setup.exe') ? ' setup' : ' app'),
          );
          if (args[0] === 'sign') {
            expect(args).toEqual([
              'sign',
              '/sha1',
              signer,
              '/fd',
              'SHA256',
              '/tr',
              'http://timestamp.digicert.com',
              '/td',
              'SHA256',
              path,
            ]);
            writeFileSync(path, 'signed');
          } else {
            expect(args).toEqual(['verify', '/pa', '/all', '/tw', path]);
            expect(readFileSync(path, 'utf8')).toBe('signed');
          }
        } else if (args[0] === 'verify-installer') {
          called.push('verify-installer');
          expect(existsSync(args[1] + '.sha256')).toBe(false);
        } else if (args[0] === 'build-info') {
          return JSON.stringify({
            version,
            nativeInstall: true,
            bundledUi: true,
            updateChannel: 'preview',
          });
        } else {
          called.push('package');
          expect(readFileSync(args[args.indexOf('--binary') + 1], 'utf8')).toBe(
            'signed',
          );
          const output = args[args.indexOf('--output') + 1];
          mkdirSync(output, { recursive: true });
          writeFileSync(join(output, setup), 'unsigned');
        }
      };
      const options = {
        directory,
        version,
        binary,
        signer,
        signTool: 'signtool.exe',
        run,
      };
      let signed;
      const phases =
        mode === 'local'
          ? ['all']
          : ['check-build', 'sign-app', 'package', 'sign-setup', 'verify'];
      for (const phase of phases) signed = certify({ ...options, phase });
      expect(called).toEqual([
        'sign app',
        'verify app',
        'package',
        'sign setup',
        'verify setup',
        'verify-installer',
      ]);
      expect(readFileSync(binary, 'utf8')).toBe('unsigned');
      expect(readFileSync(signed + '.sha256', 'utf8')).toBe(
        `${digest('signed')}  ${setup}\n`,
      );
      expect(() => certify({ ...options, signer: '' })).toThrow();
      expect(() => certify({ ...options, phase: 'sign-app' })).toThrow();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test('a rejected setup does not receive a distributable checksum', () => {
  const directory = mkdtempSync(join(tmpdir(), 'anima-reject-sign-'));
  try {
    const files = join(directory, 'assets');
    mkdirSync(files);
    const candidate = join(files, setup);
    writeFileSync(candidate, 'wrong signer');
    expect(() =>
      certify({
        directory,
        version,
        phase: 'verify',
        signer: 'b'.repeat(40),
        run: () => {
          throw new Error('publisher mismatch');
        },
      }),
    ).toThrow('publisher mismatch');
    expect(existsSync(candidate + '.sha256')).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
