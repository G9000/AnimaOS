import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { packageVersion } from './package.mjs';

const repo = 'G9000/AnimaOS';

function parse(version) {
  if (typeof version !== 'string')
    throw new Error('Expected a Windows release or preview version');
  const [base, preview] = packageVersion('win32', version).split('-preview.');
  const numbers = [...base.split('.'), preview ?? '0'].map(Number);
  if (!numbers.every(Number.isSafeInteger))
    throw new Error('Invalid preview number');
  return { channel: preview ? 'preview' : 'stable', numbers };
}

export function candidateVersion(base, channel, number) {
  const current = parse(base);
  if (current.channel !== 'stable')
    throw new Error('Workspace version must be stable');
  if (channel === 'stable') return base;
  if (channel !== 'preview' || !Number.isSafeInteger(number) || number < 1)
    throw new Error('Expected a positive preview build number');
  const [major, minor, patch] = current.numbers;
  const version = `${major}.${minor}.${patch + 1}-preview.${number}`;
  parse(version);
  return version;
}

export function installerName(version) {
  parse(version);
  return `anima_${version}_x64-setup.exe`;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function checksumFor(version, bytes) {
  if (!bytes.length || bytes.length > 256 * 1024 * 1024)
    throw new Error(
      'The installer does not fit the Windows updater download limit',
    );
  return `${sha256(bytes)}  ${installerName(version)}\n`;
}

async function github(path, method = 'GET', body) {
  const binary = Buffer.isBuffer(body);
  const host = binary ? 'uploads.github.com' : 'api.github.com';
  const response = await fetch(`https://${host}/repos/${repo}${path}`, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(300_000),
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      'Content-Type': binary ? 'application/octet-stream' : 'application/json',
    },
    body: binary ? body : JSON.stringify(body),
  });
  if (
    method === 'GET' &&
    (path.startsWith('/releases/tags/') || path.startsWith('/git/ref/tags/')) &&
    response.status === 404
  )
    return null;
  if (!response.ok)
    throw new Error(`GitHub ${method} ${path} returned ${response.status}`);
  return response.status === 204 ? null : response.json();
}

export async function requireSuccessfulMain(api, sha) {
  if (!/^[a-f\d]{40}$/.test(sha) || (await api('/commits/main')).sha !== sha)
    throw new Error('This build is no longer the main branch head');
  const {
    workflow_runs: [ci],
  } = await api(
    `/actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=${sha}&per_page=1`,
  );
  if (
    ci?.head_sha !== sha ||
    ci.head_branch !== 'main' ||
    ci.head_repository?.full_name !== repo ||
    ci.event !== 'push' ||
    ci.conclusion !== 'success'
  )
    throw new Error('A successful CI push for this main commit is required');
  return ci.run_number;
}

function compare(left, right) {
  const before = parse(right).numbers;
  return (
    parse(left)
      .numbers.map((n, i) => n - before[i])
      .find(Boolean) ?? 0
  );
}

function previousVersion(release, version, draft = false) {
  if (!release) return null;
  const next = parse(version);
  const previous = /^Anima (\S+) for Windows$/.exec(release.name)?.[1];
  if (
    !release.prerelease ||
    release.immutable ||
    release.draft !== draft ||
    release.tag_name !== `windows-${next.channel}` ||
    !previous ||
    parse(previous).channel !== next.channel
  )
    throw new Error('Refusing to replace an unrelated or immutable release');
  const difference = compare(version, previous);
  if (difference < 0 || (!draft && !difference))
    throw new Error('A matching or newer Windows update is already published');
  return previous;
}

function description(sha) {
  return `Signed Windows x64 installer built from [${sha.slice(0, 8)}](https://github.com/${repo}/commit/${sha}).`;
}

