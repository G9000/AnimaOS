import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  CoreMemory,
  CoreMemoryBlock,
  CoreMemoryBlockName,
  CoreMemoryEdit,
  CoreMemoryEntry,
} from '@animaos/sdk';
import { DaemonHttpError } from '@animaos/sdk';

import { daemon } from '../../lib/daemon-api';
import { COMPANION_UNREACHABLE } from '../../lib/approvals';
import { ConfirmRow, formatCount } from './memory-ui';
import { RevealedText } from './RevealedText';
import {
  SettingsCard,
  SettingsMore,
  SettingsSection,
} from '../settings/SettingsKit';
import { useLatest } from '../../hooks/useLatest';
import { useResetOnChange } from '../../hooks/useResetOnChange';

const BLOCKS = [
  { name: 'user', title: 'About you', part: 'about' },
  { name: 'notes', title: 'Agent notes', part: 'notes' },
] as const;

const DELETE_ENTRY_PROMPT =
  'Delete this entry? Your companion will stop seeing it.';

type Messages = Partial<Record<CoreMemoryBlockName, string>>;

/** The always-on core memory: what the companion knows about you and its own
 *  notes. The owner adds, edits and deletes entries; the daemon applies the
 *  same budget and duplicate rules it applies to the companion. Entry text is
 *  model-written, so it renders only through `RevealedText`. */
