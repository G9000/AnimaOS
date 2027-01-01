import { useEffect, useRef } from 'react';
import type { LocalProviderServer, WorkspaceImportAccess } from '@animaos/sdk';
import type {
  DaemonProvider,
  WorkspaceInspectAgentPreview,
  WorkspaceInspectFound,
} from '../../lib/daemon-api';
import { CLASS_LABELS } from '../../lib/approvals';
import { isLocalProvider, providerName } from '../../lib/model-catalog';
import { Choice } from './Choice';
import { PhosphorIcon } from '../PhosphorIcon';
import { Note } from './Note';
import { useLocalServers } from './useModelChoice';

export interface ResumeCardProps {
  preview: WorkspaceInspectFound;
  providers: DaemonProvider[] | null;
  access: WorkspaceImportAccess;
  onAccessChange(access: WorkspaceImportAccess): void;
  providerLabel(id: string): string;
  note: string;
}

function modelSetup(
  agent: WorkspaceInspectAgentPreview,
  provider: DaemonProvider | undefined,
  servers: LocalProviderServer[] | null,
) {
  const label = providerName(agent.provider, provider?.label);
  if (isLocalProvider(agent.provider)) {
    const server = servers?.find((item) => item.id === agent.provider);
    if (!server)
      return {
        repair: true,
        text: `Check the ${label} server in Model and skills.`,
      };
    if (server.needsKey)
      return {
        repair: true,
        text: `Check the ${label} server key in Model and skills.`,
      };
    if (!server.running)
      return {
        repair: true,
        text: `Start ${label} or check its address in Model and skills.`,
      };
    if (!server.models.includes(agent.model))
      return {
        repair: true,
        text: `${label} responded. Choose an available model in Model and skills.`,
      };
    return { repair: false, text: `${label} lists this model.` };
  }
  if (!provider)
    return { repair: true, text: `Check ${label} in Model and skills.` };
  if (agent.provider === 'chatgpt')
    return provider.configured
      ? { repair: false, text: 'Signed in to ChatGPT.' }
      : { repair: true, text: 'Sign in to ChatGPT in Model and skills.' };
  if (!provider.requiresKey)
    return { repair: true, text: `Check ${label} in Model and skills.` };
  return provider.configured
    ? { repair: false, text: `${label} key configured.` }
    : { repair: true, text: `Add your ${label} key in Model and skills.` };
}

/** The saved workspace found in the chosen folder. */
export function ResumeCard({
  preview,
  providers,
  providerLabel,
  note,
  access,
  onAccessChange,
}: ResumeCardProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const incoming = preview.agents.filter((agent) => !agent.alreadyLocal);
  const local = useLocalServers(
    incoming.some((agent) => isLocalProvider(agent.provider)),
  );
  const setup = incoming.map((agent) => ({
    name: agent.name,
    ...modelSetup(
      agent,
      providers?.find((item) => item.id === agent.provider),
      local.servers,
    ),
  }));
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
      {setup.map(({ name, repair, text }) => (
        <Note key={name} tone={repair ? 'warning' : undefined}>
          {name} · {text}
        </Note>
      ))}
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
      {setup.length === 0 ? (
        <Note icon="secure">
          All these agents are already on this device. Go back to open one or
          restore it from the archive.
        </Note>
      ) : setup.some((item) => item.repair) ? (
        <Note>
          You can resume offline and finish setup in Model and skills. No test
          message was sent.
        </Note>
      ) : (
        <>
          <Note icon="secure">{note}</Note>
          <Note>No test message was sent.</Note>
        </>
      )}
    </section>
  );
}
