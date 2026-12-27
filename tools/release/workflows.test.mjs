import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const read = (path) =>
  readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const dist = Bun.TOML.parse(read('dist-workspace.toml')).dist;
const workflow = (name) =>
  Bun.YAML.parse(read('.github/workflows/' + name + '.yml')).jobs;
const release = workflow('release');
const { sign } = workflow('sign-release');
const native = workflow('native-installers');

test('release jobs build only after the source preflight and keep credentials out of setup', () => {
  const setup = Bun.YAML.parse(read('.github/build-setup.yml'));
  const steps = release['build-local-artifacts'].steps;
  const index = steps.findIndex((step) =>
    step.run?.includes('preflight.py --ci'),
  );
  expect(index).toBeGreaterThanOrEqual(0);
  expect(index).toBeLessThan(
    steps.findIndex((step) => step.run?.includes('bun install')),
  );
  expect(index).toBeLessThan(
    steps.findIndex((step) => step.run?.includes('dist build')),
  );
  for (const step of setup) {
    expect(steps).toContainEqual(step);
    expect(step.env).toMatchObject({
      CODESIGN_CERTIFICATE: '',
      CODESIGN_CERTIFICATE_PASSWORD: '',
      CODESIGN_IDENTITY: '',
      GH_TOKEN: '',
    });
  }
});

test('the release host requires successful builds and signing even if the matrix was skipped', () => {
  expect(dist['allow-dirty']).toEqual(['ci']);
  const check = release.plan.steps.findIndex((step) =>
    step.run?.includes('generate_workflow.py --check'),
  );
  expect(check).toBeGreaterThan(-1);
  expect(check).toBeLessThan(
    release.plan.steps.findIndex((step) => step.id === 'plan'),
  );
  expect(release.host.needs).toEqual([
    'plan',
    'build-local-artifacts',
    'build-global-artifacts',
    'custom-sign-release',
  ]);
  expect(release.host.if).toBe(
    "${{ success() && needs.plan.outputs.publishing == 'true' && needs.custom-sign-release.result == 'success' }}",
  );
});

test('the host checks the exact downloaded files before creating a release', () => {
  const { steps } = release.host;
  const fetch = steps.findIndex((step) => step.with?.path === 'artifacts');
  const verify = steps.findIndex((step) =>
    step.run?.includes('preflight.py --ci --assets artifacts --signed'),
  );
  expect(fetch).toBeGreaterThan(-1);
  expect(verify).toBeGreaterThan(fetch);
  expect(verify).toBeLessThan(
    steps.findIndex((step) => step.run?.includes('gh release create')),
  );
  expect(steps[verify].env).toEqual({
    DIST_PLAN: '${{ needs.plan.outputs.val }}',
    GH_TOKEN: '',
  });
  expect(steps[verify].if).toBeUndefined();
  expect(steps[verify]['continue-on-error']).toBeUndefined();
});

test('cargo-dist stages signatures from the local builds before publishing', () => {
  expect(dist['global-artifacts-jobs']).toContain('./sign-release');
  expect(dist['post-announce-jobs']).not.toContain('./sign-release');
  const signer = release['custom-sign-release'];
  expect(signer.needs).toContain('build-local-artifacts');
  expect(signer.uses).toBe('./.github/workflows/sign-release.yml');
  expect(signer.permissions).toEqual({ contents: 'read' });
  expect(release.host.needs).toContain('custom-sign-release');
  expect(release.host.if).toContain(
    "needs.custom-sign-release.result == 'success'",
  );
  const upload = sign.steps.find((step) =>
    step.uses?.startsWith('actions/upload-artifact@'),
  );
  expect(upload.with).toMatchObject({
    name: 'artifacts-release-signatures',
    path: 'assets/*.minisig',
    'if-no-files-found': 'error',
  });
  const download = release.host.steps.find(
    (step) => step.with?.path === 'artifacts',
  );
  expect(download.with.pattern).toBe('artifacts-*');
  expect(
    release.host.steps.some(
      (step) =>
        step.run?.includes('artifacts/*') &&
        step.run.includes('gh release create'),
    ),
  ).toBe(true);
});

test('signing is protected and verification is unconditional before signature upload', () => {
  expect(sign.environment).toBe('release');
  expect(sign.permissions).toEqual({ contents: 'read' });
  const { steps } = sign;
  const fetch = steps.findIndex(
    (step) => step.with?.pattern === 'artifacts-build-local-*',
  );
  const before = steps.findIndex((step) =>
    step.run?.endsWith('--ci --assets assets'),
  );
  const signing = steps.findIndex((step) =>
    step.run?.includes('sign-assets.sh'),
  );
  const verify = steps.findIndex((step) =>
    step.run?.endsWith('--ci --assets assets --signed'),
  );
  const stage = steps.findIndex((step) =>
    step.uses?.startsWith('actions/upload-artifact@'),
  );
  expect(fetch).toBeGreaterThanOrEqual(0);
  expect(fetch).toBeLessThan(before);
  expect(before).toBeLessThan(signing);
  expect(signing).toBeLessThan(verify);
  expect(verify).toBeLessThan(stage);
  expect(steps.filter((step) => step.env?.MINISIGN_SECRET_KEY)).toEqual([
    steps[signing],
  ]);
  for (const step of steps) {
    expect(step.if).toBeUndefined();
    expect(step['continue-on-error']).toBeUndefined();
    expect(step.run ?? '').not.toMatch(/gh release|PLACEHOLDER|exit 0/);
  }
});

test('native publication depends on the packaging matrix and disposable Windows smoke', () => {
  expect(native.publish.needs).toContain('package');
  expect(native.publish.needs).toContain('release-checks');
  const matrix = native.package.strategy.matrix.include;
  expect(matrix.find((row) => row.name === 'macos-arm64').runner).toBe(
    dist['github-custom-runners']['aarch64-apple-darwin'],
  );
  const steps = native.package.steps;
  const smoke = steps.findIndex((step) =>
    step.run?.includes(
      'test-windows-upgrade.ps1 -DisposableVm -BuildPreviousFixture',
    ),
  );
  expect(smoke).toBeGreaterThanOrEqual(0);
  expect(steps[smoke].if).toBe("runner.os == 'Windows'");
  expect(smoke).toBeLessThan(
    steps.findIndex((step) =>
      step.uses?.startsWith('actions/upload-artifact@'),
    ),
  );
});
