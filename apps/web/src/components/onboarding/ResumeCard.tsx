import { useEffect, useRef } from 'react';
import type { WorkspaceInspectFound } from '../../lib/daemon-api';
import { PhosphorIcon } from '../PhosphorIcon';

export interface ResumeCardProps {
  preview: WorkspaceInspectFound;
  rootPath: string;
  resuming: boolean;
  resumeError: string | null;
  onResume(): void;
  onSetupFresh(): void;
  onSetupFreshLabel?: string;
}

export function ResumeCard({
  preview,
  rootPath,
  resuming,
  resumeError,
  onResume,
  onSetupFresh,
  onSetupFreshLabel = 'Set up fresh instead',
}: ResumeCardProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <section aria-labelledby="onboarding-resume-heading" className="ob-resume">
      <div>
        <h2 id="onboarding-resume-heading" ref={heading} tabIndex={-1}>
          Resume your workspace
        </h2>
        <p className="onboarding__hint">
          Pick up where you left off with these saved settings.
        </p>
      </div>

      <div className="ob-resume__row">
        <PhosphorIcon name="folder" />
        <div>
          <strong>{preview.companyName}</strong>
          {preview.mission && (
            <p className="onboarding__hint">{preview.mission}</p>
          )}
          <code title={rootPath}>{rootPath}</code>
        </div>
      </div>

      <div>
        <p className="onboarding__label">Agents</p>
        <ul>
          {preview.agents.map((agent) => (
            <li key={agent.name} className="ob-resume__row">
              <PhosphorIcon name="user" />
              <div>
                <strong>{agent.name}</strong>
                <p className="onboarding__hint">
                  {agent.provider} / {agent.model}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </div>

      {!preview.providerAvailable ? (
        <p className="onboarding__notice">
          The provider for these agents isn&apos;t configured on this machine —
          they&apos;ll resume offline until you add the key.
        </p>
      ) : null}

      <div className="onboarding__row">
        <button
          type="button"
          onClick={onResume}
          disabled={resuming}
          className="onboarding__button onboarding__button--primary"
        >
          {resuming ? 'Resuming…' : 'Resume workspace'}
          <PhosphorIcon name="right" />
        </button>
        <button
          type="button"
          onClick={onSetupFresh}
          className="onboarding__button onboarding__button--secondary"
        >
          {onSetupFreshLabel}
        </button>
      </div>

      {resumeError ? (
        <p role="alert" className="onboarding__alert">
          {resumeError}
        </p>
      ) : null}
    </section>
  );
}
