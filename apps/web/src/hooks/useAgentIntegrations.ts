import { useMemo, useSyncExternalStore } from 'react';

import { createConnection } from '../lib/connection';
import { daemon, type TelegramConnector } from '../lib/daemon-api';
import { safeIntegrationError } from '../lib/telegram';
import { useScopedValue } from './useScopedValue';

type ConnectorBusy =
  'connect' | 'replace' | 'approve' | 'restart' | 'disconnect';

const createTelegram = (agentId: string | null, online: boolean) =>
  createConnection<TelegramConnector[]>({
    empty: [],
    load:
      agentId && online
        ? async () => (await daemon.listConnectors(agentId)).connectors
        : null,
    describeError: safeIntegrationError,
    rereadAfterAction: false,
  });

function telegramActions(
  telegram: ReturnType<typeof createTelegram>,
  agentId: string | null,
) {
  const save = async (
    busy: ConnectorBusy,
    run: () => Promise<{ connector: TelegramConnector }>,
  ) =>
    (await telegram.act({
      busy,
      run,
      apply: (connectors, { connector }) => [
        ...connectors.filter((item) => item.id !== connector.id),
        connector,
      ],
    })) !== null;
  return {
    connectTelegram: (token: string) =>
      save('connect', () => daemon.createTelegramConnector(agentId!, token)),
    replaceTelegram: (connectorId: string, token: string) =>
      save('replace', () =>
        daemon.replaceTelegramCredential(agentId!, connectorId, token),
      ),
    approvePairing: (connectorId: string, chatId: string) =>
      save('approve', () =>
        daemon.approveTelegramPairing(agentId!, connectorId, chatId),
      ),
    restartTelegram: (connectorId: string) =>
      save('restart', () =>
        daemon.restartTelegramConnector(agentId!, connectorId),
      ),
    disconnectTelegram: async (connectorId: string) =>
      (await telegram.act({
        busy: 'disconnect' satisfies ConnectorBusy,
        run: () => daemon.deleteTelegramConnector(agentId!, connectorId),
        apply: (connectors) =>
          connectors.filter((item) => item.id !== connectorId),
      })) !== null,
  };
}

export function useAgentIntegrations(
  agentId: string | null,
  online = true,
  epoch = 0,
) {
  const telegram = useScopedValue(
    () => createTelegram(agentId, online),
    agentId,
    online,
    epoch,
  );
  const { data, loading, busy, error } = useSyncExternalStore(
    telegram.subscribe,
    telegram.get,
  );
  const actions = useMemo(
    () => telegramActions(telegram, agentId),
    [telegram, agentId],
  );
  return {
    connectors: data,
    loading,
    connectorBusy: busy as ConnectorBusy | null,
    connectorError: error,
    refresh: telegram.refresh,
    ...actions,
  };
}
