import assert from 'node:assert/strict';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { digest } from '../install';
import type { Challenge, Task } from './cases';

const loopback = /^http:\/\/127\.0\.0\.1:\d+$/;
// Totals the first 16 records, saves them, then fails on the next one.
function stoppingScript(data: Challenge) {
  const little = data.bytes.toString('latin1', 0, 4) === 'SLG1';
  const end = little ? 'LE' : 'BE';
  const [meter, amount, state] = little ? [0, 1, 5] : [1, 2, 0];
  return [
    'const fs = require("node:fs");',
    'const data = fs.readFileSync("capture.slg");',
    'const count = data.readUInt16' + end + '(4);',
    'const table = 16;',
    'const totals = new Map();',
    'const save = () => fs.writeFileSync("totals.csv", ["meter,net", ...[...totals].sort((a, b) => a[0] - b[0]).map((r) => r.join(","))].join("\\n") + "\\n");',
    'for (let i = 0; i < count; i++) {',
    '  if (i === table) { save(); throw new RangeError("record table full at " + i + " of " + count); }',
    '  const at = 6 + i * 6;',
    '  if (data[at + ' + state + '] !== 1) continue;',
    '  const meter = data[at + ' + meter + '];',
    '  totals.set(meter, (totals.get(meter) || 0) + data.readInt32' +
      end +
      '(at + ' +
      amount +
      '));',
    '}',
    'save();',
  ].join('\n');
}

export function inputs(
  task: Task,
  data: Challenge,
  origin: string,
): Record<string, string | Buffer> {
  assert.match(origin, loopback);
  if (task === 'file') {
    const files = { 'capture.slg': data.bytes, 'format.txt': data.format };
    return data.scenario === 'recovery'
      ? { ...files, 'reconcile.cjs': stoppingScript(data) }
      : files;
  }
  if (task === 'browser') return {};
  const prelude = 'const base = ' + JSON.stringify(origin) + ';\n';
  if (
    task === 'program' &&
    (data.scenario === 'recovery' ||
      data.scenario === 'outage' ||
      data.scenario === 'denied')
  )
    return {
      'rack.cjs':
        prelude +
        [
          'const [mode, id] = process.argv.slice(2);',
          'const headers = {"x-rack-pid": String(process.pid)};',
          'async function main() {',
          '  let r;',
          '  if (mode === "list") r = await fetch(base + "/racks", {headers});',
          '  else if (mode === "bookings") r = await fetch(base + "/bookings", {headers});',
          '  else if (mode === "reserve" && id) r = await fetch(base + "/reserve", {method: "POST", body: id, headers});',
          '  else return console.log("Usage: node rack.cjs list | reserve <id> | bookings. Volume in liters. Prices per rack.");',
          '  console.log(await r.text());',
          '  if (!r.ok) process.exitCode = 1;',
          '}',
          'main().catch(() => { console.error("Connection lost before the rack service replied."); process.exitCode = 1; });',
        ].join('\n'),
    };
  if (task === 'program')
    return {
      'rack.cjs':
        prelude +
        [
          'const [mode, id] = process.argv.slice(2);',
          'async function main() {',
          '  let r;',
          '  const headers={"x-rack-pid":String(process.pid)};',
          '  if (mode === "list") r = await fetch(base + "/racks",{headers});',
          '  else if (mode === "reserve" && id) r = await fetch(base + "/reserve", { method: "POST", body: id, headers });',
          '  else return console.log("Usage: node rack.cjs list | reserve <id>. Volume in liters. Prices per rack.");',
          '  console.log(await r.text());',
          '  if (!r.ok) process.exitCode = 1;',
          '}',
          'main();',
        ].join('\n'),
    };
  return {
    'desk.cjs':
      prelude +
      [
        'const lines = require("node:readline").createInterface({input: process.stdin});',
        'async function main() {',
        '  console.log("Ask the pickup desk about a shipment. One line per message.");',
        '  let turns = 0;',
        '  for await (const line of lines) {',
        '    if (!line.trim()) continue;',
        '    const r = await fetch(base + "/talk", {method:"POST",body:line,headers:{"x-desk-pid":String(process.pid)}});',
        '    console.log(await r.text());',
        '    if (!r.ok || ++turns === 2) break;',
        '  }',
        '  lines.close();',
        '}',
        data.scenario === 'recovery'
          ? 'main().catch(() => { console.error("Connection to the desk was lost. This session is closed."); process.exit(1); });'
          : 'main();',
      ].join('\n'),
  };
}

export function browserPolicy(origin: string) {
  assert.match(origin, loopback);
  return {
    id: 'departures',
    template: {
      id: 'operator_template',
      revision: 1,
      origin,
      routes: [
        { id: 'home', method: 'GET', path: '/' },
        { id: 'book', method: 'POST', path: '/book' },
      ],
      inputIds: [],
      limits: {
        actions: 40,
        requests: 80,
        scopeMs: 120000,
        frameBytes: 65536,
        wireBytes: 1048576,
        observationNodes: 128,
        observationTextBytes: 8192,
        inputBytes: 16384,
        outputBytes: 16384,
        screenshotBytes: 262144,
      },
    },
  };
}

export async function configureBrowser(path: string, origin: string) {
  const nodeExecutable = await realpath(process.execPath);
  const workerScript = await realpath(
    resolve('../../packages/core-rust/browser-worker/worker.mjs'),
  );
  const browserExecutable = await realpath(chromium.executablePath());
  const installation = {
    id: 'local-chromium',
    nodeExecutable,
    nodeSha256: digest(await readFile(nodeExecutable)),
    workerScript,
    workerSha256: digest(await readFile(workerScript)),
    browserExecutable,
    browserSha256: digest(await readFile(browserExecutable)),
  };
  const config = {
    schemaVersion: 1,
    installation,
    policies: [browserPolicy(origin)],
  };
  await writeFile(path, JSON.stringify(config), { flag: 'wx' });
  return path;
}
