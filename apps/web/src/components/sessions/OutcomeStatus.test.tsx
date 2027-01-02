import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { RunOutcome } from '@animaos/sdk';
import { daemon } from '../../lib/daemon-api';
import { runFixture } from '../../test/live';
import { sessionFixture } from '../../test/sessions';
import { ChatGoals } from './ChatGoals';
import { OutcomeStatus } from './OutcomeStatus';

const outcome: RunOutcome = {
  definition: {
    criteria: [{ id: 'result', kind: 'response_text', contains: 'Ready' }],
    acceptance: 'owner_required',
  },
  revision: 3,
  rootRunId: 'root',
  taskSha256: 'a'.repeat(64),
  sourceSha256: 'b'.repeat(64),
  modelSha256: 'c'.repeat(64),
  workspaceSha256: 'd'.repeat(64),
  consumedCorrections: 1,
  status: 'awaiting_owner',
  reportSha256: 'e'.repeat(64),
  repairPaths: [],
  iterations: [
    {
      ordinal: 1,
      bindingSha256: 'f'.repeat(64),
      semanticSha256: '3'.repeat(64),
      replySha256: '1'.repeat(64),
      observations: [
        {
          criterionId: 'result',
          verdict: 'met',
          detail: 'Required text found.',
          subjectSha256: '2'.repeat(64),
        },
      ],
    },
  ],
};
const accepted: RunOutcome = {
  ...outcome,
  revision: 4,
  status: 'accepted',
  acceptedReportSha256: outcome.reportSha256,
};
afterEach(() => vi.restoreAllMocks());

it('renders nothing for ordinary runs and keeps criteria met distinct from acceptance', () => {
  const { rerender } = render(<OutcomeStatus run={runFixture('ordinary')} />);
  expect(screen.queryByText(/Success criteria/)).toBeNull();
  rerender(
    <OutcomeStatus
      run={runFixture('checked', {
        outcome: {
          ...outcome,
          status: 'criteria_met',
          definition: { ...outcome.definition, acceptance: 'report_only' },
        },
      })}
    />,
  );
  expect(screen.getByText('Success criteria met')).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Accept this report' }),
  ).toBeNull();
});

it('keeps archived evidence visible without granting acceptance or rerunning checks', () => {
  const get = vi.spyOn(daemon.outcomes, 'get');
  const accept = vi.spyOn(daemon.outcomes, 'accept');
  const saved: RunOutcome = {
    ...outcome,
    definition: {
      ...outcome.definition,
      criteria: [
        {
          id: 'result',
          kind: 'document',
          path: 'saved.docx',
          check: 'complete_rendering',
        },
      ],
    },
  };
  render(<OutcomeStatus run={runFixture('saved', { outcome: saved })} />);
  fireEvent.click(screen.getByText('Archived report'));
  expect(screen.getByText(/saved\.docx/)).toBeVisible();
  expect(screen.getByText(saved.reportSha256!)).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Accept this report' }),
  ).toBeNull();
  expect(screen.getByRole('button', { name: 'Close task' })).toBeVisible();
  expect(get).not.toHaveBeenCalled();
  expect(accept).not.toHaveBeenCalled();
});

it('shows the exact evidence and accepts only the displayed revision and digest', async () => {
  const accept = vi
    .spyOn(daemon.outcomes, 'accept')
    .mockResolvedValue(accepted);
  render(<OutcomeStatus run={runFixture('checked', { outcome })} />);
  fireEvent.click(screen.getByText('Success criteria need your acceptance'));
  expect(screen.getByText(outcome.reportSha256!)).toBeInTheDocument();
  expect(screen.getByText('Required text found.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Accept this report' }));
  await waitFor(() =>
    expect(
      screen.getByText('Success criteria accepted by you'),
    ).toBeInTheDocument(),
  );
  expect(accept).toHaveBeenCalledWith('agent-main', 'checked', {
    revision: 3,
    reportSha256: outcome.reportSha256,
  });
});

