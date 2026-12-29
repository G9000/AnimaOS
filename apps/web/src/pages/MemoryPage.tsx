import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import type { MemoryType } from '@animaos/sdk';

import {
  SettingsCard,
  SettingsEmpty,
  SettingsRow,
  SettingsSection,
} from '../components/settings/SettingsKit';
import { EntityList, entityKey } from '../components/memory/EntityList';
import { MemoryCopy } from '../components/memory/ExportMenu';
import { FactList } from '../components/memory/FactList';
import { MemoryList } from '../components/memory/MemoryList';
import { CoreMemoryPanel } from '../components/memory/CoreMemoryPanel';
import { useMemory } from '../hooks/useMemory';
import { useResetOnChange } from '../hooks/useResetOnChange';
import { COMPANION_UNREACHABLE } from '../lib/approvals';
import {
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
  const [coreCount, setCoreCount] = useState<number | null>();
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
    if (!view.memories.length && !coreCount) return;
    const row = document.getElementById(`settings-memory-${targetId}`);
    if (!(row instanceof HTMLDetailsElement)) return;
    const frame = requestAnimationFrame(() => {
      opened.current = target;
      if (document.activeElement === searchRef.current) return;
      const block = row.parentElement?.closest('details');
      if (block) block.open = true;
      row.open = true;
      const summary = row.querySelector('summary');
      summary?.focus({ preventScroll: true });
      summary?.scrollIntoView?.({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [target, targetId, view.loaded, view.memories, coreCount]);
  useResetOnChange([agentId, epoch, online], () => setCoreCount(undefined));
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
    ordinary.length + facts.length + entities.length + (coreCount ?? 0);
  const ready = view.loaded && coreCount !== undefined;
  const empty = !headerError && coreCount === 0 && count === 0;

  return (
    <div className="sk-page memory-page">
      <div className="memory-summary">
        <p
          className="memory-count"
          ref={headingRef}
          tabIndex={-1}
          role="status"
        >
          {!ready
            ? LOADING_TEXT
            : searching
              ? `Showing what matches “${view.query}”`
              : count > 0
                ? `${count}${view.memories.length >= MEMORY_PAGE_LIMIT ? '+' : ''} ${count === 1 ? 'thing' : 'things'} remembered`
                : empty && MEMORY_EMPTY}
        </p>
        {view.loaded && (
          <Button
            type="button"
            className="ui-button is-quiet"
            onClick={refresh}
          >
            Refresh
          </Button>
        )}
      </div>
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
          {searching && empty && (
            <SettingsEmpty>{MEMORY_SEARCH_EMPTY}</SettingsEmpty>
          )}
          <CoreMemoryPanel
            agentId={agentId}
            epoch={epoch}
            reload={coreReload}
            filter={view.query}
            selectedId={targetId}
            onCount={setCoreCount}
          />
          {facts.length > 0 && (
            <SettingsSection title="Saved facts" part="facts">
              <SettingsCard>
                <FactList
                  facts={facts}
                  onReplace={view.replaceFact}
                  onForget={view.removeFact}
                  onDone={focusHeading}
                />
              </SettingsCard>
            </SettingsSection>
          )}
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
          {(ordinary.length > 0 || typeFilter !== 'all') && (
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
                  ordinary.length > 0 && (
                    <SettingsEmpty>{NO_TYPE_MATCH}</SettingsEmpty>
                  )
                )}
              </SettingsCard>
            </SettingsSection>
          )}
          <SettingsSection title="Manage memories" part="manage">
            <SettingsCard>
              <SettingsRow
                title="Show replaced facts"
                control={
                  <Switch
                    aria-label="Show replaced facts"
                    checked={view.includeReplaced}
                    onCheckedChange={view.setIncludeReplaced}
                  >
                    <SwitchThumb />
                  </Switch>
                }
              />
              <MemoryCopy agentId={agentId} />
            </SettingsCard>
          </SettingsSection>
        </>
      )}
    </div>
  );
}
