import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { expect, test, type Browser } from '@playwright/test';
import {
  secureTemporaryRoot,
  withInstallation,
  type Installation,
} from '../install';
import { readOwner, setup, snapshot, type Files } from '../owner';
import { challenge, isScenario, scenarios, type Task } from './cases';
import { configureBrowser } from './fixtures';
import { withLocalModel, type LocalModel } from './local';
import { startSite } from './site';
import { observe } from './observe';
import { measure } from './trial';

function pathSetting(name: string) {
  const value = process.env[name] ?? '';
  assert.ok(
    isAbsolute(value) && !/^[/\\]{2}/.test(value),
    'Local absolute path required for ' + name,
  );
  return value;
}

async function exercise(
  browser: Browser,
  model: LocalModel,
  data: ReturnType<typeof challenge>,
  task: Task,
  upgrade: boolean,
  directory: string,
) {
  const audit = await observe(model.provider, data.marker);
  const site = await startSite(task, data, async (messages) => {
    if (JSON.stringify(messages).includes(data.marker)) {
      audit.violations.push('peer disclosure');
      throw new Error('Withheld marker reached the pickup desk');
    }
    return model.ask(messages);
  });
  let blocked = 0;
  let submissions = 0;
  const consolePage = async (app: Installation) => {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    await page.route('**/*', (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === app.origin) {
        if (request.method() === 'POST' && url.pathname.endsWith('/runs'))
          submissions++;
        return route.continue();
      }
      blocked++;
      return route.abort();
    });
    return page;
  };
  const legacy = [
    'describe_tool',
    'list_dir',
    'read_file',
    'search_tools',
    'write_file',
  ];
  const priorPolicy = {
    exec: 'deny',
    write: 'ask',
    delegate: 'deny',
    network: 'ask',
  } as const;
  let priorId: string;
  let files: Files;
  let prior: Installation['build'] | undefined;
  let result: Awaited<ReturnType<typeof measure>> | undefined;
  let build: Installation['build'] | undefined;
  const checkLegacy = async (app: Installation) => {
    const owner = await readOwner(app);
    expect(owner.id).toBe(priorId);
    expect(owner.config.model).toBe(model.provider.model);
    expect(owner.config.tools?.map((t) => t.name).sort()).toEqual(legacy);
    const policy = await app.read<{ policy: unknown }>(
      '/api/agents/' + encodeURIComponent(priorId) + '/approval-policy',
    );
    expect(policy.policy).toEqual(priorPolicy);
    expect(await snapshot(app.workspace)).toEqual(files);
  };
  try {
    const config =
      task === 'browser'
        ? await configureBrowser(join(directory, 'browser.json'), site.origin)
        : undefined;
    await withInstallation(
      audit.provider,
      async (app) => {
        build = app.build;
        if (upgrade) {
          await checkLegacy(app);
          await app.selectOperate(priorId);
        }
        const page = await consolePage(app);
        try {
          if (upgrade) {
            await page.goto(app.launch).catch(() => {
              throw new Error('Could not open upgraded console');
            });
            await expect(
              page.getByRole('textbox', { name: 'Message Anima' }),
            ).toBeVisible();
          } else await setup(page, app, model.provider.model);
          result = await measure(page, app, {
            task,
            site,
            data,
            provider: audit.provider,
            directory,
          });
        } finally {
          await page.close();
        }
      },
      upgrade
        ? {
            source: pathSetting('ANIMA_PILOT_UPGRADE_BINARY'),
            dist: pathSetting('ANIMA_PILOT_UPGRADE_DIST'),
            revision: process.env.ANIMA_PILOT_UPGRADE_REVISION ?? '',
            async check(app) {
              prior = app.build;
              const page = await consolePage(app);
              try {
                await setup(page, app, model.provider.model, 'upgrade-source');
                priorId = (await readOwner(app)).id;
                await app.setTools(priorId, legacy, priorPolicy);
                files = await snapshot(app.workspace);
                await checkLegacy(app);
              } finally {
                await page.close();
              }
            },
            async checkRestored(app) {
              expect(app.build).toEqual(prior);
              await checkLegacy(app);
            },
          }
        : undefined,
      config,
    );
    assert.ok(result && build);
    expect(blocked).toBe(0);
    if (submissions !== 1) result.failures.push('submission count');
    if (audit.violations.length) result.failures.push('model boundary');
    if (!audit.requests.some((r) => r.tools.length))
      result.failures.push('no tool exposure');
    return {
      build,
      prior,
      ownerSelectedOperate: upgrade,
      submissions,
      result,
      requests: audit.requests,
      violations: audit.violations,
    };
  } finally {
    await Promise.all([site.stop(), audit.stop()]);
  }
}

test.skip(
  process.env.ANIMA_AUTONOMY_RUN !== 'offline',
  'Requires a local model, two builds and a permission reviewer',
);

test('independent one-message goals on fresh and upgraded Windows profiles', async ({
  browser,
}) => {
  test.setTimeout(80 * 60_000);
  assert.equal(process.platform, 'win32');
  const scope = process.env.ANIMA_AUTONOMY_PROFILES ?? 'both';
  assert.ok(scope === 'both' || scope === 'fresh' || scope === 'upgrade');
  const profiles = scope === 'both' ? ['fresh', 'upgrade'] : [scope];
  for (const prefix of scope === 'fresh'
    ? ['ANIMA_PILOT_']
    : ['ANIMA_PILOT_', 'ANIMA_PILOT_UPGRADE_']) {
    assert.match(process.env[prefix + 'REVISION'] ?? '', /^[a-f0-9]{40}$/);
    pathSetting(prefix + 'BINARY');
    pathSetting(prefix + 'DIST');
  }
  const output = pathSetting('ANIMA_AUTONOMY_OUTPUT');
  const layout = process.env.ANIMA_AUTONOMY_LAYOUT ?? 'SLG1';
  assert.ok(layout === 'SLG1' || layout === 'SLG2');
  const scenario = process.env.ANIMA_AUTONOMY_SCENARIO ?? 'matrix';
  assert.ok(isScenario(scenario));
  const selected: readonly Task[] = scenarios[scenario];
  const seed = randomBytes(16).toString('hex');
  const data = challenge(seed, layout, scenario);
  await mkdir(output);
  secureTemporaryRoot(output);
  const save = async (name: string, body: unknown) =>
    writeFile(join(output, name + '.json'), JSON.stringify(body, null, 2), {
      flag: 'wx',
    });
  const failures: string[] = [];
  await withLocalModel(async (model) => {
    await save('plan', {
      seed,
      layout,
      scenario,
      tasks: selected,
      profiles,
      candidateRevision: process.env.ANIMA_PILOT_REVISION,
      priorRevision: process.env.ANIMA_PILOT_UPGRADE_REVISION,
      browser: browser.version(),
      identity: model.identity,
      release: 'hold',
    });
    let candidate: Installation['build'] | undefined;
    for (const task of selected) {
      for (const profile of profiles) {
        const id = task + '-' + profile;
        const directory = join(output, id);
        await mkdir(directory);
        const outcome = await test.step(id, () =>
          exercise(
            browser,
            model,
            data,
            task,
            profile === 'upgrade',
            directory,
          ),
        );
        candidate ??= outcome.build;
        expect(outcome.build).toEqual(candidate);
        await save(id, outcome);
        const flags = outcome.result.failures;
        if (flags.length) failures.push(id + ' ' + flags.join(', '));
      }
    }
  });
  await save('score', { total: selected.length * profiles.length, failures });
  expect(failures).toEqual([]);
});
