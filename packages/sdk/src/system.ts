import type { DaemonClient } from './client.js';

export type SystemAction =
  'start' | 'stop' | 'restart' | 'quit' | 'update' | 'check-update' | 'cancel';

/** The work a drain waits for, by kind. */
export interface SystemInFlight {
  chatRuns: number;
  queuedRuns: number;
  swarmRuns: number;
  helperRuns: number;
  jobs: number;
  backgroundProcesses: number;
  appSessions: number;
  acpSessions: number;
  /** Additional native work categories are absent on older daemons. */
  memoryReviews?: number;
  skillEvaluations?: number;
  taskRegressions?: number;
  doctorRepairs?: number;
  standingIntentChanges?: number;
  executionJobs?: number;
  mcpOperations?: number;
  browserProfileLogins?: number;
}

/** What the server is doing, tagged by `kind`. */
export type SystemState =
  | { kind: 'starting' }
  | { kind: 'running' }
  | { kind: 'draining'; action: SystemAction; inFlight: SystemInFlight }
  | { kind: 'stopping' }
  | { kind: 'stopped' }
  | { kind: 'crashed'; message: string; retryInSecs: number }
  | { kind: 'updating'; stage: string };

export interface SystemUpdate {
  /** Present only for Windows installations configured for signed updates. */
  channel?: 'preview' | 'stable';
  /** Background check, download or verification in progress. */
  stage?: string | null;
  /** The newer version that can be installed, if any. */
  available: string | null;
  lastError: string | null;
}

/** The Anima app supervisor's status, as it sends it. */
export interface SupervisorStatusJson {
  version: string;
  state: SystemState;
  serverUrl: string;
  workspace: string | null;
  workspaceProblem: string | null;
  dataDir: string;
  autostart: boolean;
  /** The server's connectors, when it could be asked. */
  connectors: number | null;
  /** The action under way; `cancel` until the server confirms its drain ended. */
  pending: SystemAction | null;
  update: SystemUpdate;
}

/** `{ supervised: false }` when the daemon runs without the Anima app. */
export type SystemStatus =
  | { supervised: false; version: string }
  | ({ supervised?: true } & SupervisorStatusJson);

export interface SystemActionOptions {
  /** Skip waiting for running work to finish. */
  force?: boolean;
  /** Only install the version the owner approved. */
  expectedVersion?: string;
}

export class SystemClient {
  constructor(private readonly client: DaemonClient) {}

  status(): Promise<SystemStatus> {
    return this.client.requestJson('/api/system', {
      headers: { 'cache-control': 'no-store' },
    });
  }

  action(
    action: SystemAction,
    options: SystemActionOptions = {},
  ): Promise<SystemStatus> {
    const { force, expectedVersion } = options;
    return this.client.requestJson(`/api/system/actions/${action}`, {
      method: 'POST',
      headers: { 'cache-control': 'no-store' },
      ...(force === undefined && expectedVersion === undefined
        ? {}
        : { body: { force, expectedVersion } }),
    });
  }

  /** Turns start at login on or off; answers the status with the new `autostart`. */
  setAutostart(enabled: boolean): Promise<SystemStatus> {
    return this.client.requestJson('/api/system/autostart', {
      method: 'PUT',
      headers: { 'cache-control': 'no-store' },
      body: { enabled },
    });
  }
}
