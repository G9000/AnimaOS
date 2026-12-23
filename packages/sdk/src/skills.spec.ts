import { describe, expect, it } from 'vitest';

import {
  createDaemonClient,
  MAX_SKILL_BODY_BYTES,
  MAX_SKILL_SUPPORTING_FILES,
  MAX_SKILL_SUPPORTING_FILE_BYTES,
  MAX_SKILL_PACKAGE_BYTES,
  SKILL_SLUG_PATTERN,
  type Skill,
  type SkillDraft,
  type SkillSupportingFile,
  type UrlSkillSource,
  type UrlSkillSourceFile,
} from './index.js';

function transport(respond: (url: string, init?: RequestInit) => Response) {
  const requests: { url: string; init?: RequestInit }[] = [];
  const client = createDaemonClient({
    baseUrl: '',
    fetch: async (url, init) => {
      requests.push({ url: String(url), init });
      return respond(String(url), init);
    },
  });
  return { skills: client.skills, requests };
}

const skill: Skill = {
  slug: 'notes',
  name: 'Notes',
  description: 'Take notes',
  enabled: true,
  status: 'active',
  approvedHash: 'a'.repeat(64),
  approvedAtMs: 1,
  updatedAtMs: 1,
};

const draft: SkillDraft = {
  id: 'file:found',
  slug: 'found',
  name: 'Found',
  description: 'd',
  body: 'b',
  source: 'file',
  proposedBy: null,
  baseHash: null,
  currentHash: null,
  stale: false,
  fileHash: 'f'.repeat(64),
  createdAtMs: 2,
  status: 'pending',
  decidedAtMs: null,
  problem: null,
};

