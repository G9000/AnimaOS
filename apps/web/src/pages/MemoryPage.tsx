import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import type { CoreMemory, MemoryType } from '@animaos/sdk';

import {
  SettingsCard,
  SettingsEmpty,
  SettingsSection,
} from '../components/settings/SettingsKit';
import { EntityList, entityKey } from '../components/memory/EntityList';
import { MemoryCopy } from '../components/memory/ExportMenu';
import { FactList } from '../components/memory/FactList';
import { MemoryList } from '../components/memory/MemoryList';
import { CoreMemoryPanel } from '../components/memory/CoreMemoryPanel';
import { useMemory } from '../hooks/useMemory';
import { useLatest } from '../hooks/useLatest';
import { useResetOnChange } from '../hooks/useResetOnChange';
import { daemon } from '../lib/daemon-api';
import { COMPANION_UNREACHABLE } from '../lib/approvals';
import {
  FACTS_EMPTY,
  MEMORY_EMPTY,
  MEMORY_PAGE_LIMIT,
  MEMORY_SEARCH_EMPTY,
  MEMORY_SORT_LABELS,
  MEMORY_TYPES,
  MEMORY_TYPE_LABELS,
  coreBlockLabel,
  describeFact,
  filterByType,
  groupFacts,
  sortMemories,
  type MemorySort,
} from '../lib/memory';

export interface MemoryPageProps {
  /** The companion. */
  agentId: string;
  agentName: string;
  online: boolean;
  /** `LiveState.epoch`: a snapshot or resync reads again. */
  epoch: number;
  target?: { id: string; query: string };
}

const TYPE_OPTIONS = ['all', ...MEMORY_TYPES] as const;
const LOADING_TEXT = 'Loading memory…';
const NO_TYPE_MATCH = 'No memories of this type.';

/** Spec §15.4: what the companion remembers, with edit and delete. Model
 *  text renders only through `RevealedText`. */
