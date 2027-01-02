import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentJob, ChatGoal, WorkflowRun } from '@animaos/sdk';
import { daemon } from '../lib/daemon-api';
import type { AgentDetail } from '../lib/types';
import { sessionFixture } from '../test/sessions';
import { render } from '../test/render-open';
import { deferred } from '../test/view-harness';
import { ChatWorkflows } from './sessions/ChatWorkflows';
import { AgentRunsView } from './AgentRuns';
import { WorkspaceWorkflows } from './WorkspaceWorkflows';

const agent: AgentDetail = {
  id: 'agent-main',
  name: 'Nova',
  status: 'Idle',
  provider: 'test',
  model: 'test',
  messages: [],
  toolNames: [],
  created_at_ms: 0,
  token_usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
};
const session = sessionFixture('chat-one', { clearGeneration: 3 });
const goal: ChatGoal = {
  id: 'g',
  revision: 8,
  objective: 'Compare quotes',
  status: 'waiting',
  nextStep: 'Check totals',
  updatedByRunId: 'run',
  updatedAtMs: 1,
  progress: {
    originalRequest: 'Choose a supplier',
    currentStep: 'Check totals',
    actor: 'owner',
    remaining: ['Confirm delivery'],
    links: [],
    omitted: 2,
    timeline: [
      {
        id: 'z',
        kind: 'approval',
        label: 'Approve costs',
        actor: 'owner',
        atMs: 3,
        status: 'awaiting_approval',
        checked: false,
        needsDecision: true,
      },
      {
        id: 'b',
        kind: 'action',
        label: 'Read receipt',
        actor: 'agent',
        atMs: 2,
        status: 'succeeded',
        checked: true,
        needsDecision: false,
        result: 'Verified <script>',
      },
      {
        id: 'a',
        kind: 'run',
        label: 'Read draft',
        actor: 'system',
        atMs: 2,
        status: 'completed',
        checked: false,
        needsDecision: false,
        result: 'Unchecked',
      },
    ],
  },
};
const result = { clearGeneration: 3, goals: [goal] };
const job: AgentJob = {
  agentId: agent.id,
  goalId: 'g',
  title: 'Calculate totals',
  id: 'j1',
  revision: 5,
  status: 'completed',
  prompt: 'Calculate',
  requestKey: 'key',
  attempt: 1,
  maxAttempts: 3,
  requiresApproval: false,
  approvedAtMs: null,
  attempts: [],
  createdAtMs: 1,
  updatedAtMs: 2,
  startedAtMs: 1,
  finishedAtMs: 2,
  result: 'Total',
  error: null,
};
const flow: WorkflowRun = {
  agentId: agent.id,
  title: 'Prepare order',
  id: 'f1',
  revision: 4,
  requestKey: 'key',
  status: 'awaiting_approval',
  currentStep: 0,
  decisions: [],
  createdAtMs: 1,
  updatedAtMs: 2,
  error: null,
  steps: [
    {
      id: 's',
      title: 'Review',
      kind: 'approval',
      prompt: 'Confirm',
      status: 'awaiting_approval',
      jobId: null,
      attempt: 0,
      attempts: [],
      result: null,
    },
  ],
};
beforeEach(() => {
  sessionStorage.clear();
  vi.spyOn(daemon, 'chatGoals').mockResolvedValue(result);
  vi.spyOn(daemon, 'goalActivity').mockResolvedValue({ goals: [] });
  vi.spyOn(daemon, 'listWorkflows').mockResolvedValue([]);
  vi.spyOn(daemon, 'listWorkflowTemplates').mockResolvedValue([]);
  vi.spyOn(daemon, 'agentJobs').mockResolvedValue([job]);
  vi.spyOn(daemon, 'goals').mockResolvedValue([]);
  vi.spyOn(daemon, 'updateChatGoal').mockResolvedValue(goal);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('shows only checked evidence as checked and keeps the owner decision and ordered timeline separate', async () => {
  vi.mocked(daemon.listWorkflows).mockResolvedValue([flow]);
  render(<ChatWorkflows agent={agent} session={session} online />);
  const panel = within(
    await screen.findByRole('region', { name: 'Goal progress' }),
  );
  expect(panel.getByText('Choose a supplier')).toBeVisible();
  expect(panel.getByText('Check totals')).toBeVisible();
  expect(panel.getByText('Who acts next').parentElement).toHaveTextContent(
    'You',
  );
  expect(panel.getByText('Confirm delivery')).toBeVisible();
  expect(panel.getByText('Open decisions').parentElement).toHaveTextContent(
    'Approve costs',
  );
  const checked = panel.getByText('Checked results').parentElement;
  expect(checked).toHaveTextContent('Verified <script>');
  expect(checked).not.toHaveTextContent('Unchecked');
  fireEvent.click(panel.getByText('Timeline (3)'));
  expect(panel.getByText('2 more events omitted')).toBeVisible();
  const events = panel
    .getByText('Timeline (3)')
    .parentElement!.querySelectorAll('ol li');
  ['Read draft', 'Read receipt', 'Approve costs'].forEach((label, index) =>
    expect(events[index]).toHaveTextContent(label),
  );
  expect(document.querySelector('script')).toBeNull();
  expect(daemon.goalActivity).not.toHaveBeenCalled();
  expect(
    screen.getByRole('button', { name: 'Approve checkpoint' }),
  ).toBeEnabled();
});

it('discards stale chat, clear, and pre-disconnect reads and hides empty data', async () => {
  const old = deferred<typeof result>();
  vi.mocked(daemon.chatGoals)
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(result)
    .mockResolvedValueOnce(result)
    .mockResolvedValue({ clearGeneration: 4, goals: [] });
  const view = render(<ChatWorkflows agent={agent} session={session} online />);
  const next = { ...session, id: 'another' };
  view.rerender(<ChatWorkflows agent={agent} session={next} online />);
  expect(await screen.findByText('Choose a supplier')).toBeVisible();
  const cleared = { ...next, clearGeneration: 4 };
  view.rerender(<ChatWorkflows agent={agent} session={cleared} online />);
  await act(async () => {});
  expect(screen.queryByText('Choose a supplier')).toBeNull();
  view.rerender(
    <ChatWorkflows agent={agent} session={cleared} online={false} />,
  );
  expect(daemon.chatGoals).toHaveBeenCalledTimes(3);
  view.rerender(<ChatWorkflows agent={agent} session={cleared} online />);
  await act(async () => old.resolve(result));
  expect(daemon.chatGoals).toHaveBeenCalledTimes(4);
  expect(vi.mocked(daemon.chatGoals).mock.calls[0][2]?.signal?.aborted).toBe(
    true,
  );
  expect(view.container).toBeEmptyDOMElement();
});

it.each(['job', 'workflow'] as const)(
  'links an explicitly selected %s only at its observed revision',
  async (kind) => {
    vi.mocked(daemon.listWorkflows).mockResolvedValue([flow]);
    vi.mocked(daemon.agentJobs).mockResolvedValue([
      job,
      { ...job, id: 'other', agentId: 'other-agent', title: 'Private' },
      {
        ...job,
        id: 'internal',
        title: 'Internal step',
        workflow: { workflowId: 'f1', stepId: 's', stepIndex: 0, attempt: 1 },
      },
    ]);
    render(<ChatWorkflows agent={agent} session={session} online />);
    fireEvent.change(await screen.findByLabelText('Work to link'), {
      target: { value: kind },
    });
    const target = kind === 'job' ? job : flow;
    fireEvent.change(await screen.findByLabelText('Existing work'), {
      target: { value: target.id },
    });
    expect(
      screen.queryByRole('option', { name: /Private|Internal step/ }),
    ).toBeNull();
    expect(daemon.updateChatGoal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: `Link ${kind}` }));
    expect(daemon.updateChatGoal).toHaveBeenCalledWith(
      agent.id,
      session.id,
      goal.id,
      {
        clearGeneration: 3,
        expectedRevision: 8,
        link: { kind, id: target.id, revision: target.revision },
      },
    );
    await waitFor(() => expect(daemon.chatGoals).toHaveBeenCalledTimes(2));
  },
);

