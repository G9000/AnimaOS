import { useRef, useState } from 'react';
import { CatalogModelSelect } from '../models/CatalogModelSelect';
import { connectionLabel } from '../../lib/model-catalog';
import { ChatGptConnection } from '../ChatGptConnection';
import { ChatGptModelSelect } from '../ChatGptModelSelect';
import { AddKeyForm } from '../models/AddKeyForm';
import { PhosphorIcon, type PhosphorIconName } from '../PhosphorIcon';
import { Choice } from './Choice';
import { Note } from './Note';
import {
  shortLabel,
  type ModelChoice,
  type ModelSource,
} from './useModelChoice';

const SOURCES: readonly {
  value: ModelSource;
  title: string;
  summary: string;
  icon: PhosphorIconName;
}[] = [
  {
    value: 'local',
    title: 'Run locally',
    summary: 'Ollama or vLLM',
    icon: 'computer',
  },
  {
    value: 'chatgpt',
    title: 'Use my ChatGPT plan',
    summary: 'Sign in with your account',
    icon: 'user',
  },
  {
    value: 'key',
    title: 'Use an API key',
    summary: 'Pay your provider for usage',
    icon: 'key',
  },
];

/** Where the model runs, and which one. */
export function ModelFields({
  choice,
  replied,
  keyRejected,
  onProvidersChanged,
}: {
  choice: ModelChoice;
  /** This exact choice answered a test. */
  replied: boolean;
  /** The last test failed on the key, so the owner may add another. */
  keyRejected: boolean;
  onProvidersChanged(): Promise<void>;
}) {
  const { source } = choice;
  return (
    <>
      <div
        role="radiogroup"
        aria-label="Model source"
        className="onboarding__options"
      >
        {SOURCES.filter(
          ({ value }) =>
            value === 'local' ||
            (value === 'chatgpt'
              ? choice.chatGpt
              : choice.keyProviders.length > 0),
        ).map(({ value, title, summary, icon }) => (
          <Choice
            key={value}
            name="onboarding-model-source"
            checked={source === value}
            onChange={() => choice.setSource(value)}
            title={title}
            summary={summary}
            icon={<PhosphorIcon name={icon} size={24} />}
          />
        ))}
      </div>
      {source === 'local' ? (
        <LocalModels
          choice={choice}
          replied={replied}
          onProvidersChanged={onProvidersChanged}
        />
      ) : source === 'chatgpt' ? (
        <ChatGptModels
          choice={choice}
          onProvidersChanged={onProvidersChanged}
        />
      ) : source === 'key' ? (
        <KeyModels
          choice={choice}
          replied={replied}
          keyRejected={keyRejected}
          onProvidersChanged={onProvidersChanged}
        />
      ) : null}
    </>
  );
}

function ModelLabel({ replied }: { replied: boolean }) {
  return (
    <div className="onboarding__label-row">
      <label htmlFor="onboarding-model" className="onboarding__label">
        Model
      </label>
      {replied && (
        <span className="onboarding__good">
          <PhosphorIcon name="check" />
          Replied
        </span>
      )}
    </div>
  );
}

