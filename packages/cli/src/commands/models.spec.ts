import { createDaemonClient, type ProviderCatalog } from '@animaos/sdk';
import { afterEach, expect, it, vi } from 'vitest';

import { executeModelsCommand } from './models.js';

const vllm: ProviderCatalog = {
  id: 'vllm',
  state: 'ready',
  models: [
    { id: 'Org/Served-Chat', contextWindowTokens: 8192, reasoningEfforts: [] },
  ],
  suggestions: [],
  limits: [],
  checkedAtMs: 10,
  expiresAtMs: 30010,
  retryAtMs: null,
};

function fixture(responses: unknown[]) {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const calls: string[] = [];
  const client = createDaemonClient({
    baseUrl: '',
    ownerToken: 'private-owner-token',
    fetch: async (url, init) => {
      calls.push((init?.method ?? 'GET') + ' ' + String(url));
      const reply = responses.shift();
      if (!reply) throw new Error('Unexpected request');
      return Response.json(reply);
    },
  });
  return {
    calls,
    client,
    output: () => log.mock.calls.flat().join('\n'),
    errors: () => error.mock.calls.flat().join('\n'),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

it('checks connections without a hosted refresh or a generation request', async () => {
  const { calls, client, output } = fixture([
    {
      providers: [
        vllm,
        {
          ...vllm,
          id: 'openai',
          state: 'configured',
          models: [],
          suggestions: [{ id: 'unverified' }],
        },
        { ...vllm, id: 'chatgpt', state: 'not_configured', models: [] },
      ],
    },
  ]);
  await executeModelsCommand(undefined, {}, client);
  expect(calls).toEqual(['GET /api/providers/catalog']);
  expect(output()).toContain('vllm · connected · 1 listed');
  expect(output()).toContain('openai · key configured, access unchecked');
  expect(output()).toContain('chatgpt · signed out');
  expect(output()).not.toMatch(/unverified|private-owner-token/);
});

it('refreshes one named provider and shows exact model IDs and context sizes', async () => {
  const { calls, client, output } = fixture([vllm]);
  await executeModelsCommand('vLLM', { refresh: true }, client);
  expect(calls).toEqual(['POST /api/providers/vllm/catalog/refresh']);
  expect(output()).toContain('Org/Served-Chat · 8192 context tokens');
});

it('uses the subscription refresh and never prints a sign-in code, token or account id', async () => {
  const plan = {
    ...vllm,
    id: 'chatgpt',
    limits: [{ observedAtMs: 100, usedPercent: 32.5, windowMinutes: 300 }],
  };
  const { calls, client, output } = fixture([
    { state: 'ready', models: plan.models },
    { providers: [plan] },
    {
      connected: true,
      accountId: 'private-account',
      login: { userCode: 'private-login' },
      credentialExpiresAtMs: 1000,
    },
  ]);
  await executeModelsCommand('chatgpt', { refresh: true }, client);
  expect(calls).toEqual([
    'POST /api/providers/chatgpt/models/refresh',
    'GET /api/providers/catalog',
    'GET /api/providers/chatgpt/status',
  ]);
  expect(output()).toContain('300 min · 32.5% used');
  expect(output()).toContain('Access token expiry · 1970-01-01T00:00:01.000Z');
  expect(output()).not.toMatch(/private-/);
});

it('shows a newly registered daemon provider without requiring a CLI release', async () => {
  const { calls, client, output } = fixture([
    { providers: [{ ...vllm, id: 'new-provider' }] },
  ]);
  await executeModelsCommand('new-provider', {}, client);
  expect(calls).toEqual(['GET /api/providers/catalog']);
  expect(output()).toContain('Org/Served-Chat');
});

it('requires an explicit provider for a refresh', async () => {
  const { calls, client, errors } = fixture([]);
  await executeModelsCommand(undefined, { refresh: true }, client);
  expect(calls).toEqual([]);
  expect(errors()).toContain('Choose one provider');
  expect(process.exitCode).toBe(1);
});
