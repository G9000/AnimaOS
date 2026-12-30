import { useEffect, useRef } from 'react';
import type { WorkspaceImportAccess } from '@animaos/sdk';
import type { WorkspaceInspectFound } from '../../lib/daemon-api';
import { CLASS_LABELS } from '../../lib/approvals';
import { Choice } from './Choice';
import { PhosphorIcon } from '../PhosphorIcon';
import { Note } from './Note';

export interface ResumeCardProps {
  preview: WorkspaceInspectFound;
  access: WorkspaceImportAccess;
  onAccessChange(access: WorkspaceImportAccess): void;
  providerLabel(id: string): string;
  /** Shown while the saved model is connected here. */
  note: string;
}

/** The saved workspace found in the chosen folder. */
export function ResumeCard({
  preview,
  providerLabel,
  note,
  access,
  onAccessChange,
}: ResumeCardProps) {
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
        {facts.map(([label, text]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      {preview.agents.map((agent) =>
        agent.alreadyLocal ? (
          <Note key={agent.name} icon="secure">
            {agent.name} already exists here. Its local settings and permissions
            stay in place.
          </Note>
        ) : (
          <details key={agent.name} className="ob-import-tools">
            <summary>
              {agent.name} requests {agent.tools.length}{' '}
              {agent.tools.length === 1 ? 'tool' : 'tools'}
              {agent.readOnly && ' · Read only'}
            </summary>
            {agent.tools.length > 0 && <p>{agent.tools.join(', ')}</p>}
            {agent.deniedActions.length > 0 && (
              <p>
                Still blocked ·{' '}
                {agent.deniedActions
                  .map((action) => CLASS_LABELS[action])
                  .join(', ')}
              </p>
            )}
          </details>
        ),
      )}
      {preview.agents.some(
        (agent) => !agent.alreadyLocal && !agent.readOnly,
      ) && (
        <fieldset
          className="onboarding__options ob-import-access"
          data-agent-hidden
        >
          <legend>Permissions on this device</legend>
          <Choice
            name="workspace-access"
            title="Ask before acting"
            icon={<PhosphorIcon name="secure" />}
            checked={access === 'ask'}
            summary="Ask before changes, commands, network actions or delegation. Recommended."
            onChange={() => onAccessChange('ask')}
          />
          <Choice
            name="workspace-access"
            title="Read only"
            icon={<PhosphorIcon name="eye" />}
            checked={access === 'read_only'}
            summary="Keep only inspection tools from the list."
            onChange={() => onAccessChange('read_only')}
          />
          <Choice
            name="workspace-access"
            title="Allow automatically"
            icon={<PhosphorIcon name="bolt" />}
            checked={access === 'allow'}
            summary="Let new agents use their listed tools. Sensitive actions can still ask."
            onChange={() => onAccessChange('allow')}
          />
          {access === 'allow' && (
            <Note tone="warning">
              Programs can change files outside this folder. Only trust a
              workspace you know.
            </Note>
          )}
        </fieldset>
      )}
      {preview.agents.every((agent) => agent.alreadyLocal) ? (
        <Note icon="secure">
          All these agents are already on this device. Go back to open one or
          restore it from the archive.
        </Note>
      ) : preview.providerAvailable ? (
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
