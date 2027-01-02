import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { lockedComponents } from './locked-components.mjs';

const read = (path) =>
  readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const dist = Bun.TOML.parse(read('dist-workspace.toml')).dist;
const loadWorkflow = (name) =>
  Bun.YAML.parse(read('.github/workflows/' + name + '.yml'));
const workflow = (name) => loadWorkflow(name).jobs;
const { build } = workflow('build-portable');
const release = workflow('release');
const { sign } = workflow('sign-release');
const native = workflow('native-installers');

test('external actions use full commit hashes in workflows and setup steps', () => {
  const steps = [
    ...Bun.YAML.parse(read('.github/actions/setup/action.yml')).runs.steps,
    ...Bun.YAML.parse(read('.github/build-setup.yml')),
  ];
  const directory = new URL('../../.github/workflows/', import.meta.url);
  for (const file of readdirSync(directory)) {
    if (!/\.ya?ml$/.test(file)) continue;
    const { jobs } = Bun.YAML.parse(read('.github/workflows/' + file));
    for (const job of Object.values(jobs))
      steps.push(job, ...(job.steps ?? []));
  }
  const external = steps
    .map((step) => step.uses)
    .filter((uses) => uses && !uses.startsWith('./'));
  expect(external.filter((uses) => !/@[a-f0-9]{40}$/.test(uses))).toEqual([]);
  for (const step of steps.filter((step) =>
    step.uses?.startsWith('actions/checkout@'),
  ))
    expect(step.with?.['persist-credentials']).toBe(false);
});

test('CI checks both lockfiles without installing repository dependencies', () => {
  const ci = loadWorkflow('ci');
  expect(ci.on).toHaveProperty('pull_request');
  expect(ci.on.push.branches).toContain('main');
  const job = ci.jobs.advisories;
  expect(job.permissions ?? ci.permissions).toEqual({ contents: 'read' });
  expect(job['continue-on-error']).toBeFalsy();
  const commands = job.steps.map((step) => step.run ?? '').join('\n');
  expect(commands).toContain('bun audit --audit-level=low');
  expect(commands).toContain('audit --deny unsound --deny yanked');
  expect(commands).toMatch(/[0-9a-f]{64}  cargo-audit\.tgz/);
  expect(commands.indexOf('sha256sum --check')).toBeGreaterThan(-1);
  expect(commands.indexOf('sha256sum --check')).toBeLessThan(
    commands.indexOf('tar -xzf'),
  );
  expect(commands).not.toMatch(/--ignore|\|\| true|bun install/);
});

test('CI runs independent checks after a failure and preserves errors', () => {
  const { steps } = workflow('ci').advisories;
  expect(steps.find((step) => step.id === 'source')?.uses).toMatch(
    /^actions\/checkout@/,
  );
  expect(steps.find((step) => step.id === 'bun')?.uses).toMatch(
    /^oven-sh\/setup-bun@/,
  );
  for (const [command, requirement] of [
    ['bun audit', 'bun'],
    ['cargo-audit" audit', 'source'],
    ['bun test tools/release', 'bun'],
  ]) {
    const step = steps.find((entry) => entry.run?.includes(command));
    expect(step?.if).toBe(
      `\${{ !cancelled() && steps.${requirement}.outcome == 'success' }}`,
    );
    expect(step['continue-on-error']).toBeFalsy();
  }
});

test('the locked inventory covers each registry version and distinguishes local changes', () => {
  const { components } = lockedComponents();
  const cargo = Bun.TOML.parse(read('Cargo.lock')).package;
  const lock = Bun.JSONC.parse(read('bun.lock'));
  const npm = new Set(
    Object.values(lock.packages)
      .map(([name]) => name)
      .filter((name) => !name.includes('@workspace:')),
  );
  const archives = components.filter((item) => item.purl);
  const ids = new Set(components.map((item) => item['bom-ref']));
  expect(ids.size).toBe(components.length);
  expect(
    archives.filter((item) => item.purl.startsWith('pkg:cargo/')),
  ).toHaveLength(cargo.filter((item) => item.source).length);
  expect(
    archives.filter((item) => item.purl.startsWith('pkg:npm/')),
  ).toHaveLength(npm.size);
  expect(
    archives.every(
      (item) =>
        item.hashes[0].content.length ===
        (item.hashes[0].alg === 'SHA-512' ? 128 : 64),
    ),
  ).toBe(true);
  expect(ids.has('local:win-custody')).toBe(true);
  expect(
    archives.filter((item) =>
      item.properties?.some(
        (prop) =>
          prop.name === 'animaos:patch-sha256' &&
          /^[a-f0-9]{64}$/.test(prop.value),
      ),
    ),
  ).toHaveLength(Object.keys(lock.patchedDependencies ?? {}).length);
  const { steps } = workflow('ci').advisories;
  const generation = steps.findIndex((step) =>
    step.run?.includes('locked-components.mjs'),
  );
  const upload = steps.findIndex((step) =>
    step.with?.path?.endsWith('/locked-components.cdx.json'),
  );
  expect(generation).toBeGreaterThan(-1);
  expect(upload).toBeGreaterThan(generation);
  expect(upload).toBeLessThan(
    steps.findIndex((step) => step.run?.includes('bun audit')),
  );
});

test('the opt-in database job keeps disposable migration tests scoped to PostgreSQL', () => {
  const job = workflow('harness-reliability')['isolated-postgres'];
  expect(job.if).toContain('inputs.postgres');
  expect(job.services.postgres.image).toMatch(
    /^postgres:16@sha256:[0-9a-f]{64}$/,
  );
  const testStep = job.steps.find((step) =>
    step.run?.includes('step_log_integration'),
  );
  expect(testStep.env.DATABASE_URL).toBe(
    '${{ env.ANIMA_TEST_PROFILE_OWNER_POSTGRES_URL }}',
  );
  expect(testStep.run).toContain('postgres_store_meets_the_conformance_suite');
  expect(testStep.run).toContain('--ignored --test-threads=1');
});