it('drops the inspected work revision after a conflict and never automatically resubmits', async () => {
  vi.mocked(daemon.updateChatGoal).mockRejectedValueOnce(
    new Error('Stale revision'),
  );
  vi.mocked(daemon.agentJobs)
    .mockResolvedValueOnce([job])
    .mockResolvedValue([{ ...job, revision: 6 }]);
  render(<ChatWorkflows agent={agent} session={session} online />);
  fireEvent.change(await screen.findByLabelText('Work to link'), {
    target: { value: 'job' },
  });
  fireEvent.change(await screen.findByLabelText('Existing work'), {
    target: { value: job.id },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Link job' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Could not confirm the change',
  );
  expect(screen.queryByLabelText('Existing work')).toBeNull();
  expect(daemon.updateChatGoal).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText('Work to link'), {
    target: { value: 'job' },
  });
  fireEvent.change(await screen.findByLabelText('Existing work'), {
    target: { value: job.id },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Link job' }));
  await waitFor(() =>
    expect(daemon.updateChatGoal).toHaveBeenLastCalledWith(
      agent.id,
      session.id,
      goal.id,
      {
        clearGeneration: 3,
        expectedRevision: 8,
        link: { kind: 'job', id: job.id, revision: 6 },
      },
    ),
  );
});

it('resumes the selected waiting tracker only, then reads back the new state', async () => {
  const legacy = {
    ...goal,
    id: 'old',
    objective: 'Legacy',
    progress: { ...goal.progress!, originalRequest: null },
  };
  vi.mocked(daemon.chatGoals)
    .mockResolvedValueOnce({ ...result, goals: [goal, legacy] })
    .mockResolvedValue({
      ...result,
      goals: [{ ...legacy, status: 'foreground' }],
    });
  render(<ChatWorkflows agent={agent} session={session} online />);
  fireEvent.change(await screen.findByLabelText('Chat goal'), {
    target: { value: 'old' },
  });
  expect(screen.getByText('Unavailable for this goal')).toBeVisible();
  expect(screen.getByText(/Changes the tracker only/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Resume goal' }));
  expect(daemon.updateChatGoal).toHaveBeenCalledWith(
    agent.id,
    session.id,
    'old',
    {
      clearGeneration: 3,
      expectedRevision: 8,
      status: 'foreground',
    },
  );
  expect(await screen.findByText(/In focus/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Resume goal' })).toBeNull();
});

it('leaves a different foreground goal alone when viewing a waiting goal', async () => {
  vi.mocked(daemon.chatGoals).mockResolvedValue({
    ...result,
    goals: [
      goal,
      {
        ...goal,
        id: 'other',
        objective: 'Draft a brief',
        status: 'foreground',
      },
    ],
  });
  render(<ChatWorkflows agent={agent} session={session} online />);
  const select = await screen.findByLabelText('Chat goal');
  expect(select).toHaveValue('other');
  fireEvent.change(select, { target: { value: goal.id } });
  expect(screen.getByRole('button', { name: 'Resume goal' })).toBeDisabled();
  expect(screen.getByText(/currently in focus/)).toBeVisible();
  expect(daemon.updateChatGoal).not.toHaveBeenCalled();
});

it('moves only the focused tracker to waiting before resuming another goal', async () => {
  const focused: ChatGoal = {
    ...goal,
    id: 'current',
    objective: 'Draft a brief',
    status: 'foreground',
  };
  vi.mocked(daemon.chatGoals)
    .mockResolvedValueOnce({ ...result, goals: [focused, goal] })
    .mockResolvedValue({
      ...result,
      goals: [{ ...focused, status: 'waiting', revision: 9 }, goal],
    });
  render(<ChatWorkflows agent={agent} session={session} online />);
  expect(
    await screen.findByText(
      /won’t start or pause jobs, workflows or schedules/,
    ),
  ).toHaveTextContent(
    'Any check saved for this goal revision becomes invalid.',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Move to waiting' }));
  expect(daemon.updateChatGoal).toHaveBeenCalledWith(
    agent.id,
    session.id,
    focused.id,
    {
      clearGeneration: 3,
      expectedRevision: 8,
      status: 'waiting',
    },
  );
  await screen.findByRole('button', { name: 'Resume goal' });
  fireEvent.change(screen.getByLabelText('Chat goal'), {
    target: { value: goal.id },
  });
  expect(screen.getByRole('button', { name: 'Resume goal' })).toBeEnabled();
  expect(daemon.updateChatGoal).toHaveBeenCalledTimes(1);
});

function linkedWorkflow(status: 'running' | 'completed'): typeof result {
  return {
    ...result,
    goals: [
      {
        ...goal,
        progress: {
          ...goal.progress!,
          links: [{ kind: 'workflow', id: flow.id }],
          currentStep: status === 'running' ? 'Preparing order' : 'Order ready',
          timeline: [
            {
              ...goal.progress!.timeline[1],
              kind: 'workflow',
              workflowId: flow.id,
              status,
            },
          ],
        },
      },
    ],
  };
}

it('updates chat progress without messages and stops polling as soon as linked work settles', async () => {
  vi.useFakeTimers();
  const pending = deferred<typeof result>();
  vi.mocked(daemon.chatGoals)
    .mockResolvedValueOnce(linkedWorkflow('running'))
    .mockReturnValueOnce(pending.promise);
  render(<ChatWorkflows agent={agent} session={session} online />);
  await act(async () => {});
  expect(screen.getByText('Preparing order')).toBeVisible();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(daemon.chatGoals).toHaveBeenCalledTimes(2);
  await act(async () => pending.resolve(linkedWorkflow('completed')));
  expect(screen.getByText('Order ready')).toBeVisible();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(daemon.chatGoals).toHaveBeenCalledTimes(2);
});

it('aborts a pending goal refresh on disconnect and ignores its late result after reconnect', async () => {
  vi.useFakeTimers();
  const late = deferred<typeof result>();
  vi.mocked(daemon.chatGoals)
    .mockResolvedValueOnce(linkedWorkflow('running'))
    .mockReturnValueOnce(late.promise);
  const view = render(<ChatWorkflows agent={agent} session={session} online />);
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  view.rerender(
    <ChatWorkflows agent={agent} session={session} online={false} />,
  );
  expect(vi.mocked(daemon.chatGoals).mock.calls[1][2]?.signal?.aborted).toBe(
    true,
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(daemon.chatGoals).toHaveBeenCalledTimes(2);
  view.rerender(<ChatWorkflows agent={agent} session={session} online />);
  await act(async () => late.resolve(linkedWorkflow('running')));
  expect(screen.getByText('Check totals')).toBeVisible();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(daemon.chatGoals).toHaveBeenCalledTimes(3);
});

it.each(['Runs', 'Workflows'] as const)(
  'reads linked progress once per %s list and ignores unrelated records',
  async (section) => {
    vi.mocked(daemon.agentJobs).mockResolvedValue([job, { ...job, id: 'j2' }]);
    vi.mocked(daemon.listWorkflows).mockResolvedValue([
      flow,
      { ...flow, id: 'f2' },
    ]);
    const linked = {
      ...goal,
      progress: {
        ...goal.progress!,
        links: [{ kind: 'workflow' as const, id: flow.id }],
        timeline: [{ ...goal.progress!.timeline[0], jobId: job.id }],
      },
    };
    vi.mocked(daemon.goalActivity).mockResolvedValue({
      goals: [{ sessionId: session.id, clearGeneration: 3, goal: linked }],
    });
    const surface = (online: boolean) =>
      section === 'Runs' ? (
        <AgentRunsView agentId={agent.id} online={online} />
      ) : (
        <WorkspaceWorkflows agents={[agent]} online={online} />
      );
    const view = render(surface(false));
    expect(daemon.goalActivity).not.toHaveBeenCalled();
    view.rerender(surface(true));
    const title = await screen.findByText('Compare quotes');
    if (!title.closest('details')!.open) fireEvent.click(title);
    expect(screen.getByText('Choose a supplier')).toBeVisible();
    expect(daemon.goalActivity).toHaveBeenCalledTimes(1);
    expect(daemon.chatGoals).not.toHaveBeenCalled();
    // Workflows check by themselves; runs also have a button.
    if (section === 'Workflows') return;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh runs' }));
    await waitFor(() => expect(daemon.goalActivity).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Choose a supplier')).toBeVisible();
  },
);

it('cannot restore progress from the previous agent after a late activity read', async () => {
  const other = { ...agent, id: 'other', name: 'Other' };
  const late = deferred<Awaited<ReturnType<typeof daemon.goalActivity>>>();
  vi.mocked(daemon.goalActivity).mockReturnValueOnce(late.promise);
  vi.mocked(daemon.agentJobs).mockImplementation(async (agentId) => [
    { ...job, agentId },
  ]);
  const view = render(<AgentRunsView agentId={agent.id} online />);
  await waitFor(() => expect(daemon.goalActivity).toHaveBeenCalledTimes(1));
  view.rerender(<AgentRunsView agentId={other.id} online />);
  await waitFor(() => expect(daemon.goalActivity).toHaveBeenCalledTimes(2));
  const linked = {
    ...goal,
    progress: {
      ...goal.progress!,
      links: [{ kind: 'job' as const, id: job.id }],
    },
  };
  await act(async () =>
    late.resolve({
      goals: [{ sessionId: session.id, clearGeneration: 3, goal: linked }],
    }),
  );
  expect(vi.mocked(daemon.goalActivity).mock.calls[0][1]?.signal?.aborted).toBe(
    true,
  );
  expect(screen.queryByText('Compare quotes')).toBeNull();
});