function LocalModels({
  choice,
  replied,
  onProvidersChanged,
}: {
  onProvidersChanged(): Promise<void>;
  choice: ModelChoice;
  replied: boolean;
}) {
  const { servers, error, checking, check } = choice.local;
  const chosen = choice.localModel;
  const options = (servers ?? []).flatMap((server) =>
    server.running
      ? server.models.map((model) => ({
          provider: server.id,
          model,
          label: `${shortLabel(server.label)} · ${model}`,
        }))
      : [],
  );
  const listed = options.findIndex(
    (item) =>
      item.provider === chosen?.provider && item.model === chosen?.model,
  );
  const protectedServers = servers?.filter((server) => server.needsKey) ?? [];
  const running = servers?.filter((server) => server.running) ?? [];
  return (
    <>
      <div className="onboarding__section">
        <div className="onboarding__label-row">
          <span className="onboarding__label">On this computer</span>
          <button
            type="button"
            className="onboarding__link"
            disabled={checking || (!servers && !error)}
            onClick={check}
          >
            <PhosphorIcon name="again" />
            {checking ? 'Checking…' : 'Check again'}
          </button>
        </div>
        {error ? (
          <Note tone="error">I couldn’t look for local models. {error}</Note>
        ) : !servers ? (
          <p role="status" className="onboarding__hint">
            Looking for local models…
          </p>
        ) : (
          <ul className="onboarding__servers">
            {servers.map((server) => (
              <li key={server.id}>
                <span>{shortLabel(server.label)}</span>
                <span data-running={server.running || undefined}>
                  {server.needsKey
                    ? 'Key required'
                    : !server.running
                      ? 'Not running'
                      : server.models.length
                        ? 'Running'
                        : 'Running, no models'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {protectedServers.map((server) => (
        <div key={server.id} className="onboarding__section">
          <span className="onboarding__label">
            {shortLabel(server.label)} API key
          </span>
          <AddKeyForm
            providers={[{ id: server.id, label: shortLabel(server.label) }]}
            variant="onboarding"
            buttonLabel={'Connect ' + shortLabel(server.label)}
            disabled={checking}
            warnIfNotPersisted
            onAdded={async () => {
              choice.keyAdded();
              check();
              await onProvidersChanged();
            }}
          />
        </div>
      ))}
      {(options.length > 0 || (servers && chosen)) && (
        <div className="onboarding__section">
          <ModelLabel replied={replied} />
          <select
            id="onboarding-model"
            className="onboarding__input"
            value={listed}
            onChange={(event) => {
              const next = options[Number(event.target.value)];
              if (next)
                choice.setLocalModel({
                  provider: next.provider,
                  model: next.model,
                });
            }}
          >
            {/* The choice stays when its server stops or drops the model. */}
            {chosen && listed < 0 && (
              <option value={-1}>
                {choice.providerLabel} · {chosen.model} · Unavailable
              </option>
            )}
            {options.map((item, index) => (
              <option key={item.label} value={index}>
                {item.label}
              </option>
            ))}
          </select>
        </div>
      )}
      {servers &&
        ((!options.length && !protectedServers.length) ||
          (chosen && listed < 0)) && (
          <Note tone="warning">
            {chosen
              ? `${choice.providerLabel} isn’t offering this model right now. Start it and check again, or choose another.`
              : running.length
                ? running[0].id === 'vllm'
                  ? 'vLLM has no chat models yet. Serve a model, then check again.'
                  : 'Ollama has no chat models yet. Download one, then check again.'
                : 'No model server is running. Start one and check again, or use ChatGPT or an API key.'}
          </Note>
        )}
    </>
  );
}

function ChatGptModels({
  choice,
  onProvidersChanged,
}: {
  choice: ModelChoice;
  onProvidersChanged(): Promise<void>;
}) {
  const [scope, setScope] = useState({ revision: 0, pending: false });
  return (
    <div className="onboarding__section">
      <ChatGptConnection
        compact
        onConnectionChange={(accountId) => {
          choice.setAccount(accountId);
          return onProvidersChanged();
        }}
        onModelScopeChange={(pending) =>
          setScope((current) => ({ revision: current.revision + 1, pending }))
        }
      />
      {choice.configured && (
        <ChatGptModelSelect
          id="onboarding-model"
          scopeKey={`onboarding:${scope.revision}`}
          connectionPending={scope.pending}
          model={choice.pick.model}
          customModel={choice.pick.custom}
          onModelChange={(model) => choice.setPick({ model })}
          onCustomModelChange={(custom) => choice.setPick({ custom })}
        />
      )}
    </div>
  );
}

function KeyModels({
  choice,
  replied,
  keyRejected,
  onProvidersChanged,
}: {
  choice: ModelChoice;
  replied: boolean;
  keyRejected: boolean;
  onProvidersChanged(): Promise<void>;
}) {
  const { keyProviders, provider, providerLabel, pick, configured } = choice;
  const modelSelect = useRef<HTMLSelectElement>(null);
  return (
    <>
      <div className="onboarding__section">
        <label htmlFor="onboarding-provider" className="onboarding__label">
          Provider
        </label>
        <select
          id="onboarding-provider"
          className="onboarding__input"
          value={provider}
          onChange={(event) => choice.setKeyProvider(event.target.value)}
        >
          {keyProviders.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label} ·{' '}
              {connectionLabel(
                item.id,
                choice.catalog.providers?.find((entry) => entry.id === item.id)
                  ?.catalog?.state,
                item.configured,
              )}
            </option>
          ))}
        </select>
      </div>
      {(!configured || keyRejected || choice.keyNeedsAttention) && (
        <div className="onboarding__section">
          <span className="onboarding__label">
            {configured ? 'Use a different key' : 'API key'}
          </span>
          <AddKeyForm
            key={provider}
            providers={[{ id: provider, label: providerLabel }]}
            buttonLabel="Add key"
            variant="onboarding"
            warnIfNotPersisted
            onAdded={async () => {
              choice.keyAdded();
              await onProvidersChanged();
              // The form is gone once the key is in; go on to the model.
              setTimeout(() => modelSelect.current?.focus());
            }}
          />
        </div>
      )}
      {configured && (
        <div className="onboarding__section">
          <CatalogModelSelect
            catalog={choice.catalog}
            provider={provider}
            model={pick.model}
            customModel={pick.custom}
            onModelChange={(model) => choice.setPick({ model })}
            onCustomModelChange={(custom) => choice.setPick({ custom })}
            onboardingRef={modelSelect}
            replied={replied}
          />
        </div>
      )}
    </>
  );
}