test('release jobs build only after the source preflight and keep credentials out of setup', () => {
  const setup = Bun.YAML.parse(read('.github/build-setup.yml'));
  const steps = build.steps;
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
  const smoke = steps.findIndex((step) =>
    step.run?.includes('test_macos_signing_smoke'),
  );
  expect(smoke).toBeGreaterThan(index);
  expect(smoke).toBeLessThan(
    steps.findIndex((step) => step.run?.includes('bun install')),
  );
  expect(steps[smoke].if).toBe("runner.os == 'macOS'");
  expect(steps[smoke]['continue-on-error']).toBeUndefined();
  for (const step of setup) {
    expect(steps).toContainEqual(step);
    expect(step.env).toEqual({ GH_TOKEN: '' });
  }
});

test('rehearsals are read-only tag creations with no path to publication', () => {
  const rehearsal = loadWorkflow('rehearse-release');
  expect(rehearsal.on).toEqual({ push: { tags: ['v*-rehearsal.*'] } });
  expect(rehearsal.permissions).toEqual({ contents: 'read' });
  expect(Object.keys(rehearsal.jobs)).toEqual([
    'plan',
    'build-local-artifacts',
    'custom-sign-release',
  ]);
  expect(rehearsal.jobs.plan.if).toContain('github.event.created');
  expect(rehearsal.jobs.plan.if).toContain('!github.event.deleted');
  expect(loadWorkflow('release').on.push.tags.at(-1)).toBe('!v*-rehearsal*');
  expect(release.plan.if).toContain('github.event.created');
  expect(JSON.stringify(rehearsal.jobs.plan)).toContain('dist plan --tag=');
  for (const name of ['rehearse-release', 'build-portable', 'sign-release']) {
    expect(read('.github/workflows/' + name + '.yml')).not.toMatch(
      /dist host|gh release|: write|secrets: inherit|native-installers/,
    );
  }
  for (const job of ['build-local-artifacts', 'custom-sign-release']) {
    expect(rehearsal.jobs[job].uses).toEqual(release[job].uses);
    expect(release[job].permissions).toEqual({ contents: 'read' });
  }
  expect(rehearsal.jobs['custom-sign-release'].needs).toContain(
    'build-local-artifacts',
  );
});

test('both callers pass only the named signing secrets and keep builds isolated', () => {
  const signer = loadWorkflow('sign-release');
  const expected = {
    'sign-macos': [
      'CODESIGN_CERTIFICATE',
      'CODESIGN_CERTIFICATE_PASSWORD',
      'CODESIGN_IDENTITY',
    ],
    sign: ['MINISIGN_SECRET_KEY', 'MINISIGN_PASSWORD'],
  };
  const names = Object.values(expected).flat();
  const bindings = (keys) =>
    Object.fromEntries(keys.map((key) => [key, '${{ secrets.' + key + ' }}']));
  expect(signer.on.workflow_call.secrets).toEqual(
    Object.fromEntries(names.map((name) => [name, { required: true }])),
  );
  for (const jobs of [release, workflow('rehearse-release')]) {
    expect(jobs['build-local-artifacts'].secrets).toBeUndefined();
    expect(jobs['custom-sign-release'].secrets).toEqual(bindings(names));
  }
  for (const [id, keys] of Object.entries(expected)) {
    const steps = signer.jobs[id].steps.filter((step) =>
      Object.keys(step.env ?? {}).some((name) => names.includes(name)),
    );
    expect(steps.map((step) => step.env)).toEqual([bindings(keys)]);
  }
});

test('only the isolated macOS signer gets the certificate before Minisign or installers', () => {
  expect(dist['macos-sign']).toBe(false);
  expect(loadWorkflow('build-portable').permissions).toEqual({
    contents: 'read',
  });
  expect(JSON.stringify(build)).not.toMatch(/CODESIGN_|MINISIGN_/);
  expect(build.steps.at(-1).with.name).toContain("'unsigned-macos'");
  const mac = workflow('sign-release')['sign-macos'];
  expect(mac.environment).toBe('macos-signing');
  expect(mac.permissions).toEqual({ contents: 'read' });
  expect(mac['runs-on']).toBe(
    dist['github-custom-runners']['aarch64-apple-darwin'],
  );
  const signing = mac.steps.find((step) => step.run?.includes('sign_macos.py'));
  for (const key of [
    'CODESIGN_CERTIFICATE',
    'CODESIGN_CERTIFICATE_PASSWORD',
    'CODESIGN_IDENTITY',
  ]) {
    expect(mac.steps.filter((step) => step.env?.[key])).toEqual([signing]);
  }
  const index = mac.steps.indexOf(signing);
  for (const step of [mac.steps[index - 1], mac.steps[index + 1]]) {
    expect(step.run).toContain('preflight.py --ci --assets assets');
  }
  expect(mac.steps.at(-1).with.name).toBe(
    'artifacts-build-local-aarch64-apple-darwin',
  );
  expect(mac.steps.at(-1).with.path).not.toContain('*');
  expect(sign.needs).toBe('sign-macos');
  expect(release['build-global-artifacts'].needs).toContain(
    'custom-sign-release',
  );
  for (const step of mac.steps) {
    expect(step.if).toBeUndefined();
    expect(step['continue-on-error']).toBeUndefined();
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
