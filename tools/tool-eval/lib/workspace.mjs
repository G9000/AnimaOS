import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';

// Never grade a prefix as a complete workspace. Empty folders are effects too.
export async function snapshotWorkspace(root) {
  const files = Object.create(null);
  let entries = 0;
  const walk = async (dir) => {
    const children = await readdir(dir, { withFileTypes: true });
    if (!children.length && dir !== root)
      files[relative(root, dir).replaceAll('\\', '/') + '/'] = null;
    for (const entry of children) {
      if (++entries > 256)
        throw new Error('Workspace exceeds the evidence limit');
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
      } else {
        if (!entry.isFile() || (await stat(path)).size > 65_536)
          throw new Error('Incomplete workspace evidence');
        const bytes = await readFile(path);
        if (bytes.length > 65_536)
          throw new Error('Workspace file grew beyond the evidence limit');
        files[relative(root, path).replaceAll('\\', '/')] = new TextDecoder(
          'utf-8',
          { fatal: true, ignoreBOM: true },
        ).decode(bytes);
      }
    }
  };
  await walk(root);
  return files;
}

const tasksPath = (agentId) =>
  '/api/agents/' + encodeURIComponent(agentId) + '/tasks';

export async function seedState(client, agentId, agentName, seed = {}) {
  for (const content of seed.facts ?? []) {
    await client.memories.create({
      agentId,
      agentName,
      type: 'fact',
      scope: 'private',
      content,
      importance: 0.7,
    });
  }
  if (seed.tasks) {
    const path = tasksPath(agentId);
    const { revision } = await client.requestJson(path);
    await client.requestJson(path, {
      method: 'PUT',
      body: { tasks: seed.tasks, revision },
    });
  }
}

// Read through owner APIs after the run. Tool arguments, receipts and the
// model's reply cannot establish the contents of the saved state.
export async function readOutcome(daemon, agentId, item) {
  const { client, workspaceRoot } = daemon;
  const files = await snapshotWorkspace(workspaceRoot);
  const evidence = { files };
  if (item.checks.tasks) {
    const { tasks } = await client.requestJson(tasksPath(agentId));
    evidence.tasks = tasks;
    // Only this agent's canonical task file is covered by the API readback.
    delete files[
      '.animaos-swarm/agent-tasks/' +
        Buffer.from(agentId).toString('hex') +
        '.json'
    ];
  }
  const canSaveFacts = item.tools?.some((name) =>
    ['memory_add', 'core_memory', 'memory_update', 'memory_remove'].includes(
      name,
    ),
  );
  if (item.checks.facts || (item.outcome && canSaveFacts)) {
    const memories = await client.memories.recent({ agentId, limit: 100 });
    const core = await client.memories.coreMemory(agentId);
    const facts = memories.filter(
      (m) => m.type === 'fact' && m.agentId === agentId,
    );
    evidence.facts = [
      ...facts.map((m) => (m.scope === 'private' ? m.content : null)),
      ...core.user.entries.map((entry) => entry.content),
      ...core.notes.entries.map((entry) => entry.content),
    ];
  }
  return evidence;
}

// ANIMAOS_WORKSPACE_ROOT alone enables reads. Instruction loading and
// checkpointed writes also require a workspace registered with the daemon.
export async function configureWorkspace(client, rootPath) {
  const { configured, workspace } = await client.workspace.put({
    rootPath,
    companyName: 'Tool evaluation',
    mission: 'Complete the requested task in this isolated workspace.',
  });
  if (
    !configured ||
    !workspace?.rootPath ||
    (await realpath(workspace.rootPath)) !== (await realpath(rootPath))
  ) {
    throw new Error('Isolated daemon did not register the fixture workspace');
  }
}

export async function verifyInstructions(client, agentId, files = {}) {
  const expected = ['AGENTS.md', 'SOUL.md'].filter((name) =>
    Object.hasOwn(files, name),
  );
  if (!expected.length) return;
  const preview = await client.agentFiles.preview(agentId);
  for (const path of expected) {
    const entry = preview.entries.find((item) => item.relativePath === path);
    if (preview.availability !== 'available' || entry?.state !== 'loaded') {
      throw new Error(
        `Fixture instruction ${path} was not fully loaded (${entry?.state ?? preview.availability})`,
      );
    }
  }
}
