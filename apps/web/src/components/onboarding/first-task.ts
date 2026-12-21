import type { FirstTask, FirstTaskInput, FirstTaskResult } from '@animaos/sdk';

export const taskPrompts = {
  quotes: 'Compare supplier quotes',
  meeting: 'Prepare a meeting brief',
} satisfies Record<FirstTask, string>;

export const formats = '.txt,.md,.csv,.pdf,.docx,.xlsx';
const textFormats = /\.(txt|md|csv)$/i;
const storageKey = 'animaos.first-task.result.v1';

export function selectionError(task: FirstTask, files: readonly File[]): string | null {
  if (task === 'quotes' && files.length !== 2) return 'Choose exactly two quote files.';
  if (task === 'meeting' && (files.length < 1 || files.length > 3)) return 'Choose one to three notes files.';
  const names = new Set<string>();
  for (const file of files) {
    const name = file.name.toLowerCase();
    if (names.has(name)) return 'Choose files with different names.';
    names.add(name);
    const dot = name.lastIndexOf('.');
    const stem = name.slice(0, dot);
    if (dot <= 0 || !formats.split(',').includes(name.slice(dot))) {
      return 'Choose a TXT, MD, CSV, PDF, DOCX or XLSX file.';
    }
    if (new TextEncoder().encode(file.name).length > 220 ||
      !/^[\p{L}\p{N} ._()-]+$/u.test(stem) || /^[ .]|[ .]$/.test(stem)) {
      return 'Use short filenames with letters, numbers, spaces, periods, parentheses, hyphens or underscores.';
    }
    if (!file.size) return 'Choose files with some content.';
    if (file.size > (textFormats.test(name) ? 32 * 1024 : 2 * 1024 * 1024)) {
      return 'Each text file can be up to 32 KiB. Each document can be up to 2 MiB.';
    }
  }
  return null;
}

export function readSelection(file: File, signal: AbortSignal): Promise<FirstTaskInput['files'][number]> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const stop = () => reader.abort();
    signal.throwIfAborted();
    signal.addEventListener('abort', stop, { once: true });
    reader.onloadend = () => {
      signal.removeEventListener('abort', stop);
      const data = reader.result;
      if (typeof data !== 'string' || !data.includes(';base64,')) {
        reject(new Error('Could not read selected file'));
        return;
      }
      resolve({ name: file.name, dataBase64: data.slice(data.indexOf(',') + 1) });
    };
    reader.readAsDataURL(file);
  });
}

const filled = (text: unknown): text is string => typeof text === 'string' && !!text.trim();

export function validResult(value: FirstTaskResult | null, input?: FirstTaskInput): value is FirstTaskResult {
  if (!value || (value.task !== 'quotes' && value.task !== 'meeting') ||
      typeof value.example !== 'boolean' || typeof value.checked !== 'boolean' ||
      !filled(value.markdown) || !(value.reply === null || filled(value.reply)) ||
      !Array.isArray(value.questions) || !value.questions.every(filled) ||
      (!value.checked && (!value.questions.length || value.reply !== null)) ||
      (value.task === 'meeting' && value.reply !== null) ||
      !Array.isArray(value.sources)) return false;
  if (input && (input.task !== value.task || input.example !== value.example ||
      (!input.example && input.files.length !== value.sources.length))) return false;
  const sources = value.sources;
  if (value.task === 'quotes' ? sources.length !== 2 : sources.length < 1 || sources.length > 3) return false;
  const names = new Set<string>();
  return sources.every((source, index) => {
    if (!filled(source?.name) || names.has(source.name.toLowerCase()) ||
        !filled(source.text) || !filled(source.version) || !/^[a-f0-9]{64}$/.test(source.version) ||
        (input && !input.example && source.name !== input.files[index].name)) return false;
    names.add(source.name.toLowerCase());
    return true;
  });
}

export function previousResult(): FirstTaskResult | null {
  try {
    const stored = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
    return validResult(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function keepResult(result: FirstTaskResult | null): boolean {
  try {
    sessionStorage.removeItem(storageKey);
    if (result) sessionStorage.setItem(storageKey, JSON.stringify(result));
    return true;
  } catch {
    return false;
  }
}
