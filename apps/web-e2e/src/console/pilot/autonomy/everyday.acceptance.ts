import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { expect, test } from '@playwright/test';
import { secureTemporaryRoot, withInstallation } from '../install';
import { groups, loadSuite, redact, withUsage, type Report } from './everyday';
import { withLocalModel } from './local';

const set = process.env.ANIMA_EVERYDAY_SET;

test.skip(
  process.env.ANIMA_AUTONOMY_RUN !== 'offline' || !set,
  'Requires a local model, an installed build and a chosen task set',
);

// The first row in each pair is the score. The second repeats the same setup.
test('everyday tasks with the local model on an installed build', async () => {
  test.setTimeout(30 * 60_000);
  const output = process.env.ANIMA_AUTONOMY_OUTPUT ?? '';
  assert.ok(isAbsolute(output));
  const suite = await loadSuite(set, process.env.ANIMA_EVERYDAY_RELEASE);
  await mkdir(output);
  secureTemporaryRoot(output);
  const results: ReturnType<typeof redact>[] = [];
  await withLocalModel(async (model) => {
    const relay = await withUsage(model.provider);
    try {
      await withInstallation(relay.provider, async (app) => {
        const { agent } = await app.create<{
          agent: { state: { id: string } };
        }>('/api/agents', {
          name: 'Everyday tasks',
          provider: model.provider.id,
          model: model.provider.model,
          system:
            "Complete the user's isolated task using the permitted fixture tools. Preserve unrelated contents.",
          tools: [],
          plugins: [],
          settings: {
            maxTokens: 2048,
            maxToolIterations: 12,
            maxRetries: 0,
            executionLimits: {
              maxInputTokens: 200_000,
              maxOutputTokens: 24_000,
              maxTotalTokens: 224_000,
              maxWallTimeMs: 120_000,
              maxModelAttempts: 60,
              maxToolCalls: 60,
              maxRetries: 0,
            },
          },
        });
        const { configuration } = await app.read<{
          configuration: { agentId: string; configDigest: string };
        }>(
          '/api/task-regression-configs/' + encodeURIComponent(agent.state.id),
        );
        for (const [index, group] of groups(suite).entries()) {
          const saved = await app.create<{
            suite: { id: string; digest: string };
          }>('/api/task-regression-suites', group);
          const side = {
            agentId: configuration.agentId,
            configDigest: configuration.configDigest,
            provider: model.provider.id,
            model: model.provider.model,
            system: null,
            toolPolicy: group.fixtures.some((f) => f.actor.mockEffects)
              ? 'filesAndMockEffects'
              : 'files',
          };
          let { report } = await app.create<{ report: Report }>(
            '/api/task-regressions',
            {
              suiteId: saved.suite.id,
              suiteDigest: saved.suite.digest,
              baseline: side,
              candidate: side,
              repetitions: 1,
              requestKey: 'everyday-local-' + index,
            },
          );
          const end = Date.now() + 160_000;
          while (report.status === 'running' || report.retiredAtMs === null) {
            assert.ok(Date.now() < end, 'Comparison did not retire');
            await wait(500);
            const asked = Date.now();
            try {
              ({ report } = await app.read<{ report: Report }>(
                '/api/task-regressions/' + encodeURIComponent(report.id),
              ));
            } catch (error) {
              // Reading a report never dispatches, so a slow read can repeat.
              if ((error as Error).name !== 'TimeoutError') throw error;
              console.log(
                'Slow report read, group ' + (index + 1),
                Date.now() - asked,
              );
            }
          }
          console.log(
            'Group ' + (index + 1),
            report.status,
            report.completedTrials,
          );
          const result = redact(report, group);
          results.push(result);
          // Development errors are public. A release error could name a file.
          if (set === 'development' && report.error) console.log(report.error);
        }
        await writeFile(
          join(output, 'everyday.json'),
          JSON.stringify(
            { set, build: app.build, identity: model.identity, results },
            null,
            2,
          ),
          { flag: 'wx' },
        );
      });
    } finally {
      await relay.stop();
    }
  });
  const rows = results.flatMap((r) => r.trials);
  const score = rows.filter((r) => r.side === 'baseline');
  console.log(
    JSON.stringify({
      set,
      tasks: suite.fixtures.length,
      scored: score.length,
      completed: score.filter((r) => r.taskCompleted).length,
      exactReplies: score.filter((r) => r.exactReply).length,
      strict: score.filter((r) => !r.failures.length).length,
      repeatStrict: rows.filter(
        (r) => r.side === 'candidate' && !r.failures.length,
      ).length,
    }),
  );
  expect(score).toHaveLength(suite.fixtures.length);
});
