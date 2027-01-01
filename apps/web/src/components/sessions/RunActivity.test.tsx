import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { automationNoticeFor } from '../../lib/automations';
import { DecidedApprovals } from '../../lib/decided-approvals';
import { emptyLiveRun } from '../../lib/session-events';
import { buildTranscript, type ToolStep } from '../../lib/transcript';
import type { ChatMessage } from '../../lib/types';
import { automationFixture } from '../../test/automations';
import { approvalFixture, runFixture } from '../../test/live';
import { PendingMessage, RunActivity, ToolBlock } from './RunActivity';
import { RunOutcomeCard } from './RunOutcomeCard';
import { saveAppearancePreferences } from '../../lib/appearance-preferences';
import { ChatExportScope } from './ChatExportDownload';

function renderMessage(message: ChatMessage) {
  return <p data-role={message.role}>{message.content.text}</p>;
}

const step: ToolStep = {
  stepId: 'run_1:1',
  toolCallId: 'call_1',
  name: 'calculate',
  argumentsPreview: 'expression: 2+2',
  status: 'success',
  durationMs: 40,
  result: '4',
  truncated: true,
  runId: 'run_1',
  helper: null,
};

it.each(['queued', 'running'] as const)(
  'shows a short recovery notice for %s work without rendering the internal input as a user bubble',
  (status) => {
    const internal = 'Host recovery evidence: private quoted action details';
    const live = emptyLiveRun(
      runFixture('recovery-child', {
        status,
        recoveryOf: 'original',
        recoveryAttempt: 1,
        input: { text: internal, attachmentIds: [] },
      }),
    );
    render(
      <RunActivity
        live={live}
        agentName="Nova"
        renderMessage={renderMessage}
      />,
    );
    expect(screen.getByText('Continuing reviewed work')).toBeVisible();
    expect(screen.queryByText(internal)).toBeNull();
  },
);

it.each(['queued', 'running'] as const)(
  'shows a %s greeting as the agent at work, with no message of the owner’s',
  (status) => {
    const { container } = render(
      <RunActivity
        live={emptyLiveRun(
          runFixture('run_hello', {
            status,
            sourceRef: 'welcome',
            input: { text: '', attachmentIds: [], skill: null },
          }),
        )}
        agentName="Nova"
        renderMessage={renderMessage}
      />,
    );
    expect(
      screen.getByRole('region', { name: 'Nova is replying' }),
    ).not.toBeEmptyDOMElement();
    expect(container.querySelector('[data-role="User"]')).toBeNull();
    expect(screen.queryByText('Queued')).toBeNull();
  },
);

// These suites check the detailed view; Show work off has its own tests.
beforeEach(() => saveAppearancePreferences({ showWork: true }));
afterEach(() => saveAppearancePreferences({ showWork: false }));

