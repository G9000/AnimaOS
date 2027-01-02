import { useCallback, useState } from 'react';
import {
  DaemonHttpError,
  type Automation,
  type AutomationInput,
  type AutomationResend,
  type AutomationPatch,
} from '@animaos/sdk';

import { COMPANION_UNREACHABLE } from '../lib/approvals';
import { daemon } from '../lib/daemon-api';
import { useRenderScope } from './useRenderScope';
import { useResourceData } from './useResource';
import { useResetOnChange } from './useResetOnChange';

export interface AutomationsOptions {
  agentId: string | null;
  version: number;
  epoch: number;
  enabled: boolean;
}

export interface AutomationsView {
  automations: Automation[];
  loaded: boolean;
  error: string | null;
  errorStatus: number | null;
  refresh: () => void;
  create: (input: AutomationInput) => Promise<boolean>;
  createHeartbeat: (timeZone: string) => Promise<boolean>;
  update: (automation: Automation, patch: AutomationPatch) => Promise<boolean>;
  setEnabled: (automation: Automation, enabled: boolean) => Promise<boolean>;
  remove: (automation: Automation) => Promise<boolean>;
  undo: (automation: Automation) => Promise<boolean>;
  runNow: (automation: Automation) => Promise<boolean>;
  complete: (automation: Automation) => Promise<boolean>;
  snooze: (automation: Automation, minutes: number) => Promise<boolean>;
  resend?: (
    automation: Automation,
    input: AutomationResend,
  ) => Promise<boolean>;
}

interface AutomationsRead {
  automations: Automation[];
  loaded: boolean;
  readError: string | null;
}

const NOT_READ: AutomationsRead = {
  automations: [],
  loaded: false,
  readError: null,
};

function message(error: unknown): string {
  return error instanceof DaemonHttpError
    ? error.message
    : COMPANION_UNREACHABLE;
}

export function useAutomations({
  agentId,
  version,
  epoch,
  enabled,
}: AutomationsOptions): AutomationsView {
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionStatus, setActionStatus] = useState<number | null>(null);

  useResetOnChange([agentId], () => {
    setActionError(null);
    setActionStatus(null);
  });

  const read = useCallback(
    async (
      signal: AbortSignal,
      current: () => AutomationsRead | undefined,
    ): Promise<AutomationsRead> => {
      const shown = current() ?? NOT_READ;
      try {
        const automations = await daemon.listAutomations(agentId!, { signal });
        // Why: keep the same empty list so nothing renders again.
        return automations.length === 0 &&
          shown.loaded &&
          shown.automations.length === 0 &&
          shown.readError === null
          ? shown
          : { automations, loaded: true, readError: null };
      } catch (caught) {
        return { ...shown, loaded: true, readError: message(caught) };
      }
    },
    [agentId],
  );
  const {
    data: { automations, loaded, readError },
    refresh: load,
  } = useResourceData(agentId ? read : null, NOT_READ, {
    enabled,
    version: useRenderScope(version, epoch),
  });

  const refresh = useCallback(() => void load(), [load]);

  const act = useCallback(
    async (work: (agentId: string) => Promise<unknown>, rethrow = false) => {
      if (!agentId) return false;
      setActionError(null);
      setActionStatus(null);
      try {
        await work(agentId);
      } catch (caught) {
        if (rethrow) {
          if (
            caught instanceof DaemonHttpError &&
            (caught.status === 404 || caught.status === 409)
          )
            await load();
          throw caught;
        }
        setActionError(message(caught));
        if (caught instanceof DaemonHttpError) {
          setActionStatus(caught.status);
          if (caught.status === 404 || caught.status === 409) await load();
        }
        return false;
      }
      await load();
      return true;
    },
    [agentId, load],
  );

  const create = useCallback(
    (input: AutomationInput) => act((id) => daemon.createAutomation(id, input)),
    [act],
  );
  const createHeartbeat = useCallback(
    (timeZone: string) => act((id) => daemon.createHeartbeat(id, { timeZone })),
    [act],
  );
  const update = useCallback(
    (automation: Automation, patch: AutomationPatch) =>
      act((id) => daemon.updateAutomation(id, automation.id, patch)),
    [act],
  );
  const setEnabled = useCallback(
    (automation: Automation, value: boolean) =>
      act((id) =>
        daemon.updateAutomation(id, automation.id, { enabled: value }),
      ),
    [act],
  );
  const remove = useCallback(
    (automation: Automation) =>
      act((id) => daemon.deleteAutomation(id, automation.id)),
    [act],
  );
  const undo = useCallback(
    (automation: Automation) =>
      act((id) => daemon.deleteAutomation(id, automation.id), true),
    [act],
  );
  const runNow = useCallback(
    (automation: Automation) =>
      act((id) => daemon.runAutomationNow(id, automation.id)),
    [act],
  );

  const complete = useCallback(
    (automation: Automation) =>
      act((id) => daemon.completeAutomation(id, automation.id), true),
    [act],
  );
  const resend = useCallback(
    (automation: Automation, input: AutomationResend) =>
      act((id) => daemon.resendAutomation(id, automation.id, input), true),
    [act],
  );
  const snooze = useCallback(
    (automation: Automation, minutes: number) =>
      act((id) => daemon.snoozeAutomation(id, automation.id, minutes), true),
    [act],
  );

  return {
    automations,
    loaded,
    error: actionError ?? readError,
    errorStatus: actionError ? actionStatus : null,
    refresh,
    create,
    createHeartbeat,
    update,
    setEnabled,
    remove,
    undo,
    runNow,
    complete,
    resend,
    snooze,
  };
}
