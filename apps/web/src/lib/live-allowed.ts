import { useSyncExternalStore } from 'react';
import { daemon } from './daemon-api';
import { createResource } from './resource';

const allowed = createResource(async (signal) => {
  const { enabled } = await daemon.speech.liveModels({ signal });
  return enabled;
});

const subscribe = (notify: () => void) => allowed.subscribe(notify, undefined);
const read = () => allowed.get().data ?? false;

export function useLiveAllowed() {
  return useSyncExternalStore(subscribe, read);
}