it('refreshes owner goal evidence when the saved report is accepted', async () => {
  const run = runFixture('checked', { outcome });
  const goalWithOutcome = (checked: boolean) => ({
    clearGeneration: 0,
    goals: [
      {
        id: 'visit',
        revision: 1,
        status: 'waiting' as const,
        objective: 'Arrange a visit',
        nextStep: '',
        updatedByRunId: run.id,
        updatedAtMs: 1,
        progress: {
          originalRequest: 'Check the venue',
          currentStep: null,
          actor: null,
          remaining: [],
          links: [],
          omitted: 0,
          timeline: [
            {
              id: `run:${run.id}`,
              kind: 'run' as const,
              actor: 'agent' as const,
              atMs: 1,
              label: checked ? 'Visit confirmed' : 'Review the reply',
              checked,
              status: checked ? 'accepted' : 'awaiting_owner',
              needsDecision: !checked,
            },
          ],
        },
      },
    ],
  });
  vi.spyOn(daemon, 'chatGoals')
    .mockResolvedValueOnce(goalWithOutcome(false))
    .mockResolvedValue(goalWithOutcome(true));
  vi.spyOn(daemon.outcomes, 'accept').mockResolvedValue(accepted);
  render(
    <>
      <ChatGoals session={sessionFixture('visit')} />
      <OutcomeStatus run={run} />
    </>,
  );
  await screen.findByText(/Review the reply · awaiting owner/);
  fireEvent.click(screen.getByText('Success criteria need your acceptance'));
  fireEvent.click(screen.getByRole('button', { name: 'Accept this report' }));
  await waitFor(() =>
    expect(screen.getByText('Checked results').parentElement).toHaveTextContent(
      'Visit confirmed',
    ),
  );
  expect(screen.getByText('Open decisions').parentElement).toHaveTextContent(
    'None recorded',
  );
});

it('does not let a late acceptance replace a newer report and preserves Stop as an outcome', async () => {
  let settle!: (value: RunOutcome) => void;
  vi.spyOn(daemon.outcomes, 'accept').mockReturnValue(
    new Promise((resolve) => {
      settle = resolve;
    }),
  );
  const { rerender } = render(
    <OutcomeStatus run={runFixture('checked', { outcome })} />,
  );
  fireEvent.click(screen.getByText('Success criteria need your acceptance'));
  fireEvent.click(screen.getByRole('button', { name: 'Accept this report' }));
  rerender(
    <OutcomeStatus
      run={runFixture('checked', {
        outcome: { ...outcome, revision: 4, status: 'stopped' },
      })}
    />,
  );
  await act(async () => settle({ ...outcome, status: 'accepted' }));
  expect(screen.getByText('Success criteria stopped')).toBeInTheDocument();
  expect(screen.queryByText('Success criteria accepted by you')).toBeNull();
});

it('does not show a previous run’s accepted result when another run shares the source object', async () => {
  vi.spyOn(daemon.outcomes, 'accept').mockResolvedValue(accepted);
  const { rerender } = render(
    <OutcomeStatus run={runFixture('first', { outcome })} />,
  );
  fireEvent.click(screen.getByText('Success criteria need your acceptance'));
  fireEvent.click(screen.getByRole('button', { name: 'Accept this report' }));
  await screen.findByText('Success criteria accepted by you');
  rerender(<OutcomeStatus run={runFixture('second', { outcome })} />);
  expect(
    screen.getByText('Success criteria need your acceptance'),
  ).toBeInTheDocument();
  expect(screen.queryByText('Success criteria accepted by you')).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Accept this report' }),
  ).toBeEnabled();
});

it('keeps a replacement agent’s report usable and ignores a late failure for the previous agent', async () => {
  let reject!: (error: Error) => void;
  vi.spyOn(daemon.outcomes, 'accept').mockReturnValue(
    new Promise((_resolve, rejectPromise) => {
      reject = rejectPromise;
    }),
  );
  const { rerender } = render(
    <OutcomeStatus run={runFixture('checked', { outcome })} />,
  );
  fireEvent.click(screen.getByText('Success criteria need your acceptance'));
  fireEvent.click(screen.getByRole('button', { name: 'Accept this report' }));
  rerender(
    <OutcomeStatus
      run={runFixture('checked', { agentId: 'agent-other', outcome })}
    />,
  );
  expect(
    screen.getByRole('button', { name: 'Accept this report' }),
  ).toBeEnabled();
  await act(async () => reject(new Error('Old agent report changed')));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(
    screen.getByText('Success criteria need your acceptance'),
  ).toBeInTheDocument();
});

