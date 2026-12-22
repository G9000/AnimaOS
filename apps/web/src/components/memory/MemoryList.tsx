import { useRef, useState } from 'react';
import type {
  Memory,
  MemoryEvidenceTrace,
  MemoryFact,
  MemoryPatch,
} from '@animaos/sdk';
import { MAX_MEMORY_EDIT_CHARS } from '@animaos/sdk';

import { formatWhen } from '../../lib/approvals';
import { PhosphorIcon } from '../PhosphorIcon';
import {
  DELETE_MEMORY_PROMPT,
  MEMORY_TYPE_LABELS,
  coreBlockLabel,
  describeFact,
  formatTags,
  importanceLabel,
  parseTagInput,
  type MemoryEntry,
} from '../../lib/memory';
import {
  ConfirmRow,
  InvisibleCharacters,
  charCount,
  formatCount,
} from './memory-ui';
import { RevealedText } from './RevealedText';

const TRAIL_FAILED = 'Couldn’t load the trail.';
const TRAIL_EMPTY = 'Nothing else cites this memory.';
const MEMORY_ICONS = {
  fact: 'memory',
  observation: 'eye',
  task_result: 'check',
  reflection: 'idea',
} as const;

export interface MemoryListProps {
  memories: readonly MemoryEntry[];
  /** The loaded facts, for "Where it was used". */
  facts: readonly MemoryFact[];
  onEdit: (memory: Memory, patch: MemoryPatch) => Promise<boolean>;
  onDelete: (memory: Memory) => Promise<boolean>;
  onTrace: (memory: Memory) => Promise<MemoryEvidenceTrace | null>;
  /** After an action the daemon took, so focus can move to the heading. */
  onDone: () => void;
}

export function MemoryList({
  memories,
  facts,
  onEdit,
  onDelete,
  onTrace,
  onDone,
}: MemoryListProps) {
  return (
    <ul className="memory-list">
      {memories.map((memory) => (
        <MemoryRow
          key={memory.id}
          memory={memory}
          facts={facts}
          onEdit={onEdit}
          onDelete={onDelete}
          onTrace={onTrace}
          onDone={onDone}
        />
      ))}
    </ul>
  );
}

type Mode = 'view' | 'edit' | 'delete';
type Trail =
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'ready'; trace: MemoryEvidenceTrace };

