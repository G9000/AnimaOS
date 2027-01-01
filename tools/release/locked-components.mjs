import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '../..');
const read = (file) => readFileSync(join(root, file));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const property = (key, value) => ({ name: `animaos:${key}`, value });

function custodySource() {
  const dir = 'packages/vendor/win-custody';
  const files = [
    'Cargo.toml',
    ...new Bun.Glob('src/**/*.rs').scanSync(join(root, dir)),
  ];
  const entries = files
    .map((name) => name.replaceAll('\\', '/'))
    .sort()
    .map((name) => [name, digest(read(join(dir, name)))]);
  return property('local-source-sha256', digest(JSON.stringify(entries)));
}

export function lockedComponents() {
  const cargo = read('Cargo.lock');
  const bun = read('bun.lock');
  const rust = Bun.TOML.parse(cargo.toString());
  const js = Bun.JSONC.parse(bun.toString());
  const components = new Map();
  for (const { name, version, source, checksum } of rust.package) {
    if (!source) {
      if (name === 'win-custody') {
        components.set(name, {
          type: 'library',
          name,
          version,
          'bom-ref': 'local:win-custody',
          properties: [
            property('source', 'packages/vendor/win-custody'),
            custodySource(),
          ],
        });
      }
      continue;
    }
    if (
      source !== 'registry+https://github.com/rust-lang/crates.io-index' ||
      !/^[a-f0-9]{64}$/.test(checksum)
    )
      throw new Error(`Review non-registry or unhashed Cargo input: ${name}`);
    const purl = `pkg:cargo/${name}@${encodeURIComponent(version)}`;
    components.set(purl, {
      type: 'library',
      name,
      version,
      purl,
      'bom-ref': purl,
      hashes: [{ alg: 'SHA-256', content: checksum }],
    });
  }
  const patches = new Map(Object.entries(js.patchedDependencies ?? {}));
  for (const entry of Object.values(js.packages)) {
    const id = entry[0];
    const split = id.lastIndexOf('@');
    const fullName = id.slice(0, split);
    const version = id.slice(split + 1);
    if (version.startsWith('workspace:')) continue;
    const integrity = entry.at(-1);
    if (
      split < 1 ||
      !/^\d+\.\d+\.\d+/.test(version) ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity)
    )
      throw new Error(`Review unsupported Bun input: ${fullName}`);
    const [name, group] = fullName.split('/').reverse();
    const path = fullName.split('/').map(encodeURIComponent).join('/');
    const purl = `pkg:npm/${path}@${encodeURIComponent(version)}`;
    const content = Buffer.from(integrity.slice(7), 'base64').toString('hex');
    const previous = components.get(purl);
    if (previous) {
      if (previous.hashes[0].content !== content)
        throw new Error(`Conflicting archive digests for ${id}`);
      continue;
    }
    const component = {
      type: 'library',
      name,
      group,
      version,
      purl,
      'bom-ref': purl,
      hashes: [{ alg: 'SHA-512', content }],
    };
    if (patches.has(id)) {
      const file = patches.get(id);
      if (!/^patches\/[^/\\:]+\.patch$/.test(file))
        throw new Error(`Review patch location for ${id}`);
      component.properties = [
        property('patch', file),
        property('patch-sha256', digest(read(file))),
      ];
      patches.delete(id);
    }
    components.set(purl, component);
  }
  if (patches.size) throw new Error('Unmatched patched dependency in bun.lock');
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    version: 1,
    metadata: {
      component: { type: 'application', name: 'AnimaOS' },
      properties: [
        property(
          'scope',
          'Registry archives in the root locks and local win-custody source, including build, test and optional inputs',
        ),
        property('Cargo.lock-sha256', digest(cargo)),
        property('bun.lock-sha256', digest(bun)),
      ],
    },
    components: Array.from(components.values()),
  };
}

if (import.meta.main) console.log(JSON.stringify(lockedComponents(), null, 2));
