import { expect, test, type Page, type Route } from '@playwright/test';
import { openRow, pickFromMenu } from './console/fixtures/journeys';
import { chooseModel, startSetup } from './setup';

interface FixtureMessage {
  id: string;
  agentId: string;
  roomId: string;
  role: string;
  content: { text: string; metadata?: Record<string, unknown> | null };
  createdAtMs: number;
}

const providers = [
  {
    id: 'openai',
    label: 'OpenAI',
    requiresKey: true,
    configured: true,
    apiKeyEnvs: ['OPENAI_API_KEY'],
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    requiresKey: true,
    configured: true,
    apiKeyEnvs: ['ANTHROPIC_API_KEY'],
  },
  {
    id: 'mistral',
    label: 'Mistral',
    requiresKey: true,
    configured: false,
    apiKeyEnvs: ['MISTRAL_API_KEY'],
  },
];

function agentSnapshot(
  id: string,
  name: string,
  createdAtMs: number,
  tools: string[] = [],
  messages: FixtureMessage[] = [],
) {
  return {
    state: {
      id,
      name,
      status: 'idle',
      config: {
        name,
        provider: 'openai',
        model: 'gpt-4.1',
        system: 'Be precise',
        tools: tools.map((tool) => ({
          name: tool,
          description: tool,
          parameters: {},
        })),
      },
      createdAtMs,
      tokenUsage: {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
      },
    },
    messageCount: messages.length,
    messages,
    eventCount: 0,
  };
}

type AgentSnapshot = ReturnType<typeof agentSnapshot>;