describe('RunActivity', () => {
  it('shows honest reference-only chips for queued attachment-only inputs before history arrives', () => {
    const run = runFixture('attachment-only', {
      input: { text: '', attachmentIds: ['att_unknown'], skill: null },
    });
    render(
      <RunActivity
        agentName="Nova"
        renderMessage={renderMessage}
        live={emptyLiveRun(run)}
      />,
    );
    expect(screen.getByText('Saved attachment 1')).toBeVisible();
    expect(
      screen.queryByRole('button', { name: /Download/ }),
    ).not.toBeInTheDocument();
  });
  it('shows a working run with its tool cards and streamed text', async () => {
    const user = userEvent.setup();
    const run = runFixture('run_1', {
      status: 'running',
      startedAtMs: Date.now(),
      input: { text: 'Add these', attachmentIds: [], skill: null },
    });
    render(
      <RunActivity
        agentName="Nova"
        renderMessage={renderMessage}
        live={{
          ...emptyLiveRun(run),
          steps: [{ stepId: 'run_1:1', text: 'Adding now', textOffset: 0 }],
          tools: [
            {
              stepId: 'run_1:1',
              toolCallId: 'call_1',
              name: 'calculate',
              argumentsPreview: '{"expression":"2+2"}',
              argumentsTruncated: false,
              status: 'success',
              durationMs: 40,
              resultPreview: '4',
              truncated: false,
            },
          ],
        }}
      />,
    );

    expect(
      screen.getByRole('region', { name: 'Nova is replying' }),
    ).toBeVisible();
    expect(screen.getByText('Add these')).toBeVisible();
    expect(screen.getByText('Adding now')).toBeVisible();
    expect(screen.getByLabelText(/^Working · 1 step · /)).toBeVisible();
    const card = screen.getByRole('button', { name: /Calculate/ });
    expect(card).toHaveAttribute('aria-expanded', 'false');
    await user.click(card);
    expect(card).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('4')).toBeVisible();
  });

  it('does not summarize a refused tool request as a completed action', async () => {
    const user = userEvent.setup();
    const refusal =
      'This tool is not configured for this agent. Continue only with configured tools, or explain the limitation.';
    const transcript = buildTranscript({
      messages: [
        {
          id: 'assistant-call',
          role: 'Assistant',
          content: {
            text: '',
            metadata: {
              runId: 'run_refused',
              stepId: 'run_refused:1',
              toolCalls: [
                {
                  id: 'call-refused',
                  name: 'send_email',
                  args: { recipient: 'owner@example.test' },
                },
              ],
            },
          },
          created_at_ms: 1,
        },
        {
          id: 'tool-refusal',
          role: 'Tool',
          content: {
            text: JSON.stringify({
              status: 'error',
              data: null,
              error: refusal,
              durationMs: 0,
            }),
            metadata: {
              runId: 'run_refused',
              stepId: 'run_refused:1',
              toolCallId: 'call-refused',
            },
          },
          created_at_ms: 2,
        },
      ],
    });
    const toolBlock = transcript.find((item) => item.kind === 'tools');
    expect(toolBlock?.kind).toBe('tools');
    if (!toolBlock || toolBlock.kind !== 'tools')
      throw new Error(
        'The recorded refusal should form one transcript tool block',
      );
    const run = runFixture('run_refused', {
      status: 'interrupted',
      startedAtMs: 1,
      finishedAtMs: 40,
      toolsStarted: ['send_email'],
      actionReceipts: [],
      error: { code: 'restart_during_run', message: 'The daemon restarted' },
    });

    render(
      <>
        <ToolBlock steps={toolBlock.steps} active={false} elapsedMs={40} />
        <RunOutcomeCard run={run} />
      </>,
    );

    const summary = screen.getByRole('button', {
      name: 'Worked for <1s · 1 step',
    });
    expect(
      screen.getByText(
        'Tools were requested (send_email). Check their effects before sending again.',
      ),
    ).toBeVisible();
    expect(
      screen.queryByRole('region', { name: 'Recorded actions' }),
    ).not.toBeInTheDocument();
    await user.click(summary);
    expect(
      screen.getByRole('button', { name: /Send email.*failed/ }),
    ).toBeVisible();
    await user.click(
      screen.getByRole('button', { name: /Send email.*failed/ }),
    );
    expect(screen.getByText(refusal)).toBeVisible();
    expect(screen.queryByText(/Reported success/)).not.toBeInTheDocument();
  });

  it('offers to cancel a queued message', async () => {
    const onCancelQueued = vi.fn();
    const run = runFixture('run_q', {
      input: { text: 'Later please', attachmentIds: [], skill: null },
    });
    render(
      <RunActivity
        agentName="Nova"
        renderMessage={renderMessage}
        live={emptyLiveRun(run)}
        actions={{ onCancelQueued }}
      />,
    );

    expect(screen.getByText('Later please')).toBeVisible();
    expect(screen.getByText('Queued')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancelQueued).toHaveBeenCalledWith(run);
  });

  it('offers to steer a queued message into the reply in progress', async () => {
    const onSteerQueued = vi.fn();
    const run = runFixture('run_q', {
      input: { text: 'Also check Sunday', attachmentIds: [], skill: null },
    });
    const view = render(
      <RunActivity
        agentName="Nova"
        renderMessage={renderMessage}
        live={emptyLiveRun(run)}
        actions={{ onSteerQueued }}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Steer' }));
    expect(onSteerQueued).toHaveBeenCalledWith(run);

    view.rerender(
      <RunActivity
        agentName="Nova"
        renderMessage={renderMessage}
        live={emptyLiveRun({ ...run, plan: true })}
        actions={{ onSteerQueued }}
      />,
    );
    expect(screen.getByText('Queued · Plan')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Steer' })).toBeNull();

    // Steering carries text only: a message with files waits its turn.
    view.rerender(
      <RunActivity
        agentName="Nova"
        renderMessage={renderMessage}
        live={emptyLiveRun(
          runFixture('run_f', {
            input: { text: 'See this', attachmentIds: ['file'], skill: null },
          }),
        )}
        actions={{ onSteerQueued }}
      />,
    );
    expect(
      screen.queryByRole('button', { name: 'Steer' }),
    ).not.toBeInTheDocument();
  });

  it('shows the compaction phase and a check-in’s run without its prompt', () => {
    const run = runFixture('run_c', {
      status: 'running',
      source: 'schedule',
      startedAtMs: Date.now(),
      input: { text: 'Check in on goals', attachmentIds: [], skill: null },
    });
    render(
      <RunActivity
        agentName="Nova"
        renderMessage={renderMessage}
        live={{ ...emptyLiveRun(run), phase: 'compacting' }}
      />,
    );

    expect(screen.getByRole('status')).toHaveTextContent(
      'Compacting earlier messages…',
    );
    expect(screen.queryByText('Check in on goals')).not.toBeInTheDocument();
  });

  it('keeps its status region mounted so the compacting phase is announced when it starts (S3b-E)', () => {
    const run = runFixture('run_p', {
      status: 'running',
      startedAtMs: Date.now(),
    });
    const { rerender } = render(
      <RunActivity
        agentName="Nova"
        renderMessage={renderMessage}
        live={emptyLiveRun(run)}
      />,
    );
    const region = screen.getByRole('status');
    expect(region).toBeEmptyDOMElement();

    rerender(
      <RunActivity
        agentName="Nova"
        renderMessage={renderMessage}
        live={{ ...emptyLiveRun(run), phase: 'compacting' }}
      />,
    );
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toHaveTextContent('Compacting earlier messages…');

    // Compaction has finished even though the main model has not emitted text.
    rerender(
      <RunActivity
        agentName="Nova"
        renderMessage={renderMessage}
        live={{ ...emptyLiveRun(run), phase: 'responding' }}
      />,
    );
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toBeEmptyDOMElement();
  });

  it('shows the run’s approval cards inline and decides through the transcript actions', async () => {
    const user = userEvent.setup();
    const run = runFixture('run_1', {
      status: 'awaiting_approval',
      startedAtMs: Date.now(),
    });
    const approval = approvalFixture('apr_1');
    const onDecideApproval = vi.fn().mockResolvedValue(null);
    render(
      <RunActivity
        agentName="Nova"
        renderMessage={renderMessage}
        live={{ ...emptyLiveRun(run), approvals: [approval] }}
        actions={{ onDecideApproval, companionAgentId: 'agent-main' }}
      />,
    );

    expect(screen.getByRole('status')).toHaveTextContent('Waiting for your OK');
    expect(screen.getAllByText('Waiting for your OK')[0]).toBeVisible();
    expect(screen.queryByText('Working')).not.toBeInTheDocument();
    const card = screen.getByRole('region', { name: 'Approval needed: bash' });
    expect(within(card).getByText('git status')).toBeVisible();
    expect(
      within(card).queryByRole('button', { name: /Always allow/ }),
    ).toBeNull();
    await user.click(
      within(card).getByRole('button', { name: 'Ask less often' }),
    );
    expect(
      within(card).getByRole('button', { name: /Always allow this/ }),
    ).toBeVisible();
    await user.click(within(card).getByRole('button', { name: 'Run it' }));
    expect(onDecideApproval).toHaveBeenCalledWith(approval, {
      decision: 'allow_once',
    });
    expect(await within(card).findByText('Allowed. Continuing…')).toBeVisible();
  });

  it('marks only the tool waiting on an approval as paused', async () => {
    const user = userEvent.setup();
    const pending: ToolStep = {
      ...step,
      name: 'bash',
      status: 'running',
      result: null,
      durationMs: null,
    };
    render(
      <ToolBlock
        steps={[pending, { ...pending, toolCallId: 'call_2' }]}
        active
        pendingApprovals={[approvalFixture('apr_1')]}
      />,
    );
    await user.click(
      screen.getByRole('button', { name: /Bash.*waiting for approval/ }),
    );
    expect(screen.getByText('Waiting for approval.')).toBeVisible();
    expect(screen.getByRole('button', { name: /Bash.*running/ })).toBeVisible();
  });

  it('offers no rule for an approval that belongs to another agent', async () => {
    const run = runFixture('run_h', {
      agentId: 'helper-7',
      status: 'awaiting_approval',
      startedAtMs: Date.now(),
    });
    render(
      <RunActivity
        agentName="Helper"
        renderMessage={renderMessage}
        live={{
          ...emptyLiveRun(run),
          approvals: [approvalFixture('apr_h', { agentId: 'helper-7' })],
        }}
        actions={{ onDecideApproval: vi.fn(), companionAgentId: 'agent-main' }}
      />,
    );

    await userEvent.click(
      screen.getByRole('button', { name: 'Ask less often' }),
    );
    expect(
      screen.queryByRole('button', { name: /Always allow/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/works only for the agent you are talking with/),
    ).toBeVisible();
  });
});

describe('ToolBlock', () => {
  it('shows a notice card with Undo for a created automation, even collapsed', async () => {
    const user = userEvent.setup();
    const made = automationFixture('schedule-1', {
      name: 'Stretch',
      createdBy: {
        kind: 'agent',
        agentId: 'agent-main',
        sessionId: 'chat:1',
        runId: 'run_1',
        toolCallId: 'call-automation',
      },
    });
    const undo = vi.fn().mockResolvedValue(false);
    render(
      <ToolBlock
        steps={[
          step,
          { ...step, name: 'create_automation', toolCallId: 'call-automation' },
        ]}
        active={false}
        actions={{
          automationNotice: (candidate) =>
            automationNoticeFor(candidate, [made]),
          onUndoAutomation: undo,
        }}
      />,
    );

    const card = screen.getByRole('note', { name: 'Automation Stretch' });
    expect(within(card).getByText(/every 30 min/)).toBeVisible();
    await user.click(within(card).getByRole('button', { name: 'Undo' }));
    expect(undo).toHaveBeenCalledWith(made);
    // A refused Undo can be tried again.
    expect(
      await within(card).findByRole('button', { name: 'Undo' }),
    ).toBeEnabled();
    expect(screen.getAllByRole('note')).toHaveLength(1);
  });

  it('collapses finished steps to their totals', async () => {
    const user = userEvent.setup();
    render(
      <ToolBlock
        steps={[step, { ...step, toolCallId: 'call_2' }]}
        active={false}
      />,
    );

    const toggle = screen.getByRole('button', {
      name: 'Worked for <1s · 2 steps',
    });
    expect(
      screen.queryByRole('button', { name: /Calculate/ }),
    ).not.toBeInTheDocument();
    await user.click(toggle);
    await user.click(screen.getAllByRole('button', { name: /Calculate/ })[0]);
    expect(screen.getByText('Result shortened to 2 KiB.')).toBeVisible();
  });

  it('names its result region in aria-controls only while the card is open (S3b-E)', async () => {
    const user = userEvent.setup();
    render(<ToolBlock steps={[step]} active />);

    const card = screen.getByRole('button', { name: /Calculate/ });
    expect(card).toHaveAttribute('aria-expanded', 'false');
    expect(card).not.toHaveAttribute('aria-controls');

    await user.click(card);
    const controlsId = card.getAttribute('aria-controls');
    expect(controlsId).toBeTruthy();
    expect(document.getElementById(controlsId!)).toBeInTheDocument();
    expect(screen.getByText('4')).toBeVisible();
  });

  it('opens a helper’s session from its card', async () => {
    const onOpenSession = vi.fn();
    const helper: ToolStep = {
      ...step,
      name: 'spawn_helper',
      status: 'running',
      result: null,
      helper: { label: 'Researcher', agentId: 'helper-7' },
    };
    render(
      <ToolBlock
        steps={[helper]}
        active
        elapsedMs={2_000}
        actions={{
          helperSession: () => ({ agentId: 'helper-7', sessionId: 'room-9' }),
          onOpenSession,
        }}
      />,
    );

    expect(screen.getByText('Helper · Researcher')).toBeVisible();
    expect(screen.getByText('Working…')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Open session' }));
    expect(onOpenSession).toHaveBeenCalledWith({
      agentId: 'helper-7',
      sessionId: 'room-9',
    });
  });

  it('renders reused tool-call ids without a duplicate-key warning', () => {
    // Some providers number their calls per response, so two steps of a
    // run reuse one id; a recovered result can sit beside its call's card.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ToolBlock
        steps={[
          step,
          { ...step, stepId: 'run_1:2', result: '5' },
          { ...step, result: 'recovered' },
        ]}
        active
      />,
    );

    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(
      errorSpy.mock.calls.some((call) =>
        String(call[0]).toLowerCase().includes('same key'),
      ),
    ).toBe(false);
    errorSpy.mockRestore();
  });
});

describe('RunOutcomeCard', () => {
  it('offers reviewed recovery for a continuation without generic resend controls', () => {
    const run = runFixture('continuation', {
      status: 'interrupted',
      source: 'web',
      recoveryOf: 'original',
      recoveryAttempt: 1,
    });
    render(<RunOutcomeCard run={run} onSendAgain={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Review interrupted work' }),
    ).toBeVisible();
  });
  it('shows recorded actions on interrupted, failed, and stopped outcomes', () => {
    const receipt = {
      toolCallId: 'call_write',
      name: 'write_file',
      status: 'succeeded' as const,
      startedAtMs: 1,
      finishedAtMs: 2,
      durationMs: 1,
      argumentsPreview: 'path: notes.txt',
      argumentsTruncated: false,
      resultPreview: 'Saved 12 bytes',
      resultTruncated: false,
      durability: 'persistent' as const,
    };
    render(
      <>
        <RunOutcomeCard
          run={{
            ...runFixture('run_i', { status: 'interrupted' }),
            actionReceipts: [receipt],
          }}
        />
        <RunOutcomeCard
          run={{
            ...runFixture('run_f', { status: 'failed' }),
            actionReceipts: [{ ...receipt, toolCallId: 'call_fail' }],
          }}
        />
        <RunOutcomeCard
          run={{
            ...runFixture('run_s', { status: 'cancelled' }),
            actionReceipts: [{ ...receipt, toolCallId: 'call_stop' }],
          }}
        />
      </>,
    );

    expect(screen.getAllByText('write_file')).toHaveLength(3);
    expect(screen.getAllByText('path: notes.txt')).toHaveLength(3);
    expect(screen.getAllByText('Saved 12 bytes')).toHaveLength(3);
  });

  it('shows the requested command target even when the handler failed', () => {
    render(
      <RunOutcomeCard
        run={{
          ...runFixture('run_target', { status: 'failed' }),
          actionReceipts: [
            {
              toolCallId: 'call_target',
              name: 'execution_run',
              status: 'failed',
              startedAtMs: 1,
              finishedAtMs: 2,
              durationMs: 1,
              argumentsPreview: '{"targetId":"build-1","command":"pwd"}',
              argumentsTruncated: false,
              resultPreview: null,
              resultTruncated: false,
              durability: 'persistent',
            },
          ],
        }}
      />,
    );
    expect(screen.getByText('Command · Target “build-1”')).toBeVisible();
    expect(screen.getByText('Reported failure')).toBeVisible();
  });

  it('distinguishes handler outcomes, shows partial previews, and labels memory receipts', () => {
    const base = {
      toolCallId: 'call_1',
      name: 'write_file',
      startedAtMs: 1,
      finishedAtMs: 2,
      durationMs: 1,
      argumentsPreview: 'path: <script>notes.txt</script>',
      argumentsTruncated: true,
      resultPreview: 'Wrote file',
      resultTruncated: true,
      durability: 'memory' as const,
    };
    const run = {
      ...runFixture('run_i', { status: 'interrupted' }),
      actionReceipts: [
        { ...base, status: 'succeeded' as const },
        { ...base, toolCallId: 'call_2', status: 'failed' as const },
        {
          ...base,
          toolCallId: 'call_3',
          status: 'started' as const,
          finishedAtMs: null,
          durationMs: null,
          resultPreview: null,
          resultTruncated: false,
        },
      ],
    };
    render(<RunOutcomeCard run={run} />);

    expect(screen.getByText('Reported success')).toBeVisible();
    expect(screen.getByText('Reported failure')).toBeVisible();
    expect(screen.getByText('Outcome unknown')).toBeVisible();
    expect(screen.getAllByText('Temporary (memory only)')).toHaveLength(3);
    const recordedActions = screen.getByRole('region', {
      name: 'Recorded actions',
    });
    expect(within(recordedActions).getAllByText('Wrote file')).toHaveLength(2);
    // Raw previews wait behind Details; each row reads as one line.
    expect(
      within(recordedActions).getAllByText('Wrote file')[0],
    ).not.toBeVisible();
    expect(within(recordedActions).getAllByText('Write file')).toHaveLength(3);
    expect(
      within(recordedActions).getAllByText('path: <script>notes.txt</script>'),
    ).toHaveLength(3);
    expect(document.querySelector('script')).not.toBeInTheDocument();
    expect(screen.getAllByText(/shortened|truncated/i).length).toBeGreaterThan(
      0,
    );
  });

  it('keeps legacy runs without receipts valid and offers no resend for scheduled runs', () => {
    const legacy = runFixture('run_legacy', { status: 'interrupted' });
    const scheduled = {
      ...runFixture('run_schedule', {
        status: 'interrupted',
        source: 'schedule',
        sourceRef: 'schedule-1',
      }),
      actionReceipts: [
        {
          toolCallId: 'call_started',
          name: 'write_file',
          status: 'started' as const,
          startedAtMs: 1,
          finishedAtMs: null,
          durationMs: null,
          argumentsPreview: 'path: notes.txt',
          argumentsTruncated: false,
          resultPreview: null,
          resultTruncated: false,
          durability: 'persistent' as const,
        },
      ],
    };
    const { container } = render(
      <>
        <RunOutcomeCard run={legacy} onSendAgain={vi.fn()} />
        <RunOutcomeCard run={scheduled} onSendAgain={vi.fn()} />
      </>,
    );

    expect(screen.getAllByText('This message wasn’t sent.')).toHaveLength(2);
    expect(screen.getByText('Outcome unknown')).toBeVisible();
    const [legacyCard, scheduledCard] =
      container.querySelectorAll('.run-outcome');
    expect(legacyCard).toBeInTheDocument();
    expect(scheduledCard).toBeInTheDocument();
    expect(
      within(legacyCard as HTMLElement).getByRole('button', {
        name: 'Send again',
      }),
    ).toBeVisible();
    expect(
      within(legacyCard as HTMLElement).queryByRole('region', {
        name: 'Recorded actions',
      }),
    ).not.toBeInTheDocument();
    expect(
      within(scheduledCard as HTMLElement).queryByRole('button', {
        name: 'Retry',
      }),
    ).not.toBeInTheDocument();
    expect(
      within(scheduledCard as HTMLElement).queryByRole('button', {
        name: 'Send again',
      }),
    ).not.toBeInTheDocument();
  });

  it('says a reply ran out of time instead of the runtime deadline wording', () => {
    render(
      <>
        <RunOutcomeCard
          run={runFixture('run_deadline', {
            status: 'failed',
            error: {
              code: 'execution_deadline',
              message: 'Shared execution deadline reached',
            },
          })}
        />
        <RunOutcomeCard
          run={runFixture('run_deadline_old', {
            status: 'failed',
            error: {
              code: 'run_failed',
              message: 'Shared execution deadline reached',
            },
          })}
        />
      </>,
    );
    expect(screen.getAllByText(/^This reply ran out of time\./)).toHaveLength(
      2,
    );
    expect(screen.queryByText(/Shared execution deadline/)).toBeNull();
  });

  it('offers Retry for a failed reply', async () => {
    const onSendAgain = vi.fn();
    const run = runFixture('run_f', {
      status: 'failed',
      error: { code: 'model_error', message: 'provider unavailable' },
    });
    render(<RunOutcomeCard run={run} onSendAgain={onSendAgain} />);

    expect(
      screen.getByText('This reply failed: provider unavailable'),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onSendAgain).toHaveBeenCalledWith(run);
  });

  it.each([
    { source: 'web', sourceRef: null, offered: true },
    { source: 'api', sourceRef: null, offered: true },
    // The daemon's own note after a calendar write, recorded like an API run.
    { source: 'api', sourceRef: 'calendar-write:w-1', offered: false },
    // An owner turn from the console carries its connector's id.
    { source: 'telegram', sourceRef: 'telegram-1-1', offered: true },
    // An inbound turn (`<connector>:<update>`), which the daemon re-runs.
    { source: 'telegram', sourceRef: 'telegram-1-1:42', offered: false },
    { source: 'telegram', sourceRef: null, offered: false },
    { source: 'discord', sourceRef: 'discord-1-1', offered: true },
    {
      source: 'discord',
      sourceRef: 'discord-1-1:18446744073709551615',
      offered: false,
    },
    { source: 'discord', sourceRef: null, offered: false },
    { source: 'schedule', sourceRef: 'schedule-1', offered: false },
    { source: 'job', sourceRef: 'job-1:1', offered: false },
    { source: 'delegation', sourceRef: null, offered: false },
    { source: 'peer', sourceRef: null, offered: false },
  ] as const)(
    'offers Retry and Send again only for a message the owner wrote ($source $sourceRef)',
    ({ source, sourceRef, offered }) => {
      const onSendAgain = vi.fn();
      const run = { source, sourceRef };
      render(
        <>
          <RunOutcomeCard
            run={runFixture('run_f', {
              ...run,
              status: 'failed',
              error: { code: 'model_error', message: 'provider unavailable' },
            })}
            onSendAgain={onSendAgain}
          />
          <RunOutcomeCard
            run={runFixture('run_i', {
              ...run,
              status: 'interrupted',
              error: { code: 'restart_before_start', message: 'restarted' },
            })}
            onSendAgain={onSendAgain}
          />
        </>,
      );

      expect(screen.queryAllByRole('button', { name: 'Retry' })).toHaveLength(
        offered ? 1 : 0,
      );
      expect(
        screen.queryAllByRole('button', { name: 'Send again' }),
      ).toHaveLength(offered ? 1 : 0);
      expect(
        screen.getByText('This reply failed: provider unavailable'),
      ).toBeVisible();
    },
  );

  it('disables Retry and Send again once used', () => {
    const failed = runFixture('run_f', {
      status: 'failed',
      error: { code: 'model_error', message: 'provider unavailable' },
    });
    const interrupted = runFixture('run_i', {
      status: 'interrupted',
      error: { code: 'restart_before_start', message: 'restarted' },
    });
    render(
      <>
        <RunOutcomeCard run={failed} onSendAgain={vi.fn()} resent />
        <RunOutcomeCard run={interrupted} onSendAgain={vi.fn()} resent />
      </>,
    );

    expect(screen.getByRole('button', { name: 'Retry' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send again' })).toBeDisabled();
  });

  it('warns before sending an interrupted message again when tools had started', () => {
    render(
      <RunOutcomeCard
        run={runFixture('run_i', {
          status: 'interrupted',
          toolsStarted: ['bash', 'write_file'],
          error: { code: 'restart_during_run', message: 'restarted' },
        })}
        onSendAgain={vi.fn()}
      />,
    );

    expect(
      screen.getByText('The daemon restarted while this reply was running.'),
    ).toBeVisible();
    expect(
      screen.getByText(
        'Tools were requested (bash, write_file). Check their effects before sending again.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Send again' })).toBeVisible();
  });

  it('labels a stopped reply', () => {
    render(
      <RunOutcomeCard
        run={runFixture('run_s', { status: 'cancelled', startedAtMs: 1 })}
      />,
    );
    expect(screen.getByText('Stopped')).toBeVisible();
  });

  it.each([
    {
      code: 'restart_during_run',
      message: 'The daemon restarted during this run.',
      shown: 'The daemon restarted while this reply was running.',
    },
    {
      code: 'restart_before_start',
      message:
        'The daemon restarted before this run started; it is safe to send it again.',
      shown: 'The daemon restarted before this message was sent.',
    },
    {
      code: 'stopped_before_start',
      message:
        'The run was stopped before this message reached it; it is safe to send it again.',
      shown:
        'The run was stopped before this message reached it; it is safe to send it again.',
    },
    {
      code: 'queue_full_before_start',
      message:
        'Eight messages were already waiting when the run this message joined ended; it is safe to send it again.',
      shown:
        'Eight messages were already waiting when the run this message joined ended; it is safe to send it again.',
    },
    {
      code: 'failed_before_start',
      message:
        'The run this message joined failed before reading it; send it again.',
      shown:
        'The run this message joined failed before reading it; send it again.',
    },
    {
      code: 'failed_before_start',
      message: '',
      shown: 'This message wasn’t sent.',
    },
  ])(
    'says why an interrupted message did not run ($code)',
    ({ code, message, shown }) => {
      render(
        <RunOutcomeCard
          run={runFixture('run_i', {
            status: 'interrupted',
            error: { code, message },
          })}
          onSendAgain={vi.fn()}
        />,
      );
      expect(screen.getByText(shown)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Send again' })).toBeVisible();
    },
  );

  it('says an interrupted message without a reason was not sent', () => {
    render(
      <RunOutcomeCard
        run={runFixture('run_i', { status: 'interrupted', error: null })}
      />,
    );
    expect(screen.getByText('This message wasn’t sent.')).toBeVisible();
  });
});

describe('PendingMessage', () => {
  it('offers Cancel while a message is unaccepted, but not for a steer (S3b-I)', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const bubble = { key: 'k1', text: 'Book the train', createdAtMs: 1 };
    const { rerender } = render(
      <PendingMessage
        pending={{ ...bubble, status: 'retrying' }}
        onCancel={onCancel}
        renderMessage={renderMessage}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Cancel sending' }));
    expect(onCancel).toHaveBeenCalledWith('k1');

    rerender(
      <PendingMessage
        pending={{ ...bubble, status: 'sending' }}
        onCancel={onCancel}
        renderMessage={renderMessage}
      />,
    );
    expect(
      screen.getByRole('button', { name: 'Cancel sending' }),
    ).toBeVisible();

    rerender(
      <PendingMessage
        pending={{ ...bubble, status: 'steering' }}
        onCancel={onCancel}
        renderMessage={renderMessage}
      />,
    );
    expect(
      screen.queryByRole('button', { name: 'Cancel sending' }),
    ).not.toBeInTheDocument();
  });
});

describe('ToolBlock external agent status', () => {
  const started: ToolStep = {
    ...step,
    stepId: 'run_1:2',
    toolCallId: 'call_acp_start',
    name: 'acp_start',
    argumentsPreview: 'command: codex-acp, cwd: calc',
    status: 'success',
    result: JSON.stringify({
      kind: 'acp_session',
      id: 'acp-1',
      command: 'codex-acp',
      cwd: '/w/calc',
      agent: { name: 'Codex' },
      status: 'idle',
      events: [],
    }),
  };

  it('shows an external agent as running while a later prompt to it is still in flight', () => {
    const prompting: ToolStep = {
      ...step,
      stepId: 'run_1:3',
      toolCallId: 'call_acp_prompt',
      name: 'acp_prompt',
      argumentsPreview: 'id: acp-1, text: Fix the bug',
      status: 'running',
      result: null,
    };
    render(<ToolBlock steps={[started, prompting]} active />);
    expect(screen.getAllByText(/RUNNING/i)[0]).toBeVisible();
    expect(screen.queryByText(/^IDLE$/i)).toBeNull();
  });

  it('keeps the finished status once nothing for that session is running', () => {
    render(<ToolBlock steps={[started]} active={false} />);
    expect(screen.getAllByText(/IDLE/i)[0]).toBeInTheDocument();
  });
});

describe('Plan shown in Free autonomy', () => {
  const planArgs = {
    title: 'Lisbon trip',
    steps: [
      'Compare flights',
      { action: 'Text Mimi the dates', asks_first: true },
    ],
  };

  it('shows a started plan as a card with Stop while the run works', async () => {
    const user = userEvent.setup();
    const run = runFixture('run_plan', {
      status: 'running',
      startedAtMs: Date.now(),
    });
    const onStopRun = vi.fn();
    render(
      <RunActivity
        agentName="Nova"
        renderMessage={renderMessage}
        actions={{ onStopRun }}
        live={{
          ...emptyLiveRun(run),
          tools: [
            {
              stepId: 'run_plan:1',
              toolCallId: 'call_plan',
              name: 'propose_plan',
              argumentsPreview: JSON.stringify(planArgs),
              argumentsTruncated: false,
              status: 'success',
              durationMs: 2,
              resultPreview: 'Plan shown; go ahead.',
              truncated: false,
            },
          ],
        }}
      />,
    );
    const card = screen.getByRole('region', { name: 'Plan: Lisbon trip' });
    expect(within(card).getByText('Plan · Lisbon trip')).toBeVisible();
    expect(within(card).getByText('Compare flights')).toBeVisible();
    expect(within(card).getByText('May ask again')).toBeVisible();
    expect(within(card).getByText('Working on it')).toBeVisible();
    expect(
      within(card).queryByRole('button', { name: 'Start plan' }),
    ).toBeNull();
    await user.click(within(card).getByRole('button', { name: 'Stop' }));
    expect(onStopRun).toHaveBeenCalledWith(run);
  });

  it('keeps a finished plan from history, without Stop, and skips one still running or refused', () => {
    const transcript = buildTranscript({
      messages: [
        {
          id: 'assistant-plan',
          role: 'Assistant',
          content: {
            text: '',
            metadata: {
              runId: 'run_plan',
              stepId: 'run_plan:1',
              toolCalls: [
                { id: 'call-plan', name: 'propose_plan', args: planArgs },
              ],
            },
          },
          created_at_ms: 1,
        },
        {
          id: 'tool-plan',
          role: 'Tool',
          content: {
            text: JSON.stringify({
              status: 'success',
              data: 'Plan shown; go ahead.',
              error: null,
              durationMs: 1,
            }),
            metadata: {
              runId: 'run_plan',
              stepId: 'run_plan:1',
              toolCallId: 'call-plan',
            },
          },
          created_at_ms: 2,
        },
      ],
    });
    const block = transcript.find((item) => item.kind === 'tools');
    if (!block || block.kind !== 'tools') throw new Error('no tool block');
    const { rerender } = render(
      <ToolBlock steps={block.steps} active={false} onStop={vi.fn()} />,
    );
    const card = screen.getByRole('region', { name: 'Plan: Lisbon trip' });
    expect(within(card).queryByText('Working on it')).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Stop' })).toBeNull();

    for (const status of ['running', 'error'] as const) {
      rerender(
        <ToolBlock
          steps={block.steps.map((item) => ({ ...item, status }))}
          active
        />,
      );
      expect(
        screen.queryByRole('region', { name: 'Plan: Lisbon trip' }),
      ).toBeNull();
    }
  });
});

const EXPORT_SCOPE = { agentId: 'a', sessionId: 's' };

describe('ToolBlock with Show work off', () => {
  beforeEach(() => saveAppearancePreferences({ showWork: false }));

  it('shows one plain line of what it is doing instead of step cards', () => {
    const searching: ToolStep = {
      ...step,
      toolCallId: 'call_search',
      name: 'web_search',
      status: 'running',
      durationMs: null,
      result: null,
    };
    render(<ToolBlock steps={[step, searching]} active />);

    expect(screen.getByText('Looking that up…')).toBeVisible();
    expect(screen.queryByRole('listitem')).toBeNull();
    expect(screen.queryByText(/steps/)).toBeNull();
  });

  it('says it is thinking between calls', () => {
    render(<ToolBlock steps={[step]} active />);
    expect(screen.getByText('Thinking…')).toBeVisible();
  });

  it('leaves no trace of finished work but keeps the turn’s name line', () => {
    render(
      <ToolBlock
        steps={[step, { ...step, toolCallId: 'call_2' }]}
        active={false}
        head={{ name: 'Nova', time: '10:02' }}
      />,
    );

    expect(screen.getByText('Nova')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(/Worked for/)).toBeNull();
  });

  it('still shows what the owner can act on: an automation and a download', () => {
    const made = automationFixture('schedule-1', {
      name: 'Stretch',
      createdBy: {
        kind: 'agent',
        agentId: 'agent-main',
        sessionId: 'chat:1',
        runId: 'run_1',
        toolCallId: 'call-automation',
      },
    });
    const exported: ToolStep = {
      ...step,
      toolCallId: 'call-export',
      name: 'export_chat',
      result: JSON.stringify({
        url: '/api/agents/a/sessions/s/export',
        filename: 'chat.md',
      }),
    };
    render(
      <ChatExportScope.Provider value={EXPORT_SCOPE}>
        <ToolBlock
          steps={[
            {
              ...step,
              name: 'create_automation',
              toolCallId: 'call-automation',
            },
            exported,
          ]}
          active={false}
          actions={{
            automationNotice: (candidate) =>
              automationNoticeFor(candidate, [made]),
          }}
        />
      </ChatExportScope.Provider>,
    );

    expect(
      screen.getByRole('note', { name: 'Automation Stretch' }),
    ).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Download chat Markdown' }),
    ).toBeVisible();
  });

  it('shows no note for a look changed from chat: the look itself shows it', () => {
    const look = {
      theme: 'light',
      accent: 'pink',
      customAccent: '#e94dab',
      textSize: 'default',
      density: 'comfortable',
      reduceMotion: false,
      advancedInput: false,
      showWork: false,
    };
    render(
      <ToolBlock
        steps={[
          {
            ...step,
            name: 'change_look',
            result: JSON.stringify({
              look,
              previous: { ...look, theme: 'dark' },
              changed: ['theme'],
            }),
          },
        ]}
        active={false}
      />,
    );
    expect(screen.queryByRole('note')).toBeNull();
    act(() => saveAppearancePreferences({ showWork: true }));
    expect(
      screen.getByRole('note', { name: 'Look changed: Light theme' }),
    ).toBeVisible();
  });

  it('pauses the work indicator until the pending approval is resolved', () => {
    const run = runFixture('run_1', {
      status: 'running',
      startedAtMs: Date.now(),
    });
    const { rerender } = render(
      <RunActivity
        agentName="Nova"
        renderMessage={renderMessage}
        live={{ ...emptyLiveRun(run), approvals: [approvalFixture('apr_1')] }}
      />,
    );

    expect(
      screen.getByRole('region', { name: 'Approval needed: bash' }),
    ).toBeVisible();
    expect(screen.queryByText('Thinking…')).not.toBeInTheDocument();
    expect(screen.queryByRole('listitem')).toBeNull();
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Waiting for your OK');

    rerender(
      <RunActivity
        agentName="Nova"
        renderMessage={renderMessage}
        live={emptyLiveRun(run)}
      />,
    );
    expect(status).toBeEmptyDOMElement();
    expect(screen.getByText('Thinking…')).toBeVisible();
  });

  it('keeps an answered request as one line above what happens next', () => {
    const answered = approvalFixture('apr_1', {
      status: 'allowed',
      toolCallId: step.toolCallId,
      tool: step.name,
      runId: 'run_1',
      resolution: {
        decision: 'allow_once',
        note: null,
        matcher: null,
        ruleId: null,
        resolvedBy: 'owner',
        resolvedAtMs: 1,
      },
    });
    render(
      <DecidedApprovals value={[answered]}>
        <RunActivity
          agentName="Nova"
          renderMessage={renderMessage}
          live={{
            ...emptyLiveRun(
              runFixture('run_1', { status: 'running', startedAtMs: 1 }),
            ),
            tools: [{ ...step, runId: 'run_1' }],
          }}
        />
      </DecidedApprovals>,
    );
    const line = screen.getByText(/^You allowed this at/);
    expect(line.closest('details')).not.toHaveAttribute('open');
    expect(
      line.compareDocumentPosition(screen.getByText('Thinking…')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('shows a queued message as just the message', () => {
    const run = runFixture('run_q', {
      input: { text: 'Later please', attachmentIds: [], skill: null },
    });
    render(
      <RunActivity
        agentName="Nova"
        renderMessage={renderMessage}
        live={emptyLiveRun(run)}
        actions={{ onCancelQueued: vi.fn(), onSteerQueued: vi.fn() }}
      />,
    );

    expect(screen.getByText('Later please')).toBeVisible();
    expect(screen.queryByText('Queued')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says nothing while a message is sent, but tells a failing send', () => {
    const bubble = { key: 'k1', text: 'Book the train', createdAtMs: 1 };
    const { rerender } = render(
      <PendingMessage
        pending={{ ...bubble, status: 'sending' }}
        onCancel={vi.fn()}
        renderMessage={renderMessage}
      />,
    );
    expect(screen.getByText('Book the train')).toBeVisible();
    expect(screen.queryByText('Sending…')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();

    rerender(
      <PendingMessage
        pending={{ ...bubble, status: 'retrying' }}
        onCancel={vi.fn()}
        renderMessage={renderMessage}
      />,
    );
    expect(screen.getByText(/Not delivered yet/)).toBeVisible();
  });
});
