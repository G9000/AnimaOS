import { test, expect } from '@playwright/test';
import type { Approval } from '@animaos/sdk';
import { openConsole, send, about } from './fixtures/journeys';

for (const decision of ['Allow once', 'Deny', 'Start plan'])
  test(`pending approval: ${decision} settles once`, async ({ page }) => {
    const fixture = await openConsole(page),
      run = await send(page, fixture);
    const plan = decision === 'Start plan';
    const approval: Approval = {
      id: 'approval_1',
      agentId: run.agentId,
      sessionId: run.sessionId,
      runId: run.id,
      toolCallId: 'call_1',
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
      toolCallId: 'call_1',
      name: approval.tool,
      argumentsPreview: approval.arguments,
      argumentsTruncated: false,
    });
    await fixture.emit({ type: 'run.awaiting_approval', ...about(run), run });
    await fixture.emit({ type: 'approval.requested', ...about(run), approval });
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
    if (decision === 'Deny') {
      await page.setViewportSize({ width: 320, height: 570 });
      await expect(card.getByText('git status', { exact: true })).toBeVisible();
      const more = card.getByRole('button', { name: 'More options' });
      const allow = card.getByRole('button', { name: 'Allow once' });
      expect((await more.boundingBox())!.y).toBeCloseTo(
        (await allow.boundingBox())!.y,
        0,
      );
      // The full request stays in the conversation; the box decides.
      const request = page.getByRole('region', {
        name: 'Approval request: bash',
      });
      await request.getByRole('button', { name: 'Details' }).click();
      const details = page.getByRole('dialog', { name: 'Command details' });
      await expect(details.getByLabel('Arguments')).toHaveText(
        approval.arguments,
      );
      await expect(
        details.getByRole('button', { name: 'Allow once' }),
      ).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(details).toHaveCount(0);
      await expect(
        request.getByRole('button', { name: 'Details' }),
      ).toBeFocused();
      await more.click();
      const options = page.getByRole('dialog', { name: 'Approval options' });
      await expect(options).toBeInViewport({ ratio: 1 });
      await expect(
        options.getByRole('button', { name: 'Close' }),
      ).toBeFocused();
      await options.getByLabel('Note (optional)').fill('Leave it for now');
      await page.keyboard.press('Escape');
      await expect(options).toHaveCount(0);
      await expect(more).toBeFocused();
      await expect(card.getByText(/Note: Leave it for now/)).toBeVisible();
      expect(
        fixture.calls.some((call) => call.path.endsWith('/decision')),
      ).toBe(false);
    }
    await expect(
      page.getByText(
        plan ? 'Waiting for your approval…' : 'Can I run this command?',
      ),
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
    if (decision === 'Deny') {
      expect(
        fixture.calls.find((call) => call.path.endsWith('/decision'))?.body,
      ).toEqual({
        decision: 'deny',
        note: 'Leave it for now',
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
      status: decision === 'Deny' ? 'error' : 'success',
      durationMs: 1,
      resultPreview: decision === 'Deny' ? 'Denied by owner' : 'Clean tree',
      truncated: false,
      recovered: false,
    });
    fixture.finish(run, 'Approval handled.');
    await fixture.emit({ type: 'run.completed', ...about(run), run });
    await expect(
      page.getByText('Approval handled.', { exact: true }),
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