async function fulfillJson(route: Route, body: unknown, status = 200) {
  await route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

async function installApiFixture(
  page: Page,
  options: {
    agents?: AgentSnapshot[];
    offline?: boolean;
    failFirstCreate?: boolean;
    failFirstProviders?: boolean;
    failFirstPatch?: boolean;
    failAgentListsAfterFirst?: boolean;
  } = {},
) {
  const state = {
    agents: [...(options.agents ?? [])],
    createAttempts: 0,
    /** Each model asked for a reply before anything is created. */
    modelTests: [] as string[],
    mistralKey: false,
    patchAttempts: 0,
    failNextProviders: options.failFirstProviders ?? false,
    bootstraps: [] as { agent: Record<string, unknown> }[],
    agentListAttempts: 0,
  };

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api/, '');

    if (options.offline && (path === '/health' || path === '/agents')) {
      await fulfillJson(route, { error: 'daemon unavailable' }, 503);
      return;
    }
    if (path === '/health') {
      await fulfillJson(route, { status: 'ok' });
      return;
    }
    if (path === '/capabilities') {
      await fulfillJson(route, {});
      return;
    }
    if (path === '/providers') {
      if (state.failNextProviders) {
        state.failNextProviders = false;
        await fulfillJson(
          route,
          { error: 'provider catalog unavailable' },
          503,
        );
        return;
      }
      await fulfillJson(route, {
        providers: providers.map((provider) =>
          provider.id === 'mistral'
            ? { ...provider, configured: state.mistralKey }
            : provider,
        ),
      });
      return;
    }
    const testMatch = path.match(/^\/providers\/([^/]+)\/test$/);
    if (testMatch && request.method() === 'POST') {
      state.modelTests.push(`${testMatch[1]}/${request.postDataJSON().model}`);
      await fulfillJson(route, { ok: true, latencyMs: 1 });
      return;
    }
    if (path === '/provider-keys/mistral' && request.method() === 'POST') {
      state.mistralKey = true;
      await fulfillJson(route, { provider: { id: 'mistral', keys: [] } });
      return;
    }
    if (path === '/workspace/inspect') {
      await fulfillJson(route, { found: false });
      return;
    }
    if (path === '/agents' && request.method() === 'GET') {
      state.agentListAttempts += 1;
      if (options.failAgentListsAfterFirst && state.agentListAttempts > 1) {
        await fulfillJson(route, { error: 'daemon unavailable' }, 503);
        return;
      }
      await fulfillJson(route, { agents: state.agents });
      return;
    }
    if (path === '/workspace') {
      await fulfillJson(route, {
        configured: false,
        workspace: null,
        defaultRoot: '/workspace',
      });
      return;
    }
    const sessionsMatch = path.match(
      /^\/agents\/([^/]+)\/sessions(?:\/([^/]+)(\/messages)?)?$/,
    );
    if (sessionsMatch) {
      const owner = state.agents.find(
        (agent) => agent.state.id === sessionsMatch[1],
      );
      const rooms = [
        ...new Set((owner?.messages ?? []).map((message) => message.roomId)),
      ];
      const session = (roomId: string) => ({
        id: roomId,
        agentId: sessionsMatch[1],
        roomId,
        kind: 'chat',
        origin: 'web',
        title: 'Earlier chat',
        titleSource: 'first_message',
        createdAtMs: 1,
        lastActivityAtMs: 2,
        lastReadAtMs: 2,
        archived: false,
        parentSessionId: null,
        parentRunId: null,
        parentAgentId: null,
        summary: null,
        contextTrimmed: null,
        messageCount: 1,
        preview: null,
        activeRuns: 0,
        pendingApprovals: 0,
        unread: false,
        capabilities: {
          send: true,
          steer: true,
          stop: true,
          rename: true,
          archive: true,
          delete: true,
          compact: true,
          export: true,
        },
      });
      const sessionId = sessionsMatch[2]
        ? decodeURIComponent(sessionsMatch[2])
        : null;
      if (sessionId && sessionsMatch[3]) {
        await fulfillJson(route, {
          messages: (owner?.messages ?? [])
            .filter((message) => message.roomId === sessionId)
            .map((message) => ({
              id: message.id,
              role: message.role,
              text: message.content.text,
              attachments: [],
              metadata: message.content.metadata ?? {},
              createdAtMs: message.createdAtMs,
            })),
          nextBefore: null,
        });
      } else if (sessionId) {
        await fulfillJson(route, { session: session(sessionId) });
      } else {
        await fulfillJson(route, {
          sessions: rooms.map(session),
          nextCursor: null,
        });
      }
      return;
    }
    if (path.includes('/connectors')) {
      await fulfillJson(route, { connectors: [] });
      return;
    }
    if (path === '/workspace/bootstrap' && request.method() === 'POST') {
      state.createAttempts += 1;
      state.bootstraps.push(request.postDataJSON());
      if (options.failFirstCreate && state.createAttempts === 1) {
        await fulfillJson(route, { error: 'creation refused' }, 500);
        return;
      }
      const input = request.postDataJSON().agent as {
        name: string;
        model: string;
        provider: string;
        system?: string;
        tools: string[];
      };
      const created = agentSnapshot(
        `agent-${state.createAttempts}`,
        input.name,
        100 + state.createAttempts,
        input.tools,
      );
      created.state.config.model = input.model;
      created.state.config.provider = input.provider;
      created.state.config.system = input.system ?? '';
      state.agents.push(created);
      await fulfillJson(route, { agent: created });
      return;
    }
    const agentMatch = path.match(/^\/agents\/([^/]+)$/);
    if (agentMatch && request.method() === 'PATCH') {
      state.patchAttempts += 1;
      if (options.failFirstPatch && state.patchAttempts === 1) {
        await fulfillJson(route, { error: 'settings refused' }, 500);
        return;
      }
      const agentIndex = state.agents.findIndex(
        (agent) => agent.state.id === agentMatch[1],
      );
      if (agentIndex === -1) {
        await fulfillJson(route, { error: 'agent not found' }, 404);
        return;
      }
      const input = request.postDataJSON() as Partial<{
        name: string;
        model: string;
        provider: string;
        system: string;
      }>;
      const updated = structuredClone(state.agents[agentIndex]);
      if (input.name !== undefined) {
        updated.state.name = input.name;
        updated.state.config.name = input.name;
      }
      if (input.model !== undefined) {
        updated.state.config.model = input.model;
      }
      if (input.provider !== undefined) {
        updated.state.config.provider = input.provider;
      }
      if (input.system !== undefined) {
        updated.state.config.system = input.system;
      }
      state.agents[agentIndex] = updated;
      await fulfillJson(route, { agent: updated });
      return;
    }

    await fulfillJson(
      route,
      { error: `unhandled fixture route: ${request.method()} ${path}` },
      404,
    );
  });

  return state;
}

