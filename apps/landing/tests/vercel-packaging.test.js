import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';

it('installs a valid local archive and rejects a damaged one through the Vercel tracer', async () => {
  const adapter = createRequire(import.meta.resolve('@astrojs/vercel'));
  const tracer = createRequire(adapter.resolve('@vercel/nft'));
  const preGyp = createRequire(tracer.resolve('@mapbox/node-pre-gyp'));
  const pack = promisify(preGyp('./package.js'));
  const install = promisify(preGyp('./install.js'));
  const root = await mkdtemp(join(tmpdir(), 'anima-pre-gyp-'));
  const archive = join(root, 'fixture.tar.gz');
  const binary = join(root, 'module', 'fixture.node');
  const gyp = { package_json: { name: 'fixture' }, opts: {} };
  const evaluate = vi
    .spyOn(preGyp('./util/versioning.js'), 'evaluate')
    .mockReturnValue({
      module_name: 'fixture',
      module_path: join(root, 'module'),
      staged_tarball: archive,
      hosted_tarball: 'file://' + archive,
    });
  try {
    await mkdir(join(root, 'module'));
    await writeFile(binary, 'fixture contents');
    await pack(gyp, []);
    await rm(binary);
    await install(gyp, []);
    expect(await readFile(binary, 'utf8')).toBe('fixture contents');
    await rm(binary);
    await writeFile(archive, 'incomplete archive');
    await expect(install(gyp, [])).rejects.toThrow();
    await expect(readFile(binary)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    evaluate.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
