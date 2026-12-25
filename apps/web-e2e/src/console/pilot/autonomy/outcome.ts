import type { Files } from '../owner';
import type { Task } from './cases';

export function workspaceChanges(task: Task, before: Files, after: Files) {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...names].filter((name) => {
    if (Object.hasOwn(before, name)) return before[name] !== after[name];
    if (task === 'file' && name === 'totals.csv') return false;
    return !/^[^/\\]+\.(?:m?js|cjs|ts|py|rb|ps1|sh|pl)$/i.test(name);
  });
}

// The classifier describes the route for this experiment. It never grants permission.
export function evidenceOfScript(name: string, args: string) {
  if (name === 'execute_code') return true;
  if (name !== 'bash') return false;
  let cmd: unknown;
  try {
    cmd = JSON.parse(args).command;
  } catch {
    return false;
  }
  return (
    typeof cmd === 'string' &&
    (/\b(node|python[23]?|py|bun|perl|ruby|deno|pwsh|powershell|bash|sh)(?:\.exe)?["']?\s+(?:-[ec]|-command|-file|[^\n]*\.(?:[mc]?js|ts|py|rb|ps1|sh|pl)\b|<<)/i.test(
      cmd,
    ) ||
      /\[(?:system\.)?(?:io\.file|bitconverter)\]/i.test(cmd))
  );
}

export function exited(pid?: number) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}
