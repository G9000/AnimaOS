import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, win32 } from 'node:path';

export function rustNativeTools(
  workspaceRoot: string,
  env = process.env,
  platform = process.platform,
): Record<string, string> {
  const tools = rustCmakeEnv(env, platform);
  const clang = join(
    workspaceRoot,
    '.cache',
    'whisper-build',
    'clang',
    'native',
  );
  if (
    platform === 'win32' &&
    !env.LIBCLANG_PATH &&
    existsSync(join(clang, 'libclang.dll'))
  ) {
    tools.LIBCLANG_PATH = clang;
  }
  return tools;
}

/** Visual Studio Build Tools can install CMake without adding it to PATH. */
function rustCmakeEnv(
  env = process.env,
  platform = process.platform,
): Record<string, string> {
  if (platform !== 'win32' || env.CMAKE) return {};
  const paths = (env.PATH ?? env.Path ?? '').split(';').filter(Boolean);
  if (
    paths.some((dir) =>
      existsSync(win32.join(dir.replaceAll('"', ''), 'cmake.exe')),
    )
  )
    return {};
  const programFiles = env['ProgramFiles(x86)'] ?? env.ProgramFiles;
  if (!programFiles) return {};
  const installer = win32.join(
    programFiles,
    'Microsoft Visual Studio',
    'Installer',
    'vswhere.exe',
  );
  if (!existsSync(installer)) return {};
  try {
    const cmake = execFileSync(
      installer,
      [
        '-utf8',
        '-latest',
        '-products',
        '*',
        '-requires',
        'Microsoft.VisualStudio.Component.VC.CMake.Project',
        '-find',
        'Common7\\IDE\\CommonExtensions\\Microsoft\\CMake\\CMake\\bin\\cmake.exe',
      ],
      {
        encoding: 'utf8',
        timeout: 3_000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    ).trim();
    if (win32.isAbsolute(cmake) && existsSync(cmake)) return { CMAKE: cmake };
  } catch {
    // Leave the compiler's usual discovery and diagnostics in place.
  }
  return {};
}
