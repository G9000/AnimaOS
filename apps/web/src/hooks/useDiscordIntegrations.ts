import { useCallback, useSyncExternalStore } from 'react';
import {
  daemon,
  type DiscordConnector,
  type CreateDiscordConnectorInput,
  type DiscordConnectorSettings,
  type DiscordBotCheck,
} from '../lib/daemon-api';
import { createConnection } from '../lib/connection';
import { safeDiscordError } from '../lib/discord';
import { useScopedValue } from './useScopedValue';

export const DISCORD_STATUS_POLL_MS = 10_000;

const createDiscord = (agentId: string | null, online: boolean) =>
  createConnection<DiscordConnector[]>({
    empty: [],
    load: agentId && online ? () => daemon.discordConnectors(agentId) : null,
    describeError: safeDiscordError,
  });

export function useDiscordIntegrations(
  agentId: string | null,
  active = false,
  online = true,
  epoch = 0,
) {
  const discord = useScopedValue(
    () => createDiscord(agentId, online),
    agentId,
    online,
    epoch,
  );
  const { data, loading, available, busy, error } = useSyncExternalStore(
    discord.subscribe,
    discord.get,
  );
  const watch = useCallback(
    () => (active ? discord.watch(DISCORD_STATUS_POLL_MS) : () => undefined),
    [discord, active],
  );
  useSyncExternalStore(watch, discord.get);

  const change = async (
    kind: string,
    run: () => Promise<DiscordConnector | void>,
    removedId?: string,
  ) =>
    (await discord.act({
      busy: kind,
      run,
      apply: (connectors, connector) =>
        connector
          ? [...connectors.filter((c) => c.id !== connector.id), connector]
          : connectors.filter((c) => c.id !== removedId),
    })) !== null;

  return {
    connectors: data,
    loading,
    available,
    busy,
    error,
    refresh: discord.refresh,
    check: async (botToken: string): Promise<DiscordBotCheck | null> => {
      const checked = await discord.act({
        busy: 'check',
        run: () => daemon.checkDiscordBot(agentId!, botToken),
        keepsAccess: true,
      });
      return checked?.value ?? null;
    },
    configure: (
      id: string,
      settings: DiscordConnectorSettings,
      approvedUserIds: string[],
    ) =>
      change('configure', () =>
        daemon.configureDiscordConnector(
          agentId!,
          id,
          settings,
          approvedUserIds,
        ),
      ),
    create: (input: CreateDiscordConnectorInput) =>
      change('create', () => daemon.createDiscordConnector(agentId!, input)),
    activate: (id: string) =>
      change('activate', () => daemon.activateDiscordConnector(agentId!, id)),
    replace: (id: string, token: string) =>
      change('replace', () =>
        daemon.replaceDiscordCredential(agentId!, id, token),
      ),
    setEnabled: (id: string, enabled: boolean) =>
      change('enabled', () => daemon.setDiscordEnabled(agentId!, id, enabled)),
    restart: (id: string) =>
      change('restart', () => daemon.restartDiscordConnector(agentId!, id)),
    retry: (id: string) =>
      change('retry', () => daemon.retryDiscordDelivery(agentId!, id)),
    suppress: (id: string) =>
      change('suppress', () =>
        daemon.suppressDiscordUnknownDelivery(agentId!, id),
      ),
    disconnect: (id: string) =>
      change(
        'disconnect',
        () => daemon.deleteDiscordConnector(agentId!, id),
        id,
      ),
  };
}
