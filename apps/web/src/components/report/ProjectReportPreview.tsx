import { useEffect, useRef, useState } from 'react';

import { useLatest } from '../../hooks/useLatest';
import { useProjects } from '../../hooks/useProjects';
import { daemon, type TelegramConnector } from '../../lib/daemon-api';
import { buildWeeklyReport, REPORT_DAYS } from '../../lib/weekly-report';

const RUN_LIMIT = 50;

function localDate(now: Date): string {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
}

export function ProjectReportPreview({
  agentId,
  connectors,
}: {
  agentId: string;
  connectors: readonly TelegramConnector[];
}) {
  const [projectId, setProjectId] = useState('');
  const projects = useProjects(agentId, projectId || null);
  const [sources, setSources] = useState<readonly string[]>([]);
  const [today] = useState(() => localDate(new Date()));
  const [date, setDate] = useState(today);
  const [destination, setDestination] = useState('');
  const [preview, setPreview] = useState<{
    scope: string;
    report?: ReturnType<typeof buildWeeklyReport>;
    incomplete?: boolean;
    error?: boolean;
  } | null>(null);
  const control = useRef<AbortController | null>(null);
  useEffect(() => () => control.current?.abort(), []);

  const project =
    projects.project?.status === 'active' ? projects.project : null;
  const ownChats = projects.chats.filter(
    (chat) => chat.ownerAgentId === agentId,
  );
  const chosenChats = ownChats.filter((chat) =>
    sources.includes(chat.sessionId),
  );
  const telegram = connectors.filter(
    (connector) =>
      connector.agentId === agentId &&
      connector.enabled &&
      connector.status === 'ready' &&
      connector.approvedChat,
  );
  const destinationLabel = destination
    ? telegram.find((connector) => connector.id === destination)?.approvedChat
    : null;
  const target = destinationLabel
    ? `Telegram · ${destinationLabel.title ?? destinationLabel.username ?? destinationLabel.id}`
    : 'Workspace';
  const scope =
    project && (!destination || destinationLabel)
      ? JSON.stringify([
          agentId,
          project.id,
          project.revision,
          project.accessEpoch,
          chosenChats.map((chat) => [
            chat.sessionId,
            chat.projectBindingRevision,
          ]),
          date,
          destination,
          target,
        ])
      : null;
  const latestScope = useLatest(scope);
  const result = scope && preview?.scope === scope ? preview : null;

  const readPreview = async () => {
    if (!scope || !date || chosenChats.length === 0) return;
    control.current?.abort();
    const request = new AbortController();
    control.current = request;
    setPreview({ scope });
    const end = new Date(`${date}T00:00:00`);
    const start = new Date(end);
    start.setDate(start.getDate() - (REPORT_DAYS - 1));
    end.setDate(end.getDate() + 1);
    const from = start.getTime();
    const to = end.getTime();
    const isCurrent = () =>
      !request.signal.aborted && latestScope.current === scope;

    try {
      const pages = await Promise.all(
        chosenChats.map((chat) =>
          daemon.sessionRuns(agentId, chat.sessionId, {
            limit: RUN_LIMIT,
            signal: request.signal,
          }),
        ),
      );
      if (isCurrent())
        setPreview({
          scope,
          report: buildWeeklyReport({
            from,
            to,
            runs: pages.flat(),
            usage: null,
            memories: [],
          }),
          incomplete: pages.some(
            (runs) =>
              runs.length >= RUN_LIMIT &&
              runs.every(
                (run) => (run.finishedAtMs ?? run.createdAtMs) >= from,
              ),
          ),
        });
    } catch {
      if (isCurrent()) setPreview({ scope, error: true });
    }
  };

  return (
    <form
      className="agent-work-form px-6 pb-6"
      onSubmit={(event) => {
        event.preventDefault();
        void readPreview();
      }}
    >
      <label className="agent-work-field">
        Project
        <select
          value={projectId}
          onChange={(event) => {
            setProjectId(event.target.value);
            setSources([]);
          }}
        >
          <option value="">Choose a project</option>
          {projects.projects
            .filter((entry) => entry.status === 'active')
            .map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.title}
              </option>
            ))}
        </select>
      </label>
      {projects.error && <p role="alert">Could not read the project.</p>}
      {projectId && projects.loading && (
        <p role="status">Reading project chats.</p>
      )}
      {projectId && !projects.live && !projects.loading && (
        <p role="status">Project preview requires a live connection.</p>
      )}
      {project && (
        <fieldset>
          <legend>Source chats</legend>
          {ownChats.length === 0 && (
            <p>No project chats owned by this agent on this page.</p>
          )}
          {ownChats.map((chat) => (
            <label className="agent-work-field" key={chat.sessionId}>
              <span>
                <input
                  type="checkbox"
                  checked={sources.includes(chat.sessionId)}
                  onChange={(event) => {
                    setSources(
                      event.target.checked
                        ? [...sources, chat.sessionId]
                        : sources.filter((source) => source !== chat.sessionId),
                    );
                  }}
                />{' '}
                {chat.title}
              </span>
            </label>
          ))}
          {projects.hasMore && (
            <button
              type="button"
              className="ui-button is-quiet"
              disabled={projects.loadingMore}
              onClick={() => void projects.loadMore()}
            >
              Load more chats
            </button>
          )}
        </fieldset>
      )}
      <label className="agent-work-field">
        Week ending
        <input
          type="date"
          value={date}
          max={today}
          required
          onChange={(event) => setDate(event.target.value)}
        />
      </label>
      <label className="agent-work-field">
        Destination
        <select
          value={destination}
          onChange={(event) => setDestination(event.target.value)}
        >
          <option value="">Workspace</option>
          {telegram.map((connector) => (
            <option key={connector.id} value={connector.id}>
              Telegram ·{' '}
              {connector.approvedChat?.title ??
                connector.approvedChat?.username ??
                connector.approvedChat?.id}
            </option>
          ))}
        </select>
      </label>
      <div>
        <button
          type="submit"
          className="ui-button"
          disabled={!scope || !date || chosenChats.length === 0}
        >
          Preview report
        </button>
      </div>
      {result?.error && (
        <p role="alert">Could not read activity from the selected chats.</p>
      )}
      {result && !result.error && !result.report && (
        <p role="status">Reading activity.</p>
      )}
      {result?.report && (
        <section aria-label="Report sample" aria-live="polite">
          <h3>Report sample</h3>
          <p>Destination: {target}</p>
          {result.incomplete && (
            <p>
              Some activity may be missing. The preview reads the latest{' '}
              {RUN_LIMIT} runs per chat.
            </p>
          )}
          {result.report.finished === 0 &&
          result.report.actions === 0 &&
          result.report.failed.length === 0 ? (
            <p>
              No completed work, changes, or failures in the activity read for
              this period.
            </p>
          ) : (
            <>
              <p>
                {result.report.finished} finished · {result.report.actions}{' '}
                changes · {result.report.failed.length} failed
              </p>
              {result.report.highlights.length > 0 && (
                <ul>
                  {result.report.highlights.map((item) => (
                    <li key={item.title}>
                      {item.title} × {item.count}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </section>
      )}
      <p className="weekly-report-quiet">
        Preview only. Project report scheduling is unavailable.
      </p>
    </form>
  );
}
