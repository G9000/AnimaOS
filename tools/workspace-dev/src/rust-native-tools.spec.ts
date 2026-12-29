import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { rustNativeTools } from './rust-native-tools.js';

const rustCmakeEnv = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) =>
  rustNativeTools('workspace', env, platform);

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));
vi.mock('node:fs', () => ({ existsSync: vi.fn() }));

const windows = { 'ProgramFiles(x86)': 'C:\\Tools', PATH: 'C:\\bin' };
const installer = 'C:\\Tools\\Microsoft Visual Studio\\Installer\\vswhere.exe';
const cmake = 'C:\\Visual Studio\\CMake\\bin\\cmake.exe';

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(existsSync).mockImplementation(
    (path) => path === installer || path === cmake,
  );
  vi.mocked(execFileSync).mockReturnValue(cmake + '\r\n');
});

it('finds CMake in standalone Visual Studio Build Tools for Windows Rust builds', () => {
  expect(rustCmakeEnv(windows, 'win32')).toEqual({ CMAKE: cmake });
  expect(execFileSync).toHaveBeenCalledWith(
    installer,
    expect.arrayContaining(['-products', '*', '-find']),
    expect.objectContaining({ windowsHide: true }),
  );
});

it('respects CMAKE and PATH and skips discovery outside Windows', () => {
  expect(rustCmakeEnv({ ...windows, CMAKE: 'custom' }, 'win32')).toEqual({});
  expect(
    rustCmakeEnv(
      { ...windows, PATH: 'C:\\bin;"C:\\Visual Studio\\CMake\\bin"' },
      'win32',
    ),
  ).toEqual({});
  expect(rustCmakeEnv(windows, 'linux')).toEqual({});
  expect(execFileSync).not.toHaveBeenCalled();
});

it('leaves discovery to the toolchain when Visual Studio is unavailable', () => {
  vi.mocked(execFileSync)
    .mockReturnValueOnce('')
    .mockImplementationOnce(() => {
      throw new Error('timeout');
    });
  expect(rustCmakeEnv(windows, 'win32')).toEqual({});
  expect(rustCmakeEnv(windows, 'win32')).toEqual({});
  vi.mocked(existsSync).mockReturnValue(false);
  expect(rustCmakeEnv(windows, 'win32')).toEqual({});
  expect(execFileSync).toHaveBeenCalledTimes(2);
});

it('uses an optional workspace copy of libclang only for Windows when no path was supplied', () => {
  const clang = join('workspace', '.cache', 'whisper-build', 'clang', 'native');
  vi.mocked(existsSync).mockImplementation(
    (file) => file === join(clang, 'libclang.dll'),
  );
  expect(rustNativeTools('workspace', windows, 'win32')).toEqual({
    LIBCLANG_PATH: clang,
  });
  expect(
    rustNativeTools(
      'workspace',
      { ...windows, LIBCLANG_PATH: 'custom' },
      'win32',
    ),
  ).toEqual({});
  expect(rustNativeTools('workspace', windows, 'darwin')).toEqual({});
});