export async function publish({
  api,
  current,
  sha,
  version,
  installer,
  checksum,
}) {
  const name = installerName(version);
  if (checksum.toString() !== checksumFor(version, installer))
    throw new Error('Unexpected Windows installer checksum');
  const tag = `windows-${parse(version).channel}`;
  const title = `Anima ${version} for Windows`;
  await current();
  let release = await api('/releases/tags/' + tag);
  const previous = previousVersion(release, version);
  if (!release) {
    const drafts = (await api('/releases?per_page=100')).filter(
      (r) => r.tag_name === tag,
    );
    const [draft] = drafts;
    if (
      drafts.length > 1 ||
      (draft &&
        (!/^[a-f\d]{40}$/.test(draft.target_commitish) ||
          draft.body !== description(draft.target_commitish)))
    )
      throw new Error('Another release already owns this tag');
    if (draft) previousVersion(draft, version, true);
    if (await api('/git/ref/tags/' + tag))
      throw new Error('An existing tag has no matching Windows release');
    release =
      draft ??
      (await api('/releases', 'POST', {
        tag_name: tag,
        target_commitish: sha,
        name: title,
        body: description(sha),
        draft: true,
        prerelease: true,
        make_latest: 'false',
      }));
  }

  const endpoint = '/releases/' + release.id;
  // The title selects the active pair. Staging a new version never replaces the active assets.
  const files = [
    [name + '.sha256', checksum],
    [name, installer],
  ].map(([filename, bytes]) => {
    const expected = 'sha256:' + sha256(bytes);
    const matches = (asset) =>
      asset?.name === filename &&
      asset.size === bytes.length &&
      asset.digest === expected &&
      asset.state === 'uploaded';
    return { filename, bytes, matches };
  });
  for (const { filename, bytes, matches } of files) {
    const existing = release.assets.find((a) => a.name === filename);
    if (matches(existing)) continue;
    if (existing) await api('/releases/assets/' + existing.id, 'DELETE');
    const result = await api(
      endpoint + '/assets?name=' + filename,
      'POST',
      bytes,
    );
    if (!matches(result))
      throw new Error('GitHub did not receive the expected ' + filename);
  }
  const staged = await api(endpoint);
  if (
    staged.id !== release.id ||
    staged.name !== release.name ||
    !staged.prerelease ||
    staged.immutable ||
    staged.draft !== release.draft ||
    staged.target_commitish !== release.target_commitish ||
    staged.tag_name !== tag ||
    !files.every(({ matches }) => staged.assets.some(matches))
  )
    throw new Error('Release changed while staging the update');
  await current();
  if (previous)
    await api('/git/refs/tags/' + tag, 'PATCH', { sha, force: false });
  const active = await api(endpoint, 'PATCH', {
    name: title,
    ...(previous ? {} : { target_commitish: sha }),
    draft: false,
    prerelease: true,
    make_latest: 'false',
    body: description(sha),
  });
  if (
    active.id !== release.id ||
    active.tag_name !== tag ||
    (!previous && active.target_commitish !== sha) ||
    active.name !== title ||
    active.draft ||
    !active.prerelease ||
    !files.every(({ matches }) => active.assets.some(matches))
  )
    throw new Error('Could not confirm publication');
  // Interrupted runs can leave more than one obsolete pair on the same feed.
  for (const asset of staged.assets) {
    const old = /^anima_(.+)_x64-setup\.exe(?:\.sha256)?$/.exec(
      asset.name,
    )?.[1];
    if (!old || old === version) continue;
    let channel;
    try {
      channel = parse(old).channel;
    } catch {
      continue;
    }
    if (tag === 'windows-' + channel && compare(version, old) > 0)
      await api('/releases/assets/' + asset.id, 'DELETE');
  }
}

if (import.meta.main) {
  const {
    GITHUB_REPOSITORY,
    GITHUB_REF,
    GH_TOKEN,
    SOURCE_SHA: sha,
    GITHUB_OUTPUT,
    ANIMA_WINDOWS_VERSION: version,
    GITHUB_EVENT_NAME,
    STABLE_VERSION,
  } = process.env;
  if (
    GITHUB_REPOSITORY !== repo ||
    GITHUB_REF !== 'refs/heads/main' ||
    !GH_TOKEN ||
    !['workflow_run', 'workflow_dispatch'].includes(GITHUB_EVENT_NAME)
  )
    throw new Error(
      'This command requires the Windows update workflow on main',
    );
  const channel = GITHUB_EVENT_NAME === 'workflow_run' ? 'preview' : 'stable';
  const base = Bun.TOML.parse(readFileSync('Cargo.toml', 'utf8')).workspace
    .package.version;
  const current = async () => {
    const number = await requireSuccessfulMain(github, sha);
    const candidate = candidateVersion(base, channel, number);
    if (
      (channel === 'stable' && candidate !== STABLE_VERSION) ||
      (version && candidate !== version)
    )
      throw new Error('The requested version does not match this build');
    return candidate;
  };
  const mode = process.argv[2];
  if (mode === 'plan' || mode === 'check') {
    const candidate = await current();
    previousVersion(
      await github('/releases/tags/windows-' + channel),
      candidate,
    );
    if (mode === 'plan')
      appendFileSync(GITHUB_OUTPUT, 'version=' + candidate + '\n');
  } else if (mode === 'publish') {
    const path = join('windows-assets', installerName(version));
    await publish({
      api: github,
      current,
      sha,
      version,
      installer: readFileSync(path),
      checksum: readFileSync(path + '.sha256'),
    });
  } else throw new Error('Expected plan, check or publish');
}