describe('skills client', () => {
  it('selects the observed hash or explicitly leaves attribution unknown without sending evidence text', async () => {
    const { skills, requests } = transport((url) =>
      Response.json(
        url.endsWith('/feedback')
          ? { skill }
          : { observations: [], reviews: [] },
      ),
    );
    const turn = { agentId: 'a/1', sessionId: 'chat:one', runId: 'r/2' };
    const observed = {
      slug: 'notes',
      version: 'b'.repeat(64),
      privateText: 'never send',
    };
    await skills.runFeedback(turn.agentId, turn.runId);
    await skills.correctRun(turn, observed, 'later');
    await skills.correctRun(turn, null);
    await skills.correctRun(turn, observed, undefined, 'wrong_skill');
    expect(await skills.attestUse(turn, observed)).toEqual(skill);
    const runPath = '/api/agents/a%2F1/runs/r%2F2/skill-feedback';
    expect(requests.map((r) => r.url)).toEqual([
      runPath,
      runPath,
      runPath,
      runPath,
      '/api/skills/notes/feedback',
    ]);
    expect(
      requests.slice(1).map((r) => JSON.parse(String(r.init?.body))),
    ).toEqual([
      {
        sessionId: turn.sessionId,
        skill: { slug: observed.slug, version: observed.version },
        sourceRunId: 'later',
      },
      { sessionId: turn.sessionId, skill: null },
      {
        sessionId: turn.sessionId,
        skill: { slug: observed.slug, version: observed.version },
        reason: 'wrong_skill',
      },
      { ...turn, version: observed.version, ownerAttested: true },
    ]);
  });

  it('round trips URL capture provenance and literal source text without resubmitting provenance on approval', async () => {
    const capturedFile: UrlSkillSourceFile = {
      path: 'references/guide.md',
      sourceUrl: 'https://skills.example.org/research/references/guide.md',
      sha256: 'c'.repeat(64),
      sizeBytes: 45,
    };
    const urlSource: UrlSkillSource = {
      requestedUrl: 'https://example.org/skills/research',
      sourceUrl: 'https://skills.example.org/research/SKILL.md',
      observedAtMs: 1793502245000,
      packageHash: 'b'.repeat(64),
      originalSkillText:
        '\uFEFF---\r\nname: Research\r\ncustom: retained\r\n---\r\nOriginal instructions\r\n',
      coverage: 'referenced_files',
      files: [capturedFile],
    };
    const imported: SkillDraft = { ...draft, source: 'import', urlSource };
    const { skills, requests } = transport((url) => {
      if (url.startsWith('/api/skill-drafts?'))
        return Response.json({ drafts: [imported] });
      if (url.endsWith('/approve'))
        return Response.json({
          skill,
          draft: { ...imported, status: 'approved' },
        });
      return Response.json({ draft: { ...imported, status: 'rejected' } });
    });

    expect((await skills.drafts({ status: 'pending' }))[0].urlSource).toEqual(
      urlSource,
    );
    const approved = await skills.approveDraft(imported.id, {
      body: 'Reviewed instructions',
    });
    expect(approved.draft.urlSource).toEqual(urlSource);
    expect((await skills.rejectDraft(imported.id)).urlSource).toEqual(
      urlSource,
    );
    expect(JSON.parse(String(requests[1].init?.body))).toEqual({
      body: 'Reviewed instructions',
    });
    expect(requests[2].init?.body).toBeUndefined();
  });

  it('keeps legacy and GitHub draft responses compatible when URL capture metadata is absent', async () => {
    const githubDraft: SkillDraft = {
      ...draft,
      id: 'skd_github',
      source: 'import',
      githubSource: {
        repository: 'example/notes',
        commit: '1'.repeat(40),
        path: 'skills/notes',
        sourceUrl: `https://github.com/example/notes/tree/${'1'.repeat(40)}/skills/notes`,
        packageHash: 'a'.repeat(64),
        ignoredPaths: ['.gitignore'],
        originalSkillText:
          '---\r\nname: Notes\r\n---\r\nOriginal instructions\r\n',
      },
    };
    const { skills } = transport(() =>
      Response.json({ drafts: [draft, githubDraft] }),
    );
    const result = await skills.drafts({ status: 'pending' });
    expect(result).toEqual([draft, githubDraft]);
    expect(result[0].urlSource).toBeUndefined();
    expect(result[1].urlSource).toBeUndefined();
    expect(result[1].githubSource).toEqual(githubDraft.githubSource);
  });

  it('preserves supporting files on saves and draft approvals', async () => {
    const { skills, requests } = transport(() =>
      Response.json({ skill, draft }),
    );
    const files = [
      { path: 'templates/note.md', content: '<p>literal template</p>' },
    ];
    await skills.save('notes', {
      name: 'Notes',
      description: 'Take notes',
      body: 'Use template',
      files,
    });
    await skills.approveDraft('skd_1', {
      body: 'Reviewed body',
      files,
    });
    expect(JSON.parse(String(requests[0].init?.body)).files).toEqual(files);
    expect(JSON.parse(String(requests[1].init?.body)).files).toEqual(files);
  });

  it('round trips full package text and binary assets through reads, saves, approvals and imports', async () => {
    const files: SkillSupportingFile[] = [
      { path: 'requirements.txt', content: 'httpx==0.28.1\n' },
      { path: '.skillignore', content: 'tests/\n' },
      { path: 'assets/image.png', content: 'AAH+/w==', encoding: 'base64' },
      ...Array.from({ length: 40 }, (_, index) => ({
        path: `engine/lib/module-${index}.py`,
        content: `value = ${index}\n`,
      })),
    ];
    const imported = { ...draft, files, source: 'import' as const };
    const file = {
      hash: 'b'.repeat(64),
      name: skill.name,
      description: skill.description,
      body: 'Use the engine',
      problem: null,
      files,
    };
    const { skills, requests } = transport((url, init) => {
      if (url.startsWith('/api/skill-drafts?'))
        return Response.json({ drafts: [imported] });
      if (url.endsWith('/import')) return Response.json({ draft: imported });
      if (!init?.method) return Response.json({ skill, file });
      return Response.json({ skill, draft: imported });
    });
    expect((await skills.get('notes')).file?.files).toEqual(files);
    expect((await skills.drafts({ status: 'pending' }))[0].files).toEqual(
      files,
    );
    await skills.save('notes', {
      name: 'Notes',
      description: 'Take notes',
      body: 'Use the engine',
      files,
    });
    await skills.approveDraft('skd_1', { files });
    const result = await skills.importFile(
      new Blob([
        '---\nname: Notes\ndescription: Take notes\n---\nUse the engine',
      ]),
      { files },
    );
    expect(result.files).toEqual(files);
    expect(JSON.parse(String(requests[2].init?.body)).files).toEqual(files);
    expect(JSON.parse(String(requests[3].init?.body)).files).toEqual(files);
    const multipart = requests[4].init?.body;
    expect(multipart).toBeInstanceOf(FormData);
    expect(JSON.parse(String((multipart as FormData).get('files')))).toEqual(
      files,
    );
  });

  it('lists, reads, saves, toggles, removes, and approves skills', async () => {
    const { skills, requests } = transport((url, init) => {
      if (init?.method === 'DELETE')
        return Response.json({
          deleted: true,
          trashPath: '.anima-trash/skills/notes-1',
        });
      if (url.endsWith('/api/skills'))
        return Response.json({ skills: [skill] });
      if (!init?.method) return Response.json({ skill, file: null });
      return Response.json({ skill });
    });

    expect(await skills.list()).toEqual([skill]);
    expect(await skills.get('notes')).toEqual({ skill, file: null });
    expect(
      await skills.save('notes', {
        name: 'Notes',
        description: 'Take notes',
        body: 'b',
      }),
    ).toEqual(skill);
    await skills.setEnabled('notes', false);
    expect(await skills.remove('notes')).toEqual({
      trashPath: '.anima-trash/skills/notes-1',
    });
    await skills.approve('notes', 'c'.repeat(64));

    expect(
      requests.map(({ url, init }) => [init?.method ?? 'GET', url, init?.body]),
    ).toEqual([
      ['GET', '/api/skills', undefined],
      ['GET', '/api/skills/notes', undefined],
      [
        'PUT',
        '/api/skills/notes',
        JSON.stringify({ name: 'Notes', description: 'Take notes', body: 'b' }),
      ],
      ['PATCH', '/api/skills/notes', JSON.stringify({ enabled: false })],
      ['DELETE', '/api/skills/notes', undefined],
      [
        'POST',
        '/api/skills/notes/approve',
        JSON.stringify({ hash: 'c'.repeat(64) }),
      ],
    ]);
  });

  it('lists, approves, and rejects drafts with encoded ids', async () => {
    const { skills, requests } = transport((url) => {
      if (url.startsWith('/api/skill-drafts?'))
        return Response.json({ drafts: [draft] });
      if (url.endsWith('/approve'))
        return Response.json({
          skill,
          draft: { ...draft, status: 'approved' },
        });
      return Response.json({ draft: { ...draft, status: 'rejected' } });
    });

    expect(await skills.drafts({ status: 'pending' })).toEqual([draft]);
    const approved = await skills.approveDraft('file:found', {
      hash: draft.fileHash!,
    });
    expect(approved.skill).toEqual(skill);
    expect((await skills.rejectDraft('skd_1')).status).toBe('rejected');
    await skills.approveDraft('skd_2');

    expect(requests.map(({ url, init }) => [url, init?.body])).toEqual([
      ['/api/skill-drafts?status=pending', undefined],
      [
        '/api/skill-drafts/file%3Afound/approve',
        JSON.stringify({ hash: draft.fileHash }),
      ],
      ['/api/skill-drafts/skd_1/reject', undefined],
      ['/api/skill-drafts/skd_2/approve', JSON.stringify({})],
    ]);
  });

  it('imports a SKILL.md as multipart form data', async () => {
    const { skills, requests } = transport(() =>
      Response.json({ draft: { ...draft, source: 'import' } }, { status: 201 }),
    );

    const imported = await skills.importFile(
      new Blob(['---\nname: n\n---\n\nb'], { type: 'text/markdown' }),
      {
        filename: 'SKILL.md',
        slug: 'chosen',
        files: [{ path: 'templates/note.md', content: 'Reviewed template' }],
      },
    );

    expect(imported.source).toBe('import');
    const body = requests[0].init?.body;
    expect(requests[0].url).toBe('/api/skills/import');
    expect(body).toBeInstanceOf(FormData);
    const form = body as FormData;
    expect((form.get('file') as File).name).toBe('SKILL.md');
    expect(form.get('slug')).toBe('chosen');
    expect(JSON.parse(String(form.get('files')))).toEqual([
      { path: 'templates/note.md', content: 'Reviewed template' },
    ]);
    expect(
      new Headers(requests[0].init?.headers).get('content-type'),
    ).toBeNull();
  });

  it('exports the daemon limits', () => {
    expect(MAX_SKILL_BODY_BYTES).toBe(32 * 1024);
    expect(MAX_SKILL_SUPPORTING_FILES).toBe(256);
    expect(MAX_SKILL_SUPPORTING_FILE_BYTES).toBe(8 * 1024 * 1024);
    expect(MAX_SKILL_PACKAGE_BYTES).toBe(32 * 1024 * 1024);
    expect(SKILL_SLUG_PATTERN.test('weekly-review')).toBe(true);
    expect(SKILL_SLUG_PATTERN.test('-x')).toBe(false);
  });
});