export function MemoryPage({
  agentId,
  agentName,
  online,
  epoch,
  target,
}: MemoryPageProps) {
  const view = useMemory({
    agentId,
    epoch,
    enabled: online,
    requestedSearch: target,
  });
  const [searchText, setSearchText] = useState('');
  const [typeFilter, setTypeFilter] = useState<MemoryType | 'all'>('all');
  const [pickedSort, setPickedSort] = useState<MemorySort | null>(null);
  const [removingEntity, setRemovingEntity] = useState<string | null>(null);
  // Entries in the two always-on blocks, for their tabs' counts; the panel
  // keeps them current after edits. Refresh reads the blocks again too.
  const [coreEntries, setCoreEntries] = useState({ user: 0, notes: 0 });
  const [coreReload, setCoreReload] = useState(0);
  const headingRef = useRef<HTMLParagraphElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const opened = useRef<MemoryPageProps['target']>(undefined);
  useResetOnChange([target], () => {
    if (!target) return;
    setSearchText(target.query);
    setTypeFilter('all');
    setPickedSort(null);
  });
  const targetId = target?.query === view.query ? target.id : undefined;
  useEffect(() => {
    if (!targetId || opened.current === target || !view.loaded) return;
    if (!view.memories.length && !coreEntries.user && !coreEntries.notes) return;
    const row = document.getElementById(`settings-memory-${targetId}`);
    if (!(row instanceof HTMLDetailsElement)) return;
    const frame = requestAnimationFrame(() => {
      opened.current = target;
      if (document.activeElement === searchRef.current) return;
      row.open = true;
      const summary = row.querySelector('summary');
      summary?.focus({ preventScroll: true });
      summary?.scrollIntoView?.({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [target, targetId, view.loaded, view.memories, coreEntries]);
  useResetOnChange([agentId, epoch], () =>
    setCoreEntries({ user: 0, notes: 0 }),
  );
  const countCore = (memory: CoreMemory) =>
    setCoreEntries({
      user: memory.user.entries.length,
      notes: memory.notes.entries.length,
    });
  const latestCountCore = useLatest(countCore);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    daemon.coreMemory(agentId, { signal: controller.signal }).then(
      (memory) => {
        if (!controller.signal.aborted) latestCountCore.current(memory);
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [agentId, epoch, online, coreReload, latestCountCore]);
  const refresh = () => {
    view.refresh();
    setCoreReload((value) => value + 1);
  };

  const searching = view.query !== '';
  const sort: MemorySort = searching
    ? (pickedSort ?? 'relevance')
    : pickedSort && pickedSort !== 'relevance'
      ? pickedSort
      : 'newest';
  const focusHeading = () => headingRef.current?.focus();

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    view.search(searchText.trim());
  };

  // A refused removal belongs to its entity: it shows beside
  // it and nowhere else.
  const entityRefused =
    removingEntity !== null &&
    view.error !== null &&
    view.entities.some((entity) => entityKey(entity) === removingEntity);
  const entityError =
    entityRefused && removingEntity && view.error
      ? { key: removingEntity, message: view.error }
      : null;
  const headerError = entityRefused ? null : view.error;

  if (!online) {
    return (
      <div className="memory-page">
        <p className="memory-empty" role="status">
          {COMPANION_UNREACHABLE}
        </p>
      </div>
    );
  }

  // Always-on entries have their own rows; the list holds everything else.
  const ordinary = view.memories.filter(
    (memory) => coreBlockLabel(memory.tags) === null,
  );
  const shown = sortMemories(filterByType(ordinary, typeFilter), sort);
  // The daemon searches memories; what is listed whole is searched here.
  const words = view.query.toLowerCase();
  const has = (...texts: (string | null | undefined)[]) =>
    texts.some((text) => text?.toLowerCase().includes(words));
  const groups = groupFacts(view.facts);
  const facts = [...groups.preferences, ...groups.about].filter((fact) => {
    const described = describeFact(fact);
    return has(described.label, described.value);
  });
  const entities = view.entities.filter((entity) =>
    has(entity.name, entity.summary, ...entity.aliases),
  );
  const count =
    ordinary.length +
    view.facts.length +
    view.entities.length +
    coreEntries.user +
    coreEntries.notes;

  return (
    <div className="sk-page memory-page">
      <p className="memory-count" ref={headingRef} tabIndex={-1} role="status">
        {!view.loaded
          ? LOADING_TEXT
          : searching
            ? `Showing what matches “${view.query}”`
            : count === 0
              ? MEMORY_EMPTY
              : `${count}${view.memories.length >= MEMORY_PAGE_LIMIT ? '+' : ''} ${count === 1 ? 'thing' : 'things'} remembered`}
      </p>
      {headerError && (
        <p className="memory-error" role="alert">
          {headerError}
        </p>
      )}
      {view.loaded && (
        <>
          <form
            className="sk-inline-form memory-search"
            role="search"
            onSubmit={submitSearch}
          >
            <Input
              ref={searchRef}
              type="search"
              className="field"
              aria-label="Find a memory"
              placeholder="Find a memory"
              value={searchText}
              onValueChange={setSearchText}
            />
            <Button type="submit" className="ui-button">
              Find
            </Button>
            {searching && (
              <Button
                type="button"
                className="ui-button is-quiet"
                onClick={() => {
                  setSearchText('');
                  view.search('');
                  searchRef.current?.focus();
                }}
              >
                Clear
              </Button>
            )}
          </form>
          <SettingsSection
            title="About you"
            part="about"
            action={
              <label className="memory-replaced-toggle">
                <input
                  type="checkbox"
                  checked={view.includeReplaced}
                  onChange={(event) =>
                    view.setIncludeReplaced(event.target.checked)
                  }
                />{' '}
                Show replaced
              </label>
            }
          >
            <SettingsCard>
              <CoreMemoryPanel
                agentId={agentId}
                epoch={epoch}
                reload={coreReload}
                blocks={['user']}
                filter={view.query}
                selectedId={targetId}
                onChange={countCore}
              />
              {facts.length > 0 ? (
                <FactList
                  facts={facts}
                  onReplace={view.replaceFact}
                  onForget={view.removeFact}
                  onDone={focusHeading}
                />
              ) : (
                !searching &&
                coreEntries.user === 0 && (
                  <SettingsEmpty>{FACTS_EMPTY}</SettingsEmpty>
                )
              )}
            </SettingsCard>
          </SettingsSection>
          {(entities.length > 0 ||
            (!searching && view.relationships.length > 0)) && (
            <SettingsSection title="People and things" part="people">
              <SettingsCard>
                <EntityList
                  entities={entities}
                  relationships={searching ? [] : view.relationships}
                  onRemove={view.removeEntity}
                  onRemoving={(entity) => setRemovingEntity(entityKey(entity))}
                  error={entityError}
                  onDone={focusHeading}
                />
              </SettingsCard>
            </SettingsSection>
          )}
          <SettingsSection
            title={`What ${agentName} noticed`}
            part="noticed"
            action={
              (ordinary.length > 1 || typeFilter !== 'all') && (
                <>
                  <select
                    aria-label="Filter memories by type"
                    className="field"
                    value={typeFilter}
                    onChange={(event) =>
                      setTypeFilter(event.target.value as typeof typeFilter)
                    }
                  >
                    {TYPE_OPTIONS.map((type) => (
                      <option key={type} value={type}>
                        {type === 'all'
                          ? 'Everything'
                          : MEMORY_TYPE_LABELS[type]}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Sort memories"
                    className="field"
                    value={sort}
                    onChange={(event) =>
                      setPickedSort(event.target.value as MemorySort)
                    }
                  >
                    {(searching
                      ? ([
                          'relevance',
                          'newest',
                          'oldest',
                          'importance',
                        ] as const)
                      : (['newest', 'oldest', 'importance'] as const)
                    ).map((option) => (
                      <option key={option} value={option}>
                        {MEMORY_SORT_LABELS[option]}
                      </option>
                    ))}
                  </select>
                </>
              )
            }
          >
            <SettingsCard>
              <CoreMemoryPanel
                agentId={agentId}
                epoch={epoch}
                reload={coreReload}
                blocks={['notes']}
                filter={view.query}
                selectedId={targetId}
                onChange={countCore}
              />
              {shown.length > 0 ? (
                <MemoryList
                  memories={shown}
                  facts={view.facts}
                  onEdit={view.edit}
                  onDelete={view.remove}
                  onTrace={view.trace}
                  onDone={focusHeading}
                />
              ) : (
                (searching || ordinary.length > 0) && (
                  <SettingsEmpty>
                    {ordinary.length === 0
                      ? MEMORY_SEARCH_EMPTY
                      : NO_TYPE_MATCH}
                  </SettingsEmpty>
                )
              )}
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title="Keep a copy">
            <SettingsCard>
              <MemoryCopy agentId={agentId} />
            </SettingsCard>
          </SettingsSection>
          <div className="sk-actions">
            <Button
              type="button"
              className="ui-button is-quiet"
              onClick={refresh}
            >
              Refresh
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
