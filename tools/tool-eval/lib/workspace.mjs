import { realpath } from 'node:fs/promises';

// ANIMAOS_WORKSPACE_ROOT alone enables reads. Instruction loading and
// checkpointed writes also require a workspace registered with the daemon.
export async function configureWorkspace(client, rootPath) {
  const { configured, workspace } = await client.workspace.put({
    rootPath,
    companyName: 'Tool evaluation',
    mission: 'Complete the requested task in this isolated workspace.',
  });
  if (!configured || !workspace?.rootPath || await realpath(workspace.rootPath) !== await realpath(rootPath)) {
    throw new Error('Isolated daemon did not register the fixture workspace');
  }
}

export async function verifyInstructions(client, agentId, files = {}) {
  const expected = ['AGENTS.md', 'SOUL.md'].filter((name) => Object.hasOwn(files, name));
  if (!expected.length) return;
  const preview = await client.agentFiles.preview(agentId);
  for (const path of expected) {
    const entry = preview.entries.find((item) => item.relativePath === path);
    if (preview.availability !== 'available' || entry?.state !== 'loaded') {
      throw new Error(`Fixture instruction ${path} was not fully loaded (${entry?.state ?? preview.availability})`);
    }
  }
}
