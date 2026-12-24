import { useState } from 'react';
import type { AgentRelationship, MemoryEntity } from '@animaos/sdk';

import { DELETE_ENTITY_PROMPT } from '../../lib/memory';
import { ConfirmRow } from './memory-ui';
import { RevealedText } from './RevealedText';
import { SettingsLine, SettingsMore } from '../settings/SettingsKit';

const KIND_LABELS: Record<MemoryEntity['kind'], string> = {
  user: 'Person',
  agent: 'Companion',
  system: 'System',
  external: 'Thing',
};

/** Deleting the user entity is soft: it can come back when the companion learns about you (ruling 2). */
export const USER_ENTITY_NOTE =
  'Your companion adds this again when it learns about you.';

export function entityKey(entity: Pick<MemoryEntity, 'kind' | 'id'>): string {
  return `${entity.kind}:${entity.id}`;
}

export interface EntityListProps {
  entities: readonly MemoryEntity[];
  relationships: readonly AgentRelationship[];
  onRemove: (entity: MemoryEntity) => Promise<boolean>;
  /** Called as a removal starts, so the page knows which entity owns the
   *  error it then shows. */
  onRemoving: (entity: MemoryEntity) => void;
  /** The daemon's message for the entity whose removal failed. */
  error: { key: string; message: string } | null;
  /** After an action the daemon took, so focus can move to the heading. */
  onDone: () => void;
}

export function EntityList({
  entities,
  relationships,
  onRemove,
  onRemoving,
  error,
  onDone,
}: EntityListProps) {
  return (
    <>
      <ul className="sk-rows" aria-label="People and things">
        {entities.map((entity) => (
          <EntityRow
            key={entityKey(entity)}
            entity={entity}
            onRemove={onRemove}
            onRemoving={onRemoving}
            error={error?.key === entityKey(entity) ? error.message : null}
            onDone={onDone}
          />
        ))}
      </ul>
      {relationships.length > 0 && (
        <SettingsMore title="How they are connected" eager>
          <ul className="sk-lines" aria-label="Connections">
            {relationships.map((relationship) => (
              <SettingsLine
                as="li"
                key={relationship.id}
                label={
                  <>
                    <RevealedText text={relationship.sourceAgentName} />
                    {' → '}
                    <RevealedText text={relationship.targetAgentName} />
                    {' · '}
                    <RevealedText text={relationship.relationshipType} />
                  </>
                }
                description={
                  relationship.summary && (
                    <RevealedText text={relationship.summary} />
                  )
                }
              />
            ))}
          </ul>
        </SettingsMore>
      )}
    </>
  );
}

function EntityRow({
  entity,
  onRemove,
  onRemoving,
  error,
  onDone,
}: {
  entity: MemoryEntity;
  onRemove: EntityListProps['onRemove'];
  onRemoving: EntityListProps['onRemoving'];
  error: string | null;
  onDone: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <SettingsMore
      as="li"
      eager
      title={<RevealedText text={entity.name} />}
      description={
        entity.summary ? (
          <RevealedText text={entity.summary} />
        ) : (
          KIND_LABELS[entity.kind]
        )
      }
    >
      {entity.aliases.length > 0 && (
        <p>
          Also called{' '}
          {entity.aliases.map((alias, index) => (
            <span key={`${index}:${alias}`}>
              {index > 0 && ', '}
              <RevealedText text={alias} />
            </span>
          ))}
        </p>
      )}
      {error && (
        <p className="memory-error" role="alert">
          {error}
        </p>
      )}
      {confirming ? (
        <ConfirmRow
          prompt={DELETE_ENTITY_PROMPT}
          confirmLabel="Forget"
          onConfirm={async () => {
            if (busy) return;
            setBusy(true);
            onRemoving(entity);
            const removed = await onRemove(entity);
            setBusy(false);
            if (removed) onDone();
            else setConfirming(false);
          }}
          onKeep={() => setConfirming(false)}
        />
      ) : (
        <div className="memory-actions">
          <button
            type="button"
            className="ui-button"
            onClick={() => setConfirming(true)}
          >
            Forget
          </button>
          {entity.kind === 'user' && (
            <small className="memory-note">{USER_ENTITY_NOTE}</small>
          )}
        </div>
      )}
    </SettingsMore>
  );
}
