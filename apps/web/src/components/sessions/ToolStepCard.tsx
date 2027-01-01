import { useId, useState } from 'react';

import { parseCodingSession } from '../../lib/coding-sessions';
import { formatElapsed, type ToolStep } from '../../lib/transcript';
import { CodingSessionCard } from '../coding/CodingSessionCard';
import { toolWebSources } from '../../lib/web-sources';
import { savedToolResultId, ToolResultArtifact } from './ToolResultArtifact';
import { ChatExportDownload, chatExportResult } from './ChatExportDownload';
import { toolLabel } from '../../lib/tool-labels';
import { ClockIcon } from '../icons';

const STATUS_LABELS: Record<ToolStep['status'], string> = {
  running: 'running',
  success: 'done',
  error: 'failed',
};

export function ToolStepCard({
  step,
  agentId,
  pinned = false,
  awaitingApproval = false,
}: {
  step: ToolStep;
  awaitingApproval?: boolean;
  agentId?: string;
  pinned?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const resultId = useId();
  const waiting = step.status === 'running' && awaitingApproval;
  const sources = toolWebSources(step.name, step.status, step.sources);
  const artifactId = savedToolResultId(step.result);
  const exported =
    step.status === 'success' ? chatExportResult(step.name, step.result) : null;
  return (
    <div className="tool-step" data-status={step.status}>
      <button
        type="button"
        className="tool-step-toggle"
        aria-expanded={open}
        aria-controls={open ? resultId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="tool-step-icon" aria-hidden>
          {waiting ? (
            <ClockIcon size={12} />
          ) : step.status === 'running' ? (
            <span className="tool-step-spinner" />
          ) : step.status === 'success' ? (
            '✓'
          ) : (
            '✗'
          )}
        </span>
        <span className="tool-step-name" title={step.name}>
          {toolLabel(step.name)}
        </span>
        {step.argumentsPreview && (
          <span className="tool-step-args">{step.argumentsPreview}</span>
        )}
        <span className="sr-only">
          , {waiting ? 'waiting for approval' : STATUS_LABELS[step.status]}
        </span>
        {step.durationMs !== null && (
          <span className="tool-step-duration">
            {formatElapsed(step.durationMs)}
          </span>
        )}
      </button>
      {exported && (
        <div className="px-3 py-2">
          <ChatExportDownload {...exported} />
        </div>
      )}
      {/* Why: a long result stays out of the DOM until opened. */}
      {open && (
        <div id={resultId} className="tool-step-result">
          {step.result === null ? (
            <p>
              {waiting
                ? 'Waiting for approval.'
                : step.status === 'running'
                  ? 'Still running…'
                  : 'No result was recorded.'}
            </p>
          ) : (
            <StepResult
              result={step.result}
              agentId={agentId}
              pinned={pinned}
            />
          )}
          {artifactId && agentId && (
            <ToolResultArtifact
              key={`${agentId}:${artifactId}`}
              agentId={agentId}
              artifactId={artifactId}
            />
          )}
          {step.truncated && !artifactId && (
            <p className="tool-step-note">Result shortened to 2 KiB.</p>
          )}
          {sources.length > 0 && (
            <div className="mt-3 space-y-2 text-sm">
              <p>Search sources</p>
              <ul aria-label="Search sources" className="space-y-1">
                {sources.map((source) => (
                  <li key={source.url}>
                    <a
                      href={source.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="break-words text-accent underline underline-offset-2"
                    >
                      {source.title}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function StepResult({
  result,
  agentId,
  pinned,
}: {
  result: string;
  agentId?: string;
  pinned: boolean;
}) {
  const session = pinned ? null : parseCodingSession(result);
  return session ? (
    <CodingSessionCard session={session} agentId={agentId} />
  ) : (
    <pre>{result}</pre>
  );
}