test('empty workspace opens companion setup without agency navigation', async ({
  page,
}) => {
  await installApiFixture(page);
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: "I'm at your command" }),
  ).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await startSetup(page);
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Choose model', exact: true }),
  ).toBeEnabled();
});

test('provider retry preserves the folder, permissions and model choice', async ({
  page,
}) => {
  const fixture = await installApiFixture(page, { failFirstProviders: true });
  await page.goto('/');
  await startSetup(page);
  await page
    .getByRole('textbox', { name: 'Workspace folder' })
    .fill('/chosen-workspace');
  await page.getByRole('button', { name: /^Permissions/ }).click();
  await page.getByRole('radio', { name: /^Read only/ }).check();
  await chooseModel(page);
  await expect(page.getByRole('alert')).toContainText(
    'provider catalog unavailable',
  );
  await page.getByRole('button', { name: 'Retry providers' }).click();

  // The catalog fails again once the owner has chosen: adding a key reads it.
  const provider = page.getByRole('combobox', { name: 'Provider' });
  await provider.selectOption('mistral');
  fixture.failNextProviders = true;
  await page.getByLabel('API key for Mistral').fill('synthetic-key');
  await page.getByRole('button', { name: 'Add key', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText(
    'provider catalog unavailable',
  );
  await page.getByRole('button', { name: 'Retry providers' }).click();
  await expect(provider).toHaveValue('mistral');
  await expect(
    page.getByRole('button', { name: 'Create workspace' }),
  ).toBeEnabled();

  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(
    page.getByRole('textbox', { name: 'Workspace folder' }),
  ).toHaveValue('/chosen-workspace');
  await expect(
    page.getByRole('button', { name: /^Permissions/ }),
  ).toContainText('Read only');
});

test('failed bootstrap preserves the draft and retry creates one companion', async ({
  page,
}) => {
  const fixture = await installApiFixture(page, { failFirstCreate: true });
  await page.goto('/');
  await startSetup(page);
  await page.getByRole('button', { name: /^Permissions/ }).click();
  await page.getByRole('radio', { name: /^Full access/ }).check();
  await chooseModel(page);
  await page
    .getByRole('combobox', { name: 'Provider' })
    .selectOption('anthropic');
  await page
    .getByRole('combobox', { name: 'Model', exact: true })
    .selectOption('__custom__');
  await page.getByLabel('Custom model').fill('claude-review-custom');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.getByRole('alert')).toContainText('creation refused');
  expect(fixture.agents).toHaveLength(0);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByPlaceholder('Message Anima…')).toBeVisible();
  expect(fixture.agents).toHaveLength(1);
  // The model already replied, so the retry does not ask it again.
  expect(fixture.modelTests).toEqual(['anthropic/claude-review-custom']);
  // The retry sends every answer again, unchanged.
  expect(fixture.bootstraps).toHaveLength(2);
  expect(fixture.bootstraps[1]).toEqual(fixture.bootstraps[0]);
  expect(fixture.bootstraps[1].agent).toMatchObject({
    name: 'Anima',
    provider: 'anthropic',
    model: 'claude-review-custom',
    permissionMode: 'full_access',
  });
});