it('keeps stale acceptance errors visible and allows an explicit report refresh', async () => {
  vi.spyOn(daemon.outcomes, 'accept').mockRejectedValue(
    new Error('Report changed'),
  );
  const get = vi
    .spyOn(daemon.outcomes, 'get')
    .mockResolvedValue({ ...outcome, revision: 4, status: 'needs_review' });
  render(<OutcomeStatus run={runFixture('checked', { outcome })} />);
  fireEvent.click(screen.getByText('Success criteria need your acceptance'));
  fireEvent.click(screen.getByRole('button', { name: 'Accept this report' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Refresh the report before trying again.',
  );
  expect(
    screen.getByRole('button', { name: 'Accept this report' }),
  ).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Close task' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh report' }));
  await waitFor(() =>
    expect(
      screen.getByText('Success criteria need review'),
    ).toBeInTheDocument(),
  );
  expect(screen.getByText('Current evidence is unverified.')).toBeVisible();
  expect(screen.getByText('Last check · Passed')).toBeVisible();
  expect(
    screen.queryByRole('button', { name: 'Accept this report' }),
  ).toBeNull();
  expect(get).toHaveBeenCalledWith('agent-main', 'checked');
});

it('keeps unavailable quality evidence inconclusive and disables owner actions offline', () => {
  const get = vi.spyOn(daemon.outcomes, 'get');
  const accept = vi.spyOn(daemon.outcomes, 'accept');
  const quality: RunOutcome = {
    ...outcome,
    status: 'needs_review',
    reportSha256: null,
    definition: {
      criteria: [
        {
          id: 'quality',
          kind: 'quality',
          rubric: 'The summary is clear and complete.',
        },
      ],
      acceptance: 'owner_required',
    },
    iterations: [
      {
        ordinal: 1,
        bindingSha256: 'f'.repeat(64),
        semanticSha256: '3'.repeat(64),
        replySha256: '1'.repeat(64),
        observations: [
          {
            criterionId: 'quality',
            verdict: 'inconclusive',
            detail: 'No independent verifier configured.',
          },
        ],
      },
    ],
  };
  render(
    <OutcomeStatus
      run={runFixture('quality', { outcome: quality })}
      enabled={false}
    />,
  );
  expect(screen.getByText('1 unverified')).toBeVisible();
  fireEvent.click(screen.getByText('Success criteria need review'));
  expect(
    screen.getByText(
      'A quality criterion needs an independent verifier. Text and file identity checks cannot satisfy it.',
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByText('No independent verifier configured.'),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Accept this report' }),
  ).toBeNull();
  expect(screen.getByRole('button', { name: 'Refresh report' })).toBeDisabled();
  expect(get).not.toHaveBeenCalled();
  expect(accept).not.toHaveBeenCalled();
});

it('summarizes the latest check without making requests and compares every attempt by criterion ID', () => {
  const get = vi.spyOn(daemon.outcomes, 'get');
  const first = outcome.iterations[0];
  const file = {
    criterionId: 'file',
    verdict: 'met' as const,
    subjectSha256: 'a'.repeat(64),
    detail: 'File exists.',
  };
  const sources = {
    criterionId: 'sources',
    verdict: 'met' as const,
    detail: 'All selected sources were included.',
  };
  const result = {
    criterionId: 'result',
    verdict: 'not_met' as const,
    detail: 'Missing text.',
  };
  const report = {
    criterionId: 'report',
    verdict: 'met' as const,
    detail: 'File contains the required heading.',
  };
  const checks: RunOutcome = {
    ...outcome,
    status: 'needs_review',
    consumedCorrections: 2,
    definition: {
      criteria: [
        { id: 'file', kind: 'file_exists', path: 'notes.txt' },
        { id: 'sources', kind: 'source_coverage' },
        ...outcome.definition.criteria,
        {
          id: 'report',
          kind: 'file_text',
          path: 'report.md',
          contains: '# Summary',
        },
      ],
    },
    iterations: [
      { ...first, observations: [file, sources, result, report] },
      {
        ...first,
        ordinal: 2,
        observations: [
          sources,
          result,
          report,
          { ...file, subjectSha256: 'b'.repeat(64) },
        ],
      },
      {
        ...first,
        ordinal: 3,
        observations: [
          ...first.observations,
          { ...file, subjectSha256: 'b'.repeat(64) },
          {
            ...sources,
            verdict: 'not_met',
            detail: 'One source was truncated.',
          },
          {
            ...report,
            verdict: 'inconclusive',
            detail: 'File could not be read.',
          },
        ],
      },
    ],
  };
  render(<OutcomeStatus run={runFixture('checked', { outcome: checks })} />);
  expect(
    screen.getByText('Last check · 2 passed · 1 not met · 1 unverified'),
  ).toBeVisible();
  expect(screen.getByText(/4 changed/)).toBeVisible();
  fireEvent.click(screen.getByText('Archived report'));
  const rows = within(
    screen.getByRole('list', { name: 'Success criteria' }),
  ).getAllByRole('listitem');
  expect(rows[0]).toHaveTextContent('notes.txt exists');
  expect(rows[0]).toHaveTextContent('Check 2 · Evidence changed');
  expect(rows[0]).not.toHaveTextContent('Check 3');
  expect(rows[1]).toHaveTextContent(
    'The model’s context includes every selected source in full',
  );
  expect(rows[1]).toHaveTextContent('Check 3 · Not met (previously passed)');
  expect(rows[1]).toHaveTextContent('One source was truncated.');
  expect(rows[2]).toHaveTextContent('Check 3 · Passed (previously not met)');
  expect(rows[2]).toHaveTextContent('Required text found.');
  expect(rows[3]).toHaveTextContent('Unverified');
  expect(rows[3]).toHaveTextContent('File could not be read.');
  expect(get).not.toHaveBeenCalled();
});

it('keeps unchecked and stopped tasks separate from successful reports', () => {
  const { rerender } = render(
    <OutcomeStatus
      run={runFixture('checked', {
        outcome: {
          ...outcome,
          status: 'pending',
          reportSha256: null,
          iterations: [],
          consumedCorrections: 0,
        },
      })}
    />,
  );
  expect(screen.getByText('1 unverified')).toBeVisible();
  fireEvent.click(screen.getByText('Success criteria pending'));
  expect(screen.getByText('No check recorded yet.')).toBeVisible();
  rerender(
    <OutcomeStatus
      run={runFixture('checked', {
        outcome: { ...outcome, status: 'stopped' },
      })}
    />,
  );
  expect(screen.getByText('Last check · 1 passed')).toBeVisible();
  expect(
    screen.queryByRole('button', { name: 'Accept this report' }),
  ).toBeNull();
  expect(screen.queryByRole('button', { name: 'Close task' })).toBeNull();
});

it('keeps one action in flight across equivalent snapshots and rejects a mismatched acceptance', async () => {
  let settle!: (value: RunOutcome) => void;
  const accept = vi.spyOn(daemon.outcomes, 'accept').mockReturnValue(
    new Promise((resolve) => {
      settle = resolve;
    }),
  );
  const { rerender } = render(
    <OutcomeStatus run={runFixture('checked', { outcome })} />,
  );
  fireEvent.click(screen.getByText('Success criteria need your acceptance'));
  const button = screen.getByRole('button', { name: 'Accept this report' });
  fireEvent.click(button);
  rerender(
    <OutcomeStatus run={runFixture('checked', { outcome: { ...outcome } })} />,
  );
  expect(button).toBeDisabled();
  fireEvent.click(button);
  expect(accept).toHaveBeenCalledTimes(1);
  await act(async () =>
    settle({ ...accepted, acceptedReportSha256: '9'.repeat(64) }),
  );
  expect(screen.getByRole('alert')).toHaveTextContent('Refresh the report');
  expect(screen.queryByText('Success criteria accepted by you')).toBeNull();
});

it('closes the displayed revision once and rejects a refresh older than that result', async () => {
  const close = vi
    .spyOn(daemon.outcomes, 'close')
    .mockResolvedValue({ ...outcome, revision: 4, status: 'stopped' });
  vi.spyOn(daemon.outcomes, 'get').mockResolvedValue(outcome);
  render(<OutcomeStatus run={runFixture('checked', { outcome })} />);
  fireEvent.click(screen.getByText('Success criteria need your acceptance'));
  fireEvent.click(screen.getByRole('button', { name: 'Close task' }));
  expect(await screen.findByText('Success criteria stopped')).toBeVisible();
  expect(close).toHaveBeenCalledWith('agent-main', 'checked', { revision: 3 });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh report' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'could not be refreshed',
  );
  expect(screen.getByText('Success criteria stopped')).toBeVisible();
});
