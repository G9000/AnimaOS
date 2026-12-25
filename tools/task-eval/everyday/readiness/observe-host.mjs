import { writeFile } from 'node:fs/promises';
import { createCliDaemonClient } from '../../../../packages/cli/src/client.ts';

const probes = [
  'search_tools',
  'describe_tool',
  'read_file',
  'write_file',
  'edit_file',
  'list_dir',
  'glob',
  'grep',
  'connected_search',
  'mail_list_messages',
  'mail_create_draft',
  'calendar_list_events',
  'calendar_create_event',
  'calendar_update_event',
  'calendar_delete_event',
  'web_search',
  'web_fetch',
  'browser_observe',
  'browser_navigate',
  'browser_act',
  'browser_transfer',
  'spawn_helper',
  'spawn_helper_async',
  'spawn_helpers',
  'delegate_to_agent',
  'bash',
  'execute_code',
  'bg_start',
  'bg_wait',
  'bg_stop',
  'app_start',
  'app_send',
  'app_read',
  'app_stop',
  'acp_start',
  'acp_prompt',
  'acp_read',
  'acp_cancel',
  'acp_stop',
];

function count(object, key) {
  object[key] = (object[key] ?? 0) + 1;
}

async function observe(client) {
  const inventory = await client.capabilities();
  const agents = await client.agents.listSummaries();
  const names = new Set(inventory.tools.map((tool) => tool.name));
  const grants = Object.fromEntries(
    probes.map((name) => [
      name,
      {
        registered: names.has(name),
        configuredAgents: agents.filter((a) =>
          a.state.config.tools?.some((t) => t.name === name),
        ).length,
      },
    ]),
  );
  const connections = {};
  const mcp = { responses: 0, enabled: 0, reviewedDescriptors: 0, states: {} };
  const browser = {
    setupResponses: 0,
    available: 0,
    profileResponses: 0,
    profiles: 0,
  };
  const unavailable = {};

  async function read(label, request, summarize) {
    try {
      summarize(await request());
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 'unknown';
      count(unavailable, label + '/' + status);
    }
  }

  for (const {
    state: { id },
  } of agents) {
    const statusRequests = {
      drive: () => client.connectors.driveStatus(id),
      calendar: () => client.connectors.calendarStatus(id),
      gmail: () => client.connectors.mailStatus(id, 'gmail'),
      outlook: () => client.connectors.mailStatus(id, 'outlook'),
      email: () => client.connectors.mailStatus(id, 'email'),
    };
    for (const [kind, request] of Object.entries(statusRequests)) {
      await read(kind, request, ({ configured, connector }) => {
        const info = (connections[kind] ??= {
          responses: 0,
          configured: 0,
          states: {},
        });
        info.responses++;
        if (configured) info.configured++;
        const status = connector?.status;
        count(
          info.states,
          !connector
            ? 'none'
            : ['active', 'pairing', 'reauthRequired', 'disconnected'].includes(
                  status,
                )
              ? status
              : 'unknown',
        );
      });
    }
    await read(
      'browserSetup',
      () => client.browserScopes.setup(id),
      (setup) => {
        browser.setupResponses++;
        if (setup.available) browser.available++;
      },
    );
    await read(
      'browserProfiles',
      () => client.browserScopes.profiles(id),
      (profiles) => {
        browser.profileResponses++;
        browser.profiles += profiles.length;
      },
    );
    await read(
      'mcp',
      () => client.mcp.list(id),
      (rows) => {
        mcp.responses++;
        for (const row of rows) {
          if (row.enabled) mcp.enabled++;
          count(
            mcp.states,
            [
              'ready',
              'connected',
              'disconnected',
              'connecting',
              'failed',
              'disabled',
            ].includes(row.state)
              ? row.state
              : 'other',
          );
          mcp.reviewedDescriptors += row.reviewedTools.length;
        }
      },
    );
  }

  const { runtime } = inventory;
  const summary = {
    schemaVersion: 1,
    scope: 'localDaemonMetadata',
    observedAt: new Date().toISOString(),
    daemonVersion: runtime?.daemonVersion ?? null,
    buildRevision: runtime?.buildRevision ?? null,
    agents: agents.length,
    registeredTools: inventory.tools.length,
    uniqueNames: names.size,
    grants,
    connections,
    mcp,
    browser,
    unavailable,
    externalContentReads: null,
  };

  if (process.env.ANIMA_CAPABILITY_SNAPSHOT) {
    // Retain only the public catalog and page labels for a separate UI comparison.
    const page = {
      schemaVersion: inventory.schemaVersion,
      tools: inventory.tools.map(
        ({ name, category, description, requirements }) => ({
          name,
          category,
          description,
          requirements,
        }),
      ),
      extensions: inventory.extensions.map(
        ({ id, label, status, description }) => ({
          id,
          label,
          status,
          description,
        }),
      ),
      persistence: inventory.persistence,
      limitations: [],
    };
    await writeFile(
      process.env.ANIMA_CAPABILITY_SNAPSHOT,
      JSON.stringify(page),
      {
        flag: 'wx',
        mode: 0o600,
      },
    );
  }
  return summary;
}

try {
  const client = createCliDaemonClient({ baseUrl: 'http://127.0.0.1:8080' });
  console.log(JSON.stringify(await observe(client), null, 2));
} catch (error) {
  console.error(
    'Local owner observation failed. No fallback data.',
    error?.status ?? 'unavailable',
  );
  process.exitCode = 1;
}
