import { useEffect, useState } from 'react';
import { daemon } from '../lib/daemon-api';
import { onSecondOpinionChange } from '../lib/second-opinion';

/** Whether replies may offer a second opinion. Off until the daemon says
 *  otherwise, so a failed read never brings the button back. */
export function useSecondOpinionOffers(online: boolean): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (!online) return;
    let live = true;
    let saved = false;
    const stop = onSecondOpinionChange((settings) => {
      saved = true;
      setEnabled(settings.enabled);
    });
    daemon.secondOpinion().then(
      (settings) => {
        // A save made while this read was on its way is newer.
        if (live && !saved) setEnabled(settings.enabled);
      },
      () => undefined,
    );
    return () => {
      live = false;
      stop();
    };
  }, [online]);
  return enabled;
}
