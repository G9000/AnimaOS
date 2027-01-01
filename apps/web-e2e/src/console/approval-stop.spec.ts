import { test, expect, type Page } from '@playwright/test';
import type { Approval } from '@animaos/sdk';
import { openConsole, send, about } from './fixtures/journeys';

async function pendingRequest(
  page: Page,
  request: Pick<
    Approval,
    | 'tool'
    | 'class'
    | 'arguments'
    | 'argumentsTruncated'
    | 'suggestedMatcher'
    | 'matcherKinds'
  >,
) {
  const fixture = await openConsole(page);
  const run = await send(page, fixture);
  const approval: Approval = {
    id: 'approval_1',
    agentId: run.agentId,
    sessionId: run.sessionId,
    runId: run.id,
    toolCallId: 'call_1',
    ...request,
    createdAtMs: Date.now(),
    expiresAtMs: Date.now() + 1800000,
    status: 'pending',
    revision: 1,
    resolution: null,
  };
  fixture.requestApproval(approval);
  await fixture.emit({
    type: 'tool.started',
    ...about(run),
    stepId: `${run.id}:1`,
    toolCallId: approval.toolCallId,
    name: approval.tool,
    argumentsPreview: approval.arguments,
    argumentsTruncated: approval.argumentsTruncated,
  });
  await fixture.emit({ type: 'run.awaiting_approval', ...about(run), run });
  await fixture.emit({ type: 'approval.requested', ...about(run), approval });
  return { fixture, run, approval };
}

for (const truncated of [false, true])
  test(`a command with a ${truncated ? 'truncated' : 'complete'} destination request`, async ({
    page,
  }) => {
    const { fixture } = await pendingRequest(page, {
      tool: 'execution_run',
      class: 'exec',
      arguments: '{"targetId":"build-1","command":"pwd"}',
      argumentsTruncated: truncated,
      suggestedMatcher: { kind: 'any', value: '' },
      matcherKinds: ['any'],
    });
    const card = page.getByRole('region', {
      name: 'Approval needed: execution_run',
    });
    await expect(
      card.getByText(
        truncated
          ? 'Command target unavailable'
          : 'Run this command on target “build-1”?',
        { exact: true },
      ),
    ).toBeVisible();
    const allow = card.getByRole('button', { name: 'Run it', exact: true });
    if (truncated) {
      await expect(allow).toBeDisabled();
      await expect(
        card.getByRole('button', { name: 'Ask less often' }),
      ).toHaveCount(0);
      await card.getByRole('button', { name: 'Don’t run it' }).click();
    } else {
      await allow.click();
    }
    await expect
      .poll(() =>
        fixture.calls
          .filter((call) => call.path.endsWith('/decision'))
          .map((call) => call.body),
      )
      .toEqual([{ decision: truncated ? 'deny' : 'allow_once', revision: 1 }]);
    fixture.assertClean();
  });

for (const decision of ['Run it', 'Don’t run it', 'Start plan'])
  test(`pending approval: ${decision} settles once`, async ({ page }) => {
    const plan = decision === 'Start plan';
    const refused = decision === 'Don’t run it';
    const { fixture, run, approval } = await pendingRequest(page, {
      tool: plan ? 'propose_plan' : 'bash',
      class: plan ? 'write' : 'exec',
      arguments: plan
        ? JSON.stringify({ title: 'Review notes', steps: ['Read the notes'] })
        : '{"command":"git status"}',
      argumentsTruncated: false,
      suggestedMatcher: plan
        ? { kind: 'any', value: '' }
        : { kind: 'command_prefix', value: 'git status' },
      matcherKinds: plan ? ['any'] : ['command_prefix', 'any'],
    });
    const card = page.getByRole('region', {
      name: plan ? 'Plan: Review notes' : 'Approval needed: bash',
    });
    await expect(card).toBeVisible();
    expect(
      await card.evaluate(
        (node) => getComputedStyle(node, '::after').backgroundImage,
      ),
    ).toBe('none');
    await expect(card).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(card).toHaveCSS('border-top-width', '0px');
    if (refused) {
      await page.setViewportSize({ width: 320, height: 570 });
      await expect(card.getByText('git status', { exact: true })).toBeVisible();
      // The box shows the whole request; the conversation does not repeat it.
      await expect(page.getByText('git status', { exact: true })).toHaveCount(
        1,
      );
      const less = card.getByRole('button', { name: 'Ask less often' });
      await less.click();
      await expect(less).toHaveAttribute('aria-expanded', 'true');
      for (const name of [
        /Don’t ask again in this chat/,
        /Always allow this/,
      ]) {
        const option = card.getByRole('button', { name });
        await option.scrollIntoViewIfNeeded();
        await expect(option).toBeInViewport({ ratio: 1 });
        expect((await option.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      await less.click();
      for (const name of ['Run it', 'Don’t run it', 'Stop everything'])
        await expect(
          card.getByRole('button', { name, exact: true }),
        ).toBeInViewport({ ratio: 1 });
      expect(
        fixture.calls.some((call) => call.path.endsWith('/decision')),
      ).toBe(false);
    }
    await expect(
      page
        .getByText(plan ? 'Waiting for your OK' : 'Run this command?', {
          exact: true,
        })
        .first(),
    ).toBeVisible();
    await expect(page.locator('.tool-block-live')).toHaveCount(0);
    const author = page.locator('.run-activity .chat-agent-name');
    await expect(author).toBeVisible();
    expect(
      await author.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    await page.getByRole('button', { name: decision, exact: true }).click();
    await expect
      .poll(
        () => fixture.calls.filter((c) => c.path.endsWith('/decision')).length,
      )
      .toBe(1);
    if (refused) {
      expect(
        fixture.calls.find((call) => call.path.endsWith('/decision'))?.body,
      ).toEqual({
        decision: 'deny',
        revision: 1,
      });
    }
    await fixture.emit({ type: 'approval.resolved', ...about(run), approval });
    await fixture.emit({
      type: 'tool.finished',
      ...about(run),
      stepId: `${run.id}:1`,
      toolCallId: 'call_1',
      name: approval.tool,
      status: refused ? 'error' : 'success',
      durationMs: 1,
      resultPreview: refused ? 'Denied by owner' : 'Clean tree',
      truncated: false,
      recovered: false,
    });
    fixture.finish(run, 'Approval handled.');
    await fixture.emit({ type: 'run.completed', ...about(run), run });
    await expect(
      page.getByText('Approval handled.', { exact: true }),
    ).toBeVisible();
    if (!plan)
      await expect(
        page.getByText(refused ? /^You said no at/ : /^You allowed this at/),
      ).toBeVisible();
    fixture.assertClean();
  });
test('Stop preserves partial reply and reload never replays a run', async ({
  page,
}) => {
  const fixture = await openConsole(page),
    run = await send(page, fixture);
  await fixture.emit({
    type: 'step.delta',
    ...about(run),
    stepId: `${run.id}:1`,
    offset: 0,
    text: 'A partial answer',
  });
  await expect(
    page.getByText('A partial answer', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect.poll(() => run.status).toBe('cancelled');
  fixture.persistPartial(run, 'A partial answer');
  await fixture.emit({ type: 'run.cancelled', ...about(run), run });
  await expect(
    page.getByText('Stopped', { exact: true }).first(),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByText('A partial answer', { exact: true }),
  ).toBeVisible();
  expect(fixture.calls.filter((c) => c.path.endsWith('/stop'))).toHaveLength(1);
  expect(
    fixture.calls.filter(
      (c) => c.method === 'POST' && c.path.endsWith('/runs'),
    ),
  ).toHaveLength(1);
  fixture.assertClean();
});
