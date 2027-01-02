import { useEffect } from 'react';

import { APPEARANCE_CHANGED } from '../lib/appearance-preferences';
import { daemon } from '../lib/daemon-api';
import {
  applyingDaemonLook,
  localLook,
  syncLookFromDaemon,
} from '../lib/owner-look';
import { useAgentEvents } from './useAgentEvents';

const SAVE_DELAY_MS = 250;

export function useOwnerLookSync(agentId: string | null, online: boolean) {
  useEffect(() => {
    if (!online) return;
    let timer: number | undefined;
    // Why: an unsaved change here is newer than what the daemon holds.
    const load = () => {
      if (timer === undefined)
        void syncLookFromDaemon().catch(() => undefined);
    };
    load();
    const onVisible = () => {
      if (!document.hidden) load();
    };
    const onLocalChange = () => {
      if (applyingDaemonLook()) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        void daemon.setLook(localLook()).catch(() => undefined);
      }, SAVE_DELAY_MS);
    };
    window.addEventListener('focus', load);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(APPEARANCE_CHANGED, onLocalChange);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', load);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(APPEARANCE_CHANGED, onLocalChange);
      };
  }, [online]);

  useAgentEvents(online ? agentId : null, (event) => {
    if (
      event.type === 'tool.finished' &&
      event.name === 'change_look' &&
      event.status === 'success'
    )
      void syncLookFromDaemon().catch(() => undefined);
  });
}
