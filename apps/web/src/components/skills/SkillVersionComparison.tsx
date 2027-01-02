import { useCallback, useId, useState, type FormEvent } from 'react';
import type {
  AgentSummary,
  SkillDraft,
  SkillEvaluationReport,
  SkillEvaluationSuiteRecord,
  SkillEvaluationTrial,
} from '@animaos/sdk';

import { useResource } from '../../hooks/useResource';
import { daemon } from '../../lib/daemon-api';
import type { ResourceState } from '../../lib/resource';
import { revealInvisible } from '../../lib/skills';

const STATUS: Record<SkillEvaluationReport['status'], string> = {
  running: 'Comparing versions…',
  passed: 'The comparison met the saved suite criteria.',
  failed: 'The comparison did not meet the saved suite criteria.',
  inconclusive: 'The comparison was inconclusive.',
  interrupted: 'The comparison was interrupted.',
  stale: 'The saved result is out of date.',
};

interface Comparison {
  suite: SkillEvaluationSuiteRecord | null;
  report: SkillEvaluationReport | null;
}

const readAgents = () => daemon.listAgentSummaries();

const whileRunning = ({ data, error }: ResourceState<Comparison>) =>
  error === undefined && data?.report?.status === 'running' ? 1000 : null;

function SaveExample({
  draft,
  onSaved,
}: {
  draft: SkillDraft;
  onSaved: (suite: SkillEvaluationSuiteRecord) => void;
}) {
  const proposer = draft.proposedBy?.agentId;
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const { data: agents = null, error: unread } = useResource<AgentSummary[]>(
    proposer ? null : readAgents,
  );
  const error =
    saveError ??
    (unread === undefined
      ? null
      : 'Could not load companions for the comparison.');

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const prompt = String(data.get('prompt') ?? '');
    const expected = String(data.get('expected') ?? '');
    const agentId = proposer ?? String(data.get('agent') ?? '');
    if (!agentId || !prompt.trim()) return;
    setSaveError(null);
    setSaving(true);
    try {
      onSaved(
        await daemon.saveSkillComparisonExample(draft.slug, {
          enforced: false,
          agentId,
          fixtures: [
            {
              id: 'Saved example',
              heldout: false,
              required: true,
              prompt,
              oracle: { kind: 'exactText', expected },
            },
          ],
          minImprovement: 0,
          trialsPerFixture: 1,
          maxOutputTokens: 1024,
          trialTimeoutMs: 15_000,
        }),
      );
    } catch (cause) {
      setSaveError(
        cause instanceof Error ? cause.message : 'Could not save the example.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="skill-comparison" onSubmit={(event) => void save(event)}>
      <p>
        Save a prompt and the exact response you expect to reuse this example
        with future drafts.
      </p>
      {!proposer && (
        <label className="skill-field">
          Companion model
          <select name="agent" required>
            <option value="">
              {agents === null
                ? 'Loading companions…'
                : agents.length
                  ? 'Choose a companion'
                  : 'No companions available'}
            </option>
            {agents?.map(({ state }) => (
              <option key={state.id} value={state.id}>
                {state.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="skill-field">
        Example prompt
        <textarea name="prompt" required maxLength={8192} rows={3} />
      </label>
      <label className="skill-field">
        Expected exact response
        <textarea name="expected" maxLength={16384} rows={3} />
      </label>
      {error && <p role="alert">{revealInvisible(error).text}</p>}
      <button
        className="studio-tool-button"
        type="submit"
        disabled={saving || (!proposer && !agents?.length)}
      >
        {saving ? 'Saving example…' : 'Save example'}
      </button>
    </form>
  );
}

function TrialResponse({
  trial,
  expected,
}: {
  trial: SkillEvaluationTrial | undefined;
  expected?: string;
}) {
  return (
    <>
      {trial?.error && <p>{revealInvisible(trial.error).text}</p>}
      {trial?.response != null ? (
        <pre className="skill-body">
          {revealInvisible(trial.response).text || '(Empty response)'}
        </pre>
      ) : (
        <p>No response recorded.</p>
      )}
      {expected !== undefined && trial?.response != null && !trial.error && (
        <p>
          {trial.response === expected
            ? 'Matches expected response'
            : 'Differs from expected response'}
        </p>
      )}
    </>
  );
}

export function SkillVersionComparison({ draft }: { draft: SkillDraft }) {
  const exampleId = useId();
  const [chosen, setChosen] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const load = useCallback(
    async (
      signal: AbortSignal,
      current: () => Comparison | undefined,
    ): Promise<Comparison> => {
      const known = current();
      if (known?.report?.status === 'running') {
        const report = await daemon
          .skillDraftComparison(draft.id, { signal })
          .catch(() => {
            throw new Error('Could not refresh the comparison.');
          });
        return { suite: current()?.suite ?? null, report };
      }
      const [suite, report] = await Promise.all([
        daemon.skillEvaluationSuite(draft.slug),
        daemon.skillDraftComparison(draft.id),
      ]).catch(() => {
        throw new Error('Could not load the saved examples and comparison.');
      });
      return { suite, report };
    },
    [draft.slug, draft.id],
  );
  const {
    data,
    error: failure,
    refresh,
    restart,
    setData,
    setError,
  } = useResource(load, { enabled: open, nextRead: whileRunning });
  const loaded = data !== undefined;
  const suite = data?.suite ?? null;
  const report = data?.report ?? null;
  const reportStatus = report?.status;
  const example = chosen ?? suite?.suite.fixtures[0]?.id ?? '';
  const error =
    failure === undefined
      ? null
      : failure instanceof Error
        ? failure.message
        : 'Could not start the comparison.';

  if (!draft.currentHash && !draft.baseHash) return null;
  const versionsAvailable = Boolean(
    draft.currentHash && !draft.stale && !draft.problem,
  );
  const fixture = suite?.suite.fixtures.find((item) => item.id === example);
  const matchingReport =
    report &&
    suite &&
    loaded &&
    versionsAvailable &&
    report.identity.suiteRevision === suite.revision &&
    report.identity.baselineHash === draft.currentHash &&
    report.status !== 'stale'
      ? report
      : null;
  const trials =
    matchingReport?.trials.filter((trial) => trial.fixtureId === example) ?? [];
  const repetitions = [
    ...new Set(trials.map((trial) => trial.repetition)),
  ].sort((a, b) => a - b);

  const compare = async () => {
    setPending(true);
    setError(undefined);
    try {
      const next = await daemon.compareSkillDraft(draft.id);
      setData((known) => known && { ...known, report: next });
      if (next.status === 'running') void refresh();
    } catch (cause) {
      setError(cause ?? null);
    } finally {
      setPending(false);
    }
  };

  return (
    <details
      className="skill-draft-steps"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Compare versions on saved examples</summary>
      {open && (
        <div className="skill-comparison">
          {error && <p role="alert">{revealInvisible(error).text}</p>}
          {error && (
            <button
              type="button"
              className="studio-tool-button"
              onClick={() => {
                setChosen(null);
                void restart();
              }}
            >
              Refresh comparison
            </button>
          )}
          {!loaded && !error && <p role="status">Loading saved examples…</p>}
          {!versionsAvailable && (
            <p>
              The approved version for this draft is unavailable. Review a fresh
              draft to compare both versions.
            </p>
          )}
          {loaded && !suite && versionsAvailable && (
            <SaveExample
              draft={draft}
              onSaved={(saved) => {
                setData((known) => known && { ...known, suite: saved });
                setChosen(null);
              }}
            />
          )}
          {loaded && fixture && suite && (
            <>
              <label htmlFor={exampleId}>Saved example</label>{' '}
              <select
                id={exampleId}
                value={example}
                onChange={(event) => setChosen(event.target.value)}
              >
                {suite.suite.fixtures.map((item) => (
                  <option key={item.id} value={item.id}>
                    {revealInvisible(item.id).text}
                  </option>
                ))}
              </select>
              <p>Prompt sent to both versions</p>
              <pre className="skill-body">
                {revealInvisible(fixture.prompt).text}
              </pre>
              <p>
                {fixture.oracle.kind === 'exactText'
                  ? 'Expected exact response'
                  : 'Expected JSON value'}
              </p>
              <pre className="skill-body">
                {revealInvisible(fixture.oracle.expected).text ||
                  '(Empty response)'}
              </pre>
              <p>
                Compare runs every saved example using the same model, without
                tools. It can use model credits.
              </p>
              <button
                type="button"
                className="studio-tool-button"
                disabled={
                  !versionsAvailable || pending || reportStatus === 'running'
                }
                onClick={() => void compare()}
              >
                {pending
                  ? 'Starting comparison…'
                  : 'Compare approved version and draft'}
              </button>
            </>
          )}
          {loaded && report && (
            <p role="status">
              {STATUS[matchingReport ? report.status : 'stale']}
            </p>
          )}
          {matchingReport && (
            <>
              <p>
                Model <code>{revealInvisible(matchingReport.model).text}</code>
              </p>
              <p>
                Approved package{' '}
                <code>
                  {matchingReport.identity.baselineHash?.slice(0, 12)}
                </code>{' '}
                · Draft package{' '}
                <code>
                  {matchingReport.identity.candidateHash.slice(0, 12)}
                </code>
              </p>
              {matchingReport.error && (
                <p>{revealInvisible(matchingReport.error).text}</p>
              )}
              {fixture && (
                <table className="skill-comparison-results">
                  <caption>
                    Responses for {revealInvisible(example).text}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Trial</th>
                      <th scope="col">Approved version</th>
                      <th scope="col">Draft version</th>
                    </tr>
                  </thead>
                  <tbody>
                    {repetitions.map((repetition) => (
                      <tr key={repetition}>
                        <th scope="row">{repetition + 1}</th>
                        <td>
                          <TrialResponse
                            expected={
                              fixture.oracle.kind === 'exactText'
                                ? fixture.oracle.expected
                                : undefined
                            }
                            trial={trials.find(
                              (trial) =>
                                trial.repetition === repetition &&
                                trial.variant === 'baseline',
                            )}
                          />
                        </td>
                        <td>
                          <TrialResponse
                            expected={
                              fixture.oracle.kind === 'exactText'
                                ? fixture.oracle.expected
                                : undefined
                            }
                            trial={trials.find(
                              (trial) =>
                                trial.repetition === repetition &&
                                trial.variant === 'candidate',
                            )}
                          />
                        </td>
                      </tr>
                    ))}
                    {repetitions.length === 0 && (
                      <tr>
                        <td colSpan={3}>
                          No responses recorded for this example yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              )}
            </>
          )}
        </div>
      )}
    </details>
  );
}
