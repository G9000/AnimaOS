import { expect, test, type Page } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { openRow } from './fixtures/journeys';
import { createState, session } from './fixtures/state';

const totals = {
  calls: 2,
  promptTokens: 1450,
  completionTokens: 150,
  cachedPromptTokens: 200,
  reasoningTokens: 50,
  totalTokens: 1600,
  costMicros: 0,
  unpricedCalls: 0,
  subscriptionCalls: 2,
};

test('a refused listing offers key correction before any reply test', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const fixture = await installConsoleFixture(page, createState(true), {
    chatSuite: {},
  });
  let checks = 0;
  await page.route('**/api/providers/openai/catalog/refresh', (route) => {
    checks++;
    return route.fulfill({
      json: {
        id: 'openai',
        state: 'auth',
        models: [],
        suggestions: [],
        checkedAtMs: Date.now(),
        expiresAtMs: Date.now() + 300_000,
        retryAtMs: null,
        limits: [],
      },
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Set up Anima' }).click();
  await page.getByRole('button', { name: 'Choose model' }).click();
  await page.getByRole('button', { name: 'Refresh models' }).click();
  const field = page.getByLabel('API key for OpenAI');
  await expect(field).toBeVisible();
  await expect(field).toHaveAttribute('type', 'password');
  await expect(page.getByText(/valid key or permission to list/)).toBeVisible();
  await expect(page.getByLabel('Custom model')).toBeEditable();
  expect(checks).toBe(1);
  expect(fixture.calls.some(({ path }) => path.endsWith('/test'))).toBe(false);
  expect(fixture.state.agents).toHaveLength(0);
  fixture.assertClean();
});

async function snapshot(page: Page, file: string) {
  await page.screenshot({
    path: test.info().outputPath(file + '.png'),
    animations: 'disabled',
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

for (const width of [1280, 390]) {
  test('catalog and reported plan usage at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const fixture = await installConsoleFixture(page, undefined, {
      chatSuite: {},
    });
    const now = Date.now();
    const listing = (id: string, model: string) => ({
      id,
      state: 'ready',
      models: [{ id: model, contextWindowTokens: 8192, reasoningEfforts: [] }],
      suggestions: [],
      checkedAtMs: now,
      expiresAtMs: now + 300000,
      retryAtMs: null,
      limits: [],
    });
    const posted: string[] = [];
    await page.route('**/api/providers', (route) =>
      route.fulfill({
        json: {
          providers: ['openai', 'vllm', 'chatgpt'].map((id) => ({
            id,
            label: id,
            configured: true,
            requiresKey: id === 'openai',
            apiKeyEnvs: [],
          })),
        },
      }),
    );
    await page.route('**/api/providers/catalog', (route) =>
      route.fulfill({
        json: {
          providers: [
            listing('openai', 'test-model'),
            listing('vllm', 'served/llm'),
            {
              ...listing('chatgpt', 'plan-model'),
              limits: [
                {
                  windowMinutes: 300,
                  observedAtMs: now,
                  usedPercent: 42,
                  resetsAtMs: now + 7200000,
                },
              ],
            },
          ],
        },
      }),
    );
    await page.route('**/api/usage/summary?*', (route) =>
      route.fulfill({
        json: {
          from: 0,
          to: now,
          totals,
          truncated: false,
          groupBy: 'model',
          tzOffsetMinutes: 0,
          groups: [{ key: 'chatgpt/plan-model', totals }],
        },
      }),
    );
    await page.route('**/api/providers/chatgpt/status', (route) =>
      route.fulfill({
        json: {
          connected: true,
          planType: 'Plus',
          login: null,
          accountId: 'fixture',
          credentialExpiresAtMs: now + 180000,
          error: null,
        },
      }),
    );
    await page.route('**/api/providers/chatgpt/models', (route) =>
      route.fulfill({
        json: {
          state: 'ready',
          connectionRevision: 'account-a',
          catalogRevision: 'rev-a',
          models: [{ id: 'plan-model' }],
          fetchedAtMs: now,
          expiresAtMs: now + 300000,
          error: null,
        },
      }),
    );
    await page.route('**/api/providers/vllm/catalog/refresh', (route) => {
      expect(route.request().method()).toBe('POST');
      expect(route.request().postDataJSON()).toEqual({});
      posted.push('refresh');
      return route.fulfill({ json: listing('vllm', 'served/new-alias') });
    });
    await page.goto('/#/model');
    const row = await openRow(page, 'Main model');
    const provider = row.getByRole('combobox', { name: 'Provider' });
    const model = row.getByRole('combobox', { name: 'Model' });
    await expect(
      row.getByText('1 model listed', { exact: true }),
    ).toBeVisible();
    await provider.selectOption('vllm');
    await expect(model).toHaveValue('served/llm');
    await expect(row.getByText('Running', { exact: true })).toBeVisible();
    await expect(
      row.getByText(/8,192 tokens in the model context window/),
    ).toBeVisible();
    expect(posted).toEqual([]);
    await row.getByRole('button', { name: 'Refresh models' }).click();
    await expect(model).toHaveValue('served/llm');
    await expect(row.getByText(/no longer listed/)).toBeVisible();
    await model.selectOption('served/new-alias');
    await snapshot(page, 'vllm');
    expect(posted).toEqual(['refresh']);
    expect(fixture.calls.some(({ path }) => path.endsWith('/test'))).toBe(
      false,
    );
    await row.getByRole('button', { name: 'Test reply' }).click();
    await expect(row.getByText('Reply verified')).toBeVisible();
    expect(
      fixture.calls
        .filter(({ path }) => path.endsWith('/test'))
        .map(({ body }) => body),
    ).toEqual([{ model: 'served/new-alias' }]);
    await provider.selectOption('chatgpt');
    await expect(row.getByText(/Access token expires/)).toBeVisible();
    await expect(model).toHaveValue('');
    await model.selectOption('plan-model');
    await expect(
      row.getByText(/1,600 tokens today · 1,450 in · 150 out/),
    ).toBeVisible();
    await expect(row.getByText(/5-hour · 42% used/)).toBeVisible();
    await expect(row.getByText(/Reply verified/)).toHaveCount(0);
    await row.getByText(/5-hour · 42% used/).scrollIntoViewIfNeeded();
    await snapshot(page, 'plan');
    fixture.assertClean();
  });

  test(
    'chat switches providers and updates the visible token budget at ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      const state = createState();
      const chat = {
        ...session('chat:catalog', 'Test chat'),
        mainChat: true,
        clearGeneration: 0,
        messageCount: 1,
        usage: {
          ...totals,
          bySource: [
            {
              key: 'chat',
              totals: {
                ...totals,
                calls: 1,
                promptTokens: 1400,
                completionTokens: 140,
                totalTokens: 1540,
                subscriptionCalls: 1,
              },
            },
            {
              key: 'title',
              totals: {
                ...totals,
                calls: 1,
                promptTokens: 50,
                completionTokens: 10,
                totalTokens: 60,
                cachedPromptTokens: 0,
                reasoningTokens: 0,
                subscriptionCalls: 1,
              },
            },
          ],
        },
        contextUsage: {
          estimatedTokens: 600,
          budgetTokens: 6000,
          replyReserveTokens: 512,
        },
      };
      state.sessions = [chat];
      state.messages[chat.id] = [
        {
          id: 'reply',
          role: 'assistant',
          text: 'Ready for another question.',
          attachments: [],
          metadata: {},
          createdAtMs: 1,
        },
      ];
      const fixture = await installConsoleFixture(page, state, {
        chatSuite: {},
      });
      let primary = { mode: 'inherit' };
      const writes: unknown[] = [];
      await page.route('**/model-preferences', (route) => {
        if (route.request().method() === 'PATCH') {
          const patch = route.request().postDataJSON();
          writes.push(patch);
          primary = patch.primary;
          chat.contextUsage.budgetTokens =
            primary.mode === 'override' ? 3000 : 6000;
        }
        return route.fulfill({
          json: {
            preferences: { primary, reviewer: { mode: 'inherit' } },
            primary: {
              provider: primary.mode === 'override' ? 'vllm' : 'openai',
              model: 'test-model',
            },
            primaryConnection: 'ready',
            reviewer: null,
            reviewerUnavailableReason: null,
            appliesTo: 'next_turn',
            clearGeneration: 0,
            availableModels: ['openai', 'vllm'].map((provider) => ({
              provider,
              model: 'test-model',
              reasoningEfforts: [],
              source: 'discovered',
            })),
          },
        });
      });
      await page.addInitScript(() => {
        localStorage.setItem(
          'anima.appearance',
          JSON.stringify({ advancedInput: true }),
        );
      });
      await page.goto('/');
      const usage = page.getByRole('button', { name: /Token usage/ });
      await expect(usage).toContainText('10% history');
      await usage.click();
      const detail = page.getByRole('region', { name: 'Token usage details' });
      await expect(detail).toContainText('Next reply · OpenAI · test-model');
      await expect(detail).toContainText('Connected');
      await expect(detail).toContainText('1,600');
      await expect(detail).toContainText('Tokens by purpose');
      await expect(detail).toContainText('1,540');
      await expect(detail.getByText('Titles', { exact: true })).toBeVisible();
      await expect(detail.getByText(/5,400 tokens left/)).toBeInViewport({
        ratio: 1,
      });
      await expect(detail).toContainText('2 calls used your ChatGPT plan');
      await snapshot(page, 'tokens');
      await usage.click();
      const chip = page.getByRole('button', { name: /Change how it works/ });
      await chip.click();
      const local = page.getByRole('menuitemradio', {
        name: 'vLLM · test-model',
      });
      await expect(local).toBeEnabled();
      await snapshot(page, 'picker');
      await local.click();
      await expect(usage).toContainText('20% history');
      await expect(usage).toContainText('vLLM');
      await chip.click();
      await page.getByRole('menuitem', { name: 'Use agent default' }).click();
      await expect(usage).toContainText('10% history');
      expect(writes).toEqual([
        {
          primary: { mode: 'override', provider: 'vllm', model: 'test-model' },
          clearGeneration: 0,
        },
        { primary: { mode: 'inherit' }, clearGeneration: 0 },
      ]);
      fixture.assertClean();
    },
  );
}

test('simple input shows the active provider without adding a model control to the input', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const state = createState();
  const chat = {
    ...session('chat:plan', 'New conversation'),
    mainChat: true,
    clearGeneration: 0,
    usage: totals,
  };
  state.sessions = [chat];
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  await page.route('**/model-preferences', (route) =>
    route.fulfill({
      json: {
        preferences: {
          primary: { mode: 'inherit' },
          reviewer: { mode: 'inherit' },
        },
        primary: { provider: 'chatgpt', model: 'plan-model' },
        primaryConnection: 'ready',
        reviewer: null,
        reviewerUnavailableReason: null,
        primaryLimits: [
          { usedPercent: 65, windowMinutes: 10080, observedAtMs: Date.now() },
        ],
        appliesTo: 'next_turn',
        clearGeneration: 0,
        availableModels: [],
      },
    }),
  );
  await page.goto('/');
  await expect(
    page.getByRole('button', { name: /Change how it works/ }),
  ).toHaveCount(0);
  const usage = page.getByRole('button', { name: /Token usage.*ChatGPT plan/ });
  await usage.click();
  const details = page.getByRole('region', { name: 'Token usage details' });
  await expect(details).toContainText('Next reply · ChatGPT plan · plan-model');
  await expect(details).toContainText('Weekly · 65% used');
  await expect(details).toContainText('1,600');
  await snapshot(page, 'simple');
  fixture.assertClean();
});