function MemoryRow({
  memory,
  facts,
  onEdit,
  onDelete,
  onTrace,
  onDone,
}: { memory: MemoryEntry } & Omit<MemoryListProps, 'memories'>) {
  const [mode, setMode] = useState<Mode>('view');
  const [expanded, setExpanded] = useState(false);
  const [deleteSnapshot, setDeleteSnapshot] = useState<MemoryEntry | null>(
    null,
  );
  const [trail, setTrail] = useState<Trail | null>(null);
  const [busy, setBusy] = useState(false);
  // Closing the trail while it loads must not let the late answer reopen it.
  const trailRequest = useRef(0);
  const displayedMemory =
    mode === 'delete' && deleteSnapshot ? deleteSnapshot : memory;
  // The daemon refuses a generic edit of a core entry (409); its panel owns it.
  const coreBlock = coreBlockLabel(memory.tags);

  const toggleTrail = async () => {
    if (trail) {
      trailRequest.current += 1;
      setTrail(null);
      return;
    }
    const request = ++trailRequest.current;
    setTrail({ state: 'loading' });
    const trace = await onTrace(memory);
    if (request !== trailRequest.current) return;
    setTrail(trace ? { state: 'ready', trace } : { state: 'failed' });
  };

  // A long memory shows its first lines until asked for the rest.
  const long =
    displayedMemory.content.length > 280 ||
    (displayedMemory.content.match(/\n/g)?.length ?? 0) > 3;

  return (
    <li className="memory-item">
      {mode === 'edit' ? (
        <MemoryEditor
          memory={memory}
          onSave={async (patch) => {
            const kept = await onEdit(memory, patch);
            if (kept) {
              setMode('view');
              onDone();
            }
            return kept;
          }}
          onCancel={() => setMode('view')}
        />
      ) : (
        <div className="memory-item-body">
          <span className="memory-item-icon" aria-hidden>
            <PhosphorIcon name={MEMORY_ICONS[displayedMemory.type]} />
          </span>
          <p
            className={`memory-content${long && !expanded ? ' is-clamped' : ''}`}
          >
            <RevealedText text={displayedMemory.content} />
          </p>
          {long && (
            <button
              type="button"
              className="memory-more"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? 'Show less' : 'Show all'}
            </button>
          )}
          <div className="memory-meta">
            <span className="memory-label">
              {MEMORY_TYPE_LABELS[displayedMemory.type]}
            </span>
            <span>
              {importanceLabel(displayedMemory.importance)} importance
            </span>
            <time dateTime={new Date(displayedMemory.createdAt).toISOString()}>
              {formatWhen(displayedMemory.createdAt)}
            </time>
            {displayedMemory.tags && displayedMemory.tags.length > 0 && (
              <ul className="memory-tags" aria-label="Tags">
                {displayedMemory.tags.map((tag) => (
                  <li key={tag} className="memory-chip">
                    <RevealedText text={tag} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      {mode === 'delete' && (
        <ConfirmRow
          prompt={DELETE_MEMORY_PROMPT}
          confirmLabel="Delete memory"
          onConfirm={async () => {
            if (busy) return;
            setBusy(true);
            const gone = await onDelete(deleteSnapshot ?? memory);
            setBusy(false);
            if (gone) {
              setDeleteSnapshot(null);
              setMode('view');
              onDone();
            } else {
              setDeleteSnapshot(null);
              setMode('view');
            }
          }}
          onKeep={() => {
            setDeleteSnapshot(null);
            setMode('view');
          }}
        />
      )}
      {mode === 'view' && (
        <div className="memory-actions">
          {coreBlock ? (
            <span className="memory-note">Edit in {coreBlock}</span>
          ) : (
            <button
              type="button"
              className="ui-button is-quiet"
              onClick={() => setMode('edit')}
            >
              Edit
            </button>
          )}
          <button
            type="button"
            className="ui-button is-quiet"
            onClick={() => {
              setDeleteSnapshot(memory);
              setMode('delete');
            }}
          >
            Delete
          </button>
          <button
            type="button"
            className="ui-button is-quiet"
            aria-expanded={trail !== null}
            onClick={() => void toggleTrail()}
          >
            Where it was used
          </button>
        </div>
      )}
      {trail && <TrailView trail={trail} memory={memory} facts={facts} />}
    </li>
  );
}

function TrailView({
  trail,
  memory,
  facts,
}: {
  trail: Trail;
  memory: Memory;
  facts: readonly MemoryFact[];
}) {
  if (trail.state === 'loading')
    return (
      <p className="memory-note" role="status">
        Loading…
      </p>
    );
  if (trail.state === 'failed')
    return <p className="memory-note">{TRAIL_FAILED}</p>;
  const relationships = trail.trace.relationships;
  const citing = facts.filter((fact) =>
    fact.evidenceMemoryIds.includes(memory.id),
  );
  if (relationships.length === 0 && citing.length === 0)
    return <p className="memory-note">{TRAIL_EMPTY}</p>;
  return (
    <div className="memory-trail">
      {relationships.length > 0 && (
        <section aria-label="Relationships">
          <h4>Relationships</h4>
          <ul>
            {relationships.map((relationship) => (
              <li key={relationship.id}>
                <RevealedText text={relationship.relationshipType} />
                {': '}
                <RevealedText text={relationship.sourceAgentName} />
                {' → '}
                <RevealedText text={relationship.targetAgentName} />
                {relationship.summary && (
                  <>
                    {' · '}
                    <RevealedText text={relationship.summary} />
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {citing.length > 0 && (
        <section aria-label="Facts">
          <h4>Facts</h4>
          <ul>
            {citing.map((fact) => {
              const described = describeFact(fact);
              return (
                <li key={fact.id}>
                  <RevealedText text={described.label} />
                  {': '}
                  <RevealedText text={described.value} />
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

function sameTags(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((tag, index) => tag === b[index]);
}

function MemoryEditor({
  memory,
  onSave,
  onCancel,
}: {
  memory: Memory;
  onSave: (patch: MemoryPatch) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [content, setContent] = useState(memory.content);
  const [importance, setImportance] = useState(memory.importance);
  const [tagText, setTagText] = useState(formatTags(memory.tags));
  const [saving, setSaving] = useState(false);

  const trimmed = content.trim();
  const length = charCount(trimmed);
  // The limit applies to text being changed: a memory already over it can
  // still have its importance or tags edited.
  const contentChanged = trimmed !== memory.content;
  const tooLong = contentChanged && length > MAX_MEMORY_EDIT_CHARS;
  const tags = parseTagInput(tagText);

  const patch: MemoryPatch = {};
  if (contentChanged) patch.content = trimmed;
  if (Math.abs(importance - memory.importance) > 1e-9)
    patch.importance = importance;
  if (!sameTags(tags, memory.tags ?? []))
    patch.tags = tags.length === 0 ? null : tags;
  const canSave =
    Object.keys(patch).length > 0 && !tooLong && trimmed !== '' && !saving;

  return (
    <form
      className="memory-form"
      aria-label="Edit memory"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!canSave) return;
        setSaving(true);
        const kept = await onSave(patch);
        // A kept edit closes the form, which unmounts this component.
        if (!kept) setSaving(false);
      }}
    >
      <label className="memory-field">
        Memory text
        <textarea
          value={content}
          onChange={(event) => setContent(event.target.value)}
        />
      </label>
      {tooLong && (
        <p className="memory-error" role="alert">
          {formatCount(length, MAX_MEMORY_EDIT_CHARS)}
        </p>
      )}
      <InvisibleCharacters text={content} onStrip={setContent} />
      <div className="memory-field">
        <span>Importance</span>
        <span className="memory-edit-row">
          <input
            type="range"
            aria-label="Importance"
            min={0}
            max={1}
            step={0.05}
            value={importance}
            onChange={(event) => setImportance(Number(event.target.value))}
          />
          <output>{importance.toFixed(2)}</output>
        </span>
      </div>
      <label className="memory-field">
        Tags
        <input
          type="text"
          value={tagText}
          onChange={(event) => setTagText(event.target.value)}
        />
      </label>
      <div className="memory-actions">
        <button
          type="submit"
          className="ui-button is-quiet"
          disabled={!canSave}
        >
          Save
        </button>
        <button type="button" className="ui-button is-quiet" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