export function CoreMemoryPanel({
  agentId,
  epoch,
  reload = 0,
  filter = '',
  selectedId,
  onCount,
}: {
  agentId: string;
  epoch: number;
  /** Bumped by the page's Refresh to read the blocks again. */
  reload?: number;
  /** Shows only entries with this text, while the owner searches. */
  filter?: string;
  selectedId?: string;
  onCount?: (count: number | null) => void;
}) {
  const [memory, setMemory] = useState<CoreMemory | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Messages>({});
  const [warnings, setWarnings] = useState<Messages>({});
  const currentAgent = useLatest(agentId);
  const currentRequest = useRef(0);
  useResetOnChange([agentId, epoch], () => {
    setMemory(null);
    setLoadError(null);
    setErrors({});
    setWarnings({});
  });
  useEffect(() => {
    const request = ++currentRequest.current;
    const controller = new AbortController();
    daemon.coreMemory(agentId, { signal: controller.signal }).then(
      (next) => {
        if (currentRequest.current === request && !controller.signal.aborted) {
          setLoadError(null);
          setMemory(next);
        }
      },
      (cause: unknown) => {
        if (currentRequest.current === request && !controller.signal.aborted) {
          setLoadError(messageOf(cause));
        }
      },
    );
    return () => {
      controller.abort();
    };
  }, [agentId, epoch, reload]);

  /** Runs one edit; true when the daemon took it. A result for another agent
   *  (the owner switched while it was in flight) is dropped. */
  const run = async (
    block: CoreMemoryBlockName,
    work: () => Promise<CoreMemoryEdit>,
  ): Promise<boolean> => {
    const requestAgent = agentId;
    setErrors((existing) => ({ ...existing, [block]: undefined }));
    try {
      const result = await work();
      if (currentAgent.current !== requestAgent) return false;
      setMemory({ user: result.user, notes: result.notes });
      setWarnings((existing) => ({
        ...existing,
        [block]: warningNotice(result.warnings),
      }));
      return true;
    } catch (cause) {
      if (currentAgent.current === requestAgent)
        setErrors((existing) => ({ ...existing, [block]: messageOf(cause) }));
      return false;
    }
  };

  const wanted = filter.toLowerCase();
  const blocks = memory
    ? BLOCKS.map((block) => ({
        ...block,
        data: memory[block.name],
        entries: memory[block.name].entries.filter(
          (entry) =>
            entry.id === selectedId ||
            entry.content.toLowerCase().includes(wanted),
        ),
      })).filter((block) => !filter || block.entries.length)
    : [];
  const count = memory
    ? blocks.reduce((total, block) => total + block.entries.length, 0)
    : null;
  useLayoutEffect(() => {
    if (count !== null || loadError) onCount?.(count);
  }, [count, loadError, onCount]);
  if (!loadError && !blocks.length) return null;
  return (
    <SettingsSection title="In every chat">
      {loadError && (
        <p className="memory-error" role="alert">
          {loadError}
        </p>
      )}
      <SettingsCard>
        {blocks.map(({ name, part, title, data, entries }) => (
          <BlockSection
            key={name}
            title={title}
            part={part}
            block={data}
            entries={entries}
            searching={Boolean(filter)}
            error={errors[name]}
            warning={warnings[name]}
            onAdd={(text) =>
              run(name, () => daemon.addCoreEntry(agentId, name, text))
            }
            onEdit={(entry, text) =>
              run(name, () =>
                daemon.updateCoreEntry(agentId, name, entry.id, text),
              )
            }
            onDelete={(entry) =>
              run(name, () => daemon.removeCoreEntry(agentId, name, entry.id))
            }
          />
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}

function BlockSection({
  title,
  part,
  block,
  entries,
  searching,
  error,
  warning,
  onAdd,
  onEdit,
  onDelete,
}: {
  title: string;
  part: string;
  block: CoreMemoryBlock;
  entries: readonly CoreMemoryEntry[];
  searching: boolean;
  error: string | undefined;
  warning: string | undefined;
  onAdd: (text: string) => Promise<boolean>;
  onEdit: (entry: CoreMemoryEntry, text: string) => Promise<boolean>;
  onDelete: (entry: CoreMemoryEntry) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const text = draft.trim();

  return (
    <section aria-label={title}>
      <SettingsMore
        part={part}
        title={title}
        value={
          entries.length
            ? `${entries.length} ${entries.length === 1 ? 'note' : 'notes'}`
            : 'Add a note'
        }
        defaultOpen={searching}
        eager
      >
        {error && (
          <p className="memory-error" role="alert">
            {error}
          </p>
        )}
        {warning && (
          <p className="memory-note" role="status">
            {warning}
          </p>
        )}
        {entries.length > 0 && (
          <ul className="sk-rows">
            {entries.map((entry) => (
              <EntryRow
                key={entry.id}
                entry={entry}
                onEdit={onEdit}
                onDelete={onDelete}
              />
            ))}
          </ul>
        )}
        {!searching && (
          <form
            className="memory-form"
            aria-label={`Add to ${title}`}
            onSubmit={async (event) => {
              event.preventDefault();
              if (!text || busy) return;
              setBusy(true);
              const added = await onAdd(text);
              setBusy(false);
              if (added) setDraft('');
            }}
          >
            <div className="sk-composer">
              <textarea
                className="sk-composer-input"
                aria-label={`Add to ${title}`}
                placeholder="A short standalone note"
                value={draft}
                rows={2}
                onChange={(event) => setDraft(event.target.value)}
              />
              <div className="sk-composer-foot memory-note-footer">
                <small>
                  {formatCount(block.used, block.limit)} characters used
                </small>
                <button
                  type="submit"
                  className="ui-button"
                  disabled={!text || busy}
                >
                  Add
                </button>
              </div>
            </div>
          </form>
        )}
      </SettingsMore>
    </section>
  );
}

function EntryRow({
  entry,
  onEdit,
  onDelete,
}: {
  entry: CoreMemoryEntry;
  onEdit: (entry: CoreMemoryEntry, text: string) => Promise<boolean>;
  onDelete: (entry: CoreMemoryEntry) => Promise<boolean>;
}) {
  const [mode, setMode] = useState<'view' | 'edit' | 'delete'>('view');
  const [value, setValue] = useState(entry.content);
  const [busy, setBusy] = useState(false);
  const trimmed = value.trim();
  const canSave = trimmed !== '' && trimmed !== entry.content && !busy;

  return (
    <SettingsMore
      as="li"
      part={`memory-${entry.id}`}
      eager
      title={<RevealedText text={entry.content} />}
      description={entry.flagged.length > 0 && 'Not used until it is changed'}
    >
      {mode === 'edit' && (
        <form
          className="memory-form"
          aria-label="Edit entry"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!canSave) return;
            setBusy(true);
            const saved = await onEdit(entry, trimmed);
            setBusy(false);
            if (saved) setMode('view');
          }}
        >
          <label className="memory-field">
            Entry
            <textarea
              value={value}
              rows={3}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <div className="memory-actions">
            <button type="submit" className="ui-button" disabled={!canSave}>
              Save
            </button>
            <button
              type="button"
              className="ui-button"
              onClick={() => {
                setValue(entry.content);
                setMode('view');
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {entry.flagged.length > 0 && (
        <p>
          Your companion does not see this text: it matched{' '}
          {entry.flagged.join(', ')}.
        </p>
      )}
      {mode === 'delete' && (
        <ConfirmRow
          prompt={DELETE_ENTRY_PROMPT}
          confirmLabel="Delete"
          onConfirm={async () => {
            if (busy) return;
            setBusy(true);
            const gone = await onDelete(entry);
            setBusy(false);
            if (!gone) setMode('view');
          }}
          onKeep={() => setMode('view')}
        />
      )}
      {mode === 'view' && (
        <div className="memory-actions">
          <button
            type="button"
            className="ui-button"
            onClick={() => {
              setValue(entry.content);
              setMode('edit');
            }}
          >
            Edit
          </button>
          <button
            type="button"
            className="ui-button"
            onClick={() => setMode('delete')}
          >
            Delete
          </button>
        </div>
      )}
    </SettingsMore>
  );
}

function warningNotice(ids: readonly string[]): string | undefined {
  return ids.length === 0
    ? undefined
    : `Saved, but this text matched ${ids.join(', ')}. Your companion will not see it until it is changed.`;
}

function messageOf(cause: unknown): string {
  return cause instanceof DaemonHttpError
    ? cause.message
    : COMPANION_UNREACHABLE;
}
