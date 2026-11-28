import { useEffect, useId, useState, type FormEvent } from 'react';
import type {
  AgentSummary,
  SkillDraft,
  SkillEvaluationReport,
  SkillEvaluationSuiteRecord,
  SkillEvaluationTrial,
} from '@animaos/sdk';

import { daemon } from '../../lib/daemon-api';
import { revealInvisible } from '../../lib/skills';

const STATUS: Record<SkillEvaluationReport['status'], string> = {
  running: 'Comparing versions…',
  passed: 'The comparison met the saved suite criteria.',
  failed: 'The comparison did not meet the saved suite criteria.',
  inconclusive: 'The comparison was inconclusive.',
  interrupted: 'The comparison was interrupted.',
  stale: 'The saved result is out of date.',
};

function SaveExample({
  draft,
  onSaved,
}: {
  draft: SkillDraft;
  onSaved: (suite: SkillEvaluationSuiteRecord) => void;
}) {
  const proposer = draft.proposedBy?.agentId;
  const [agents, setAgents] = useState<AgentSummary[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (proposer) return;
    let cancelled = false;
    daemon.listAgentSummaries().then(
      (items) => {
        if (!cancelled) setAgents(items);
      },
      () => {
        if (!cancelled)
          setError('Could not load companions for the comparison.');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [proposer]);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const prompt = String(data.get('prompt') ?? '');
    const expected = String(data.get('expected') ?? '');
    const agentId = proposer ?? String(data.get('agent') ?? '');
    if (!agentId || !prompt.trim()) return;
    setError(null);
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
      setError(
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
  const [suite, setSuite] = useState<SkillEvaluationSuiteRecord | null>(null);
  const [report, setReport] = useState<SkillEvaluationReport | null>(null);
  const [example, setExample] = useState('');
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loadedAttempt, setLoadedAttempt] = useState(-1);
  const loaded = loadedAttempt === attempt;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    Promise.all([
      daemon.skillEvaluationSuite(draft.slug),
      daemon.skillDraftComparison(draft.id),
    ])
      .then(([savedSuite, savedReport]) => {
        if (cancelled) return;
        setSuite(savedSuite);
        setReport(savedReport);
        setExample(savedSuite?.suite.fixtures[0]?.id ?? '');
        setLoadedAttempt(attempt);
      })
      .catch(() => {
        if (!cancelled)
          setError('Could not load the saved examples and comparison.');
      });
    return () => {
      cancelled = true;
    };
  }, [open, draft.slug, draft.id, attempt]);

  const reportStatus = report?.status;
  useEffect(() => {
    if (!open || !loaded || reportStatus !== 'running' || error) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await daemon.skillDraftComparison(draft.id, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setReport(result);
        if (result?.status === 'running') timer = setTimeout(poll, 1000);
      } catch {
        if (!controller.signal.aborted)
          setError('Could not refresh the comparison.');
      }
    };
    timer = setTimeout(poll, 1000);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, loaded, draft.id, reportStatus, error]);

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
    setError(null);
    try {
      setReport(await daemon.compareSkillDraft(draft.id));
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not start the comparison.',
      );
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
                setError(null);
                setAttempt((previous) => previous + 1);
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
                setSuite(saved);
                setExample(saved.suite.fixtures[0].id);
              }}
            />
          )}
          {loaded && fixture && suite && (
            <>
              <label htmlFor={exampleId}>Saved example</label>{' '}
              <select
                id={exampleId}
                value={example}
                onChange={(event) => setExample(event.target.value)}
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
