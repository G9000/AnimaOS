import { useEffect, useRef } from 'react';
import type { WorkspaceInspectFound } from '../../lib/daemon-api';
import { PhosphorIcon } from '../PhosphorIcon';
import { Note } from './Note';

export interface ResumeCardProps {
  preview: WorkspaceInspectFound;
  providerLabel(id: string): string;
  /** Shown while the saved model is connected here. */
  note: string;
}

/** The saved workspace found in the chosen folder. */
export function ResumeCard({ preview, providerLabel, note }: ResumeCardProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const facts: [string, string][] = preview.agents.map((agent) => [
    agent.name,
    `${providerLabel(agent.provider)} · ${agent.model}`,
  ]);
  if (facts.length === 1) {
    const [[name, model]] = facts;
    facts.splice(0, 1, ['Assistant', name], ['Model', model]);
  }

  return (
    <section aria-labelledby="onboarding-resume-heading" className="ob-resume">
      <h2 id="onboarding-resume-heading" ref={heading} tabIndex={-1}>
        <PhosphorIcon name="check" />
        {preview.companyName}
      </h2>
      <dl>
        {facts.map(([label, text], index) => (
          <div key={index}>
            <dt>{label}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      {preview.providerAvailable ? (
        <Note icon="secure">{note}</Note>
      ) : (
        <Note tone="warning">
          The saved model isn’t connected on this computer. Your agents resume
          offline until you add the key.
        </Note>
      )}
    </section>
  );
}
