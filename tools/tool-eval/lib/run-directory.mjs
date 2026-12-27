import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

function systemTool(name, args) {
  return execFileSync(join(process.env.SystemRoot, 'System32', name), args, {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 30_000,
  });
}

export async function createRunDirectory(path) {
  await mkdir(dirname(path), { recursive: true });
  // Checkpoints require a private parent. Never reset an existing folder's ACL.
  await mkdir(path, { mode: 0o700 });
  if (process.platform !== 'win32') return;
  const owner = systemTool('whoami.exe', ['/user', '/fo', 'csv', '/nh']);
  const sid = owner.match(/,"(S-1-(?:\d+-)+\d+)"\s*$/i)?.[1];
  if (!sid) throw new Error('Could not identify the evaluation owner.');
  systemTool('icacls.exe', [
    path,
    '/L',
    '/inheritance:r',
    '/grant:r',
    '*' + sid + ':(OI)(CI)F',
    '*S-1-5-18:(OI)(CI)F',
  ]);
}
