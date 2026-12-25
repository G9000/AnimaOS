import { expect, test, type Page } from '@playwright/test';
import type {
  LearningProposal,
  LearningReview,
  SkillDraft,
} from '@animaos/sdk';
import { installConsoleFixture } from './fixtures/api';
import { openRow } from './fixtures/journeys';
import { AGENT, createState, queuedRun, session } from './fixtures/state';

const NAME = 'Verify career listings';
const RUN = 'run_listings';

/** A finished task whose review made a skill that waits for the owner, with
 *  the daemon's rule: deciding the skill settles the lesson. */
async function open(page: Page) {
  const state = createState();
  const main = { ...session('chat:main'), mainChat: true, messageCount: 2 };
  state.sessions = [main];
  const run = queuedRun(
    main.id,
    { text: 'Find me three open roles', attachmentIds: [], skill: null },
    'key',
  );
  Object.assign(run, {
    id: RUN,
    status: 'completed',
    startedAtMs: 2,
    finishedAtMs: 3,
    replyMessageId: 'reply',
    actionReceipts: Array.from({ length: 6 }, (_, index) => ({
      toolCallId: `call-${index}`,
      name: 'web_fetch',
      status: 'succeeded',
      startedAtMs: 1,
      finishedAtMs: 2,
      durationMs: 1,
      argumentsPreview: '{}',
      argumentsTruncated: false,
      resultPreview: 'ok',
      resultTruncated: false,
      durability: 'persistent',
    })),
  });
  state.runs = [run];
  state.messages[main.id] = [
    {
      id: 'ask',
      role: 'user',
      text: 'Find me three open roles',
      createdAtMs: 1,
      attachments: [],
      metadata: { runId: RUN },
    },
    {
      id: 'reply',
      role: 'assistant',
      text: 'Here are three roles that are open today.',
      createdAtMs: 3,
      attachments: [],
      metadata: { runId: RUN },
    },
  ];
  const lesson: LearningProposal = {
    id: 'p-1',
    observation: 'Two of the first five listings had already closed.',
    suggestion:
      'Open each listing and check that it still takes applications before suggesting it.',
    anchors: ['input'],
    decision: 'pending',
    decisionVersion: 0,
    skillDraftId: 'skd_1',
    skillCandidate: {
      slug: 'verify-career-listings',
      expected_hash: null,
      name: NAME,
    },
  };
  const at = Date.UTC(2026, 11, 9, 6, 58);
  const review = (
    id: string,
    overrides: Partial<LearningReview>,
  ): LearningReview => ({
    id,
    agentId: AGENT,
    sourceRunId: `source-${id}`,
    sessionId: main.id,
    trigger: 'automatic',
    policyVersion: 1,
    evidenceDigest: 'd'.repeat(64),
    evidenceBrief: '{"input":"Find me three open roles"}',
    evidenceAnchors: ['input'],
    state: 'completed',
    reservedAtMs: at,
    finishedAtMs: at,
    model: 'test-model',
    usage: null,
    usageComplete: false,
    proposals: [],
    ...overrides,
  });
  const reviews = [
    review('r-1', { sourceRunId: RUN, proposals: [lesson] }),
    review('r-2', {
      trigger: 'conversation',
      proposals: [
        {
          id: 'p-2',
          observation: 'You asked for kilometres twice.',
          suggestion: 'Use metric units.',
          anchors: ['input'],
          decision: 'pending',
          decisionVersion: 0,
          coreEdit: {
            action: 'add',
            block: 'user',
            text: 'Prefers metric units',
          },
        },
      ],
    }),
    review('r-3', {}),
    review('r-4', {}),
  ];
  const draft: SkillDraft = {
    id: 'skd_1',
    slug: 'verify-career-listings',
    name: NAME,
    description: 'When suggesting jobs, check that each one is still open.',
    body: '1. Open the listing.\n2. Check that it still takes applications.\n3. Leave out closed ones.',
    source: 'agent',
    proposedBy: { agentId: AGENT, sessionId: main.id, runId: RUN },
    baseHash: null,
    currentHash: null,
    stale: false,
    fileHash: null,
    createdAtMs: at,
    status: 'pending',
    decidedAtMs: null,
    problem: null,
    learningSource: {
      agentId: AGENT,
      reviewId: 'r-1',
      proposalId: 'p-1',
      sourceRunId: RUN,
      sessionId: main.id,
      evidenceDigest: 'd'.repeat(64),
      decisionVersion: 0,
    },
  };
  await installConsoleFixture(page, state, { chatSuite: {} });
  await page.route(/\/learning-policy$/, (route) =>
    route.fulfill({
      json: {
        mode: 'strict',
        autoEnabled: true,
        dailyLimit: 2,
        pendingLimit: 10,
        timeoutMs: 20_000,
        remaining: 2,
        nextAvailableAtMs: null,
        autoMinActions: 5,
      },
    }),
  );
  await page.route(/\/learning-reviews$/, (route) =>
    route.fulfill({ json: { reviews } }),
  );
  await page.route(/\/learning-reviews\/[^/]+$/, (route) =>
    route.fulfill({
      json: {
        review: reviews.find((item) => route.request().url().endsWith(item.id)),
      },
    }),
  );
  await page.route(/\/learning-reviews\/r-2\/proposals\/p-2$/, (route) => {
    const [proposal] = reviews[1].proposals;
    expect(route.request().postDataJSON()).toEqual({
      decision: 'acknowledged',
      expectedVersion: 0,
    });
    Object.assign(proposal, {
      decision: 'acknowledged',
      decisionVersion: 1,
      memoryId: 'mem-1',
    });
    return route.fulfill({ json: { review: reviews[1] } });
  });
  await page.route(/\/api\/skill-drafts(\?.*)?$/, (route) => {
    const decided = route.request().url().includes('decided');
    return route.fulfill({
      json: { drafts: decided === (draft.status !== 'pending') ? [draft] : [] },
    });
  });
  await page.route(/\/api\/skill-drafts\/skd_1\/approve$/, (route) => {
    Object.assign(draft, { status: 'approved', decidedAtMs: at });
    Object.assign(lesson, { decision: 'acknowledged', decisionVersion: 1 });
    return route.fulfill({ json: { draft, skill: null } });
  });
}