test('failed settings save preserves draft, conversation and original identity', async ({
  page,
}) => {
  const main = agentSnapshot(
    'main',
    'Nova',
    1,
    [],
    [
      {
        id: 'message-1',
        agentId: 'main',
        roomId: 'direct:main',
        role: 'assistant',
        content: { text: 'Existing conversation' },
        createdAtMs: 2,
      },
    ],
  );
  const fixture = await installApiFixture(page, {
    agents: [main],
    failFirstPatch: true,
  });
  await page.goto('/#/s/direct%3Amain');
  await expect(page.getByText('Existing conversation')).toBeVisible();
  await pickFromMenu(page, 'Settings');
  const settings = page.getByRole('region', { name: 'Settings', exact: true });
  await expect(settings).toBeVisible();
  // The conversation stays loaded behind Settings but is out of reach.
  await expect(page.getByText('Existing conversation')).toBeHidden();
  // The profile row is titled with the agent's saved name.
  await openRow(settings, 'Nova');
  const name = settings.getByLabel('Name', { exact: true });
  await name.fill('Nova Draft');
  await settings.getByRole('button', { name: 'Save changes' }).click();
  await expect(settings.getByText('settings refused')).toBeVisible();
  await expect(name).toHaveValue('Nova Draft');
  await page.getByRole('button', { name: 'Close settings' }).click();
  await expect(page.getByText('Existing conversation')).toBeVisible();
  expect(fixture.patchAttempts).toBe(1);
  expect(fixture.agents[0].state.name).toBe('Nova');
  expect(fixture.agents[0].messages).toHaveLength(1);
});

test('existing agents remain intact while the oldest identity is selected', async ({
  page,
}) => {
  const fixture = await installApiFixture(page, {
    agents: [
      agentSnapshot('later', 'Later', 20),
      agentSnapshot('b', 'Beta', 10),
      agentSnapshot('a', 'Alpha', 10),
    ],
  });
  await page.goto('/');
  await expect(page.getByPlaceholder('Message Alpha…')).toBeVisible();
  await expect(
    page.getByRole('combobox', { name: 'Chat with agent' }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Team', exact: true }),
  ).toHaveCount(0);
  expect(fixture.agents.map((agent) => agent.state.id)).toEqual([
    'later',
    'b',
    'a',
  ]);
  expect(fixture.createAttempts).toBe(0);
});

test('offline daemon shows recovery without onboarding', async ({ page }) => {
  await installApiFixture(page, { offline: true });
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('Offline');
  await expect(
    page.getByRole('button', { name: 'Retry connection' }),
  ).toBeFocused();
  await expect(page.getByRole('button', { name: 'Set up Anima' })).toHaveCount(
    0,
  );
});

test('mobile chat keeps its navigation on screen and reports disconnection', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installApiFixture(page, {
    agents: [agentSnapshot('main', 'Nova', 1)],
    failAgentListsAfterFirst: true,
  });
  await page.goto('/');
  const menu = page.getByRole('button', { name: /, menu$/ });
  await expect(menu).toBeInViewport({ ratio: 1 });
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y + box.height).toBeLessThan(140);
  await expect(page.getByText('Offline', { exact: true })).toBeVisible({
    timeout: 7000,
  });
  await menu.click();
  await expect(page.getByRole('menuitem', { name: 'Settings' })).toBeInViewport(
    {
      ratio: 1,
    },
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test('keyboard can submit companion setup after entering a valid folder', async ({
  page,
}) => {
  const fixture = await installApiFixture(page);
  await page.goto('/');
  await startSetup(page);
  const folder = page.getByRole('textbox', { name: 'Workspace folder' });
  await folder.fill('');
  await expect(
    page.getByRole('button', { name: 'Choose model', exact: true }),
  ).toBeDisabled();
  await folder.fill('/keyboard-workspace');
  await folder.press('Enter');
  await expect(
    page.getByRole('heading', { name: 'Choose a model' }),
  ).toBeFocused();
  const create = page.getByRole('button', { name: 'Create workspace' });
  await expect(create).toBeEnabled();
  await create.press('Enter');
  await expect(page.getByPlaceholder('Message Anima…')).toBeVisible();
  expect(fixture.bootstraps).toHaveLength(1);
});
