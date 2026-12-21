import { expect, it } from 'vitest';
import { createDaemonClient, type FirstTaskInput, type FirstTaskResult } from './index.js';

it('runs the selected first task once with owner authorization, no caching and a stop signal', async () => {
  const input: FirstTaskInput = {
    task: 'meeting',
    prompt: 'Prepare a meeting brief',
    example: false,
    files: [{ name: 'launch.md', dataBase64: 'SGVsbG8=' }],
  };
  const result: FirstTaskResult = {
    task: input.task,
    example: false,
    checked: false,
    markdown: 'No decision recorded.',
    questions: ['What was agreed?'],
    reply: null,
    sources: [{ name: 'launch.md', version: 'a'.repeat(64), text: 'line 1 Hello' }],
  };
  const signal = new AbortController().signal;
  let requests = 0;
  const api = createDaemonClient({
    baseUrl: '/daemon',
    ownerToken: 'test-owner',
    fetch: async (url, init) => {
      requests++;
      expect(String(url)).toBe('/daemon/api/first-task');
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-owner');
      expect(init?.cache).toBe('no-store');
      expect(init?.signal).toBe(signal);
      expect(JSON.parse(String(init?.body))).toEqual(input);
      return Response.json(result);
    },
  });
  expect(await api.workspace.firstTask(input, signal)).toEqual(result);
  expect(requests).toBe(1);
});
