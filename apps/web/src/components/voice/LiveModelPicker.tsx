import { useState, useSyncExternalStore } from 'react';
import type { LiveModel, LiveModels } from '@animaos/sdk';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/react/select';
import { daemon } from '../../lib/daemon-api';
import { readLiveModel, saveLiveModel } from '../../lib/voice-preference';
import { PhosphorIcon } from '../PhosphorIcon';

function createModelList() {
  let list: LiveModels | undefined;
  return {
    read: () => list,
    watch(changed: () => void) {
      const controller = new AbortController();
      // Why: a plain voice server has no list. Live then uses its loaded model.
      const unlisted = () => {};
      daemon.speech.liveModels({ signal: controller.signal }).then((found) => {
        if (controller.signal.aborted) return;
        list = found;
        changed();
      }, unlisted);
      return () => controller.abort();
    },
  };
}

export function useLiveModels() {
  const [store] = useState(createModelList);
  const list = useSyncExternalStore(store.watch, store.read);
  const [picked, setPicked] = useState(readLiveModel);
  const ready = (id?: string | null) =>
    list?.models.find((model) => model.id === id && model.installed);
  return {
    models: list?.models ?? [],
    model: ready(picked) ?? ready(list?.active),
    choose(id: string) {
      setPicked(id);
      saveLiveModel(id);
    },
  };
}

function about({ detail, installed, tasks }: LiveModel) {
  return [
    detail,
    installed ? '' : 'Not downloaded.',
    tasks ? '' : 'Can’t send tasks.',
  ]
    .filter(Boolean)
    .join(' ');
}

export function LiveModelPicker({
  models,
  model,
  onChoose,
}: {
  models: readonly LiveModel[];
  model: LiveModel;
  onChoose: (id: string) => void;
}) {
  return (
    <Select
      items={models.map(({ id, name }) => ({ value: id, label: name }))}
      value={model.id}
      onValueChange={(id, details) => {
        if (details.source === 'agent') return details.cancel();
        if (typeof id === 'string') onChoose(id);
      }}
    >
      <SelectTrigger className="live-model" aria-label="Voice model">
        <SelectValue />
        <PhosphorIcon name="down" size={16} />
      </SelectTrigger>
      <SelectContent
        className="ph-dark live-model-menu"
        align="start"
        sideOffset={8}
        collisionPadding={12}
      >
        {models.map((item) => (
          <SelectItem
            key={item.id}
            value={item.id}
            label={item.name}
            aria-label={item.name}
            aria-description={`${about(item)} Uses about ${item.memoryGib} GB of graphics memory.`}
            disabled={!item.installed}
            className="live-model-item"
          >
            <span className="live-model-name">
              {item.name}
              <span className="live-model-size">{item.memoryGib} GB</span>
              <SelectItemIndicator>
                <PhosphorIcon name="check" size={14} />
              </SelectItemIndicator>
            </span>
            <small>{about(item)}</small>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