test('a skill made from a task stops waiting once it is kept', async ({
  page,
}) => {
  await open(page);
  await page.goto('/');
  const line = page.getByRole('status', { name: 'Task learning review' });
  await expect(line).toContainText('Made a new skill from this');
  await expect(
    page.getByRole('button', { name: /^Inbox, 2 waiting/ }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Keep skill' }).click();
  await expect(line).toContainText(`Learned a skill: ${NAME}`);
  await expect(line).not.toContainText('waits');
  await expect(
    page.getByRole('button', { name: /^Inbox, 1 waiting/ }),
  ).toBeVisible();
});

test('the Inbox settles a memory and leads a new skill to its steps', async ({
  page,
}) => {
  await open(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^Inbox, 2 waiting/ }).click();
  const inbox = page.getByRole('dialog', { name: 'Inbox' });
  await expect(inbox).toContainText('Add to About you: Prefers metric units');
  // The top bar's own button colours once left this label white on white.
  const [ink, ground] = await inbox
    .getByRole('button', { name: 'Remember it' })
    .evaluate((button) => {
      const { color, backgroundColor } = getComputedStyle(button);
      return [color, backgroundColor];
    });
  expect(ink).not.toBe(ground);
  await inbox.getByRole('button', { name: 'Remember it' }).click();
  await expect(inbox).not.toContainText('Prefers metric units');
  await inbox.getByRole('button', { name: 'Look at it' }).click();
  await expect(page).toHaveURL(/#\/models\/skills$/);
  await expect(
    page.getByRole('region', { name: `Skill draft: ${NAME}` }),
  ).toBeVisible();
});

test('How it learns says what it learned in plain words', async ({ page }) => {
  await open(page);
  await page.goto('/#/models/skills');
  const learns = await openRow(page, 'How it learns');
  const list = learns.getByRole('list', { name: 'What it learned' });
  await expect(list.locator('> li')).toHaveCount(2);
  const lesson = await openRow(list, NAME);
  await expect(lesson).toContainText('Keep or discard it in Skills');
  await learns
    .getByRole('button', { name: 'Show 2 that found nothing' })
    .click();
  await expect(list.locator('> li')).toHaveCount(4);
});
