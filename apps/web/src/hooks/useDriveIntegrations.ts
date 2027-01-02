import { useSyncExternalStore } from 'react';
import {
  daemon,
  type DriveStatus,
  type ConnectDriveInput,
} from '../lib/daemon-api';
import { createConnection } from '../lib/connection';
import {
  googleDriveConsentUrl,
  INVALID_DRIVE_CONSENT,
  safeDriveError,
} from '../lib/drive-selection';
import { useLatest } from './useLatest';
import { useScopedValue } from './useScopedValue';

export const DRIVE_CONSENT_POLL_MS = 15_000;
const MAX_CONSENT_POLLS = 40;

interface Drive {
  status: DriveStatus | null;
  consentUrl: string | null;
}

const createDrive = (agentId: string | null, online: boolean) =>
  createConnection<Drive>({
    empty: { status: null, consentUrl: null },
    load:
      agentId && online
        ? async (current) => {
            const status = await daemon.driveStatus(agentId);
            const waiting = status.connector?.status === 'pairing';
            return {
              status,
              consentUrl: waiting ? current().consentUrl : null,
            };
          }
        : null,
    describeError: safeDriveError,
    withoutAccess: (drive) => ({ ...drive, consentUrl: null }),
    poll: {
      everyMs: DRIVE_CONSENT_POLL_MS,
      limit: MAX_CONSENT_POLLS,
      key: ({ status, consentUrl }) =>
        status?.connector?.status === 'pairing'
          ? JSON.stringify([status.connector.id, consentUrl])
          : null,
    },
  });

export function useDriveIntegrations(
  agentId: string | null,
  online = true,
  epoch = 0,
  disabled = false,
) {
  const drive = useScopedValue(
    () => createDrive(agentId, online),
    agentId,
    online,
    epoch,
  );
  const allowed = useLatest(!disabled);
  const { data, loading, available, busy, error } = useSyncExternalStore(
    drive.subscribe,
    drive.get,
  );
  return {
    ...data,
    loading,
    available,
    busy: busy !== null,
    error,
    refresh: drive.refresh,
    connect: async (input: ConnectDriveInput) =>
      allowed.current &&
      (await drive.act({
        busy: 'connect',
        run: async () => {
          const result = await daemon.connectDrive(agentId!, input);
          const consentUrl = googleDriveConsentUrl(result.consentUrl);
          if (!consentUrl) throw new Error(INVALID_DRIVE_CONSENT);
          return { connector: result.connector, consentUrl };
        },
        apply: (_, { connector, consentUrl }) => ({
          status: { configured: true, connector },
          consentUrl,
        }),
      })) !== null,
    disconnect: async (connectorId: string) =>
      allowed.current &&
      (await drive.act({
        busy: 'disconnect',
        run: () => daemon.disconnectDrive(agentId!, connectorId),
      })) !== null,
  };
}
