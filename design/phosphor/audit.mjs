// Inventory the public UI sources and named design-board examples. Never write to the app or board.
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, basename } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path) => readFile(resolve(here, path), 'utf8');
const mappings = JSON.parse(await read('audit-map.json'));
const catalog = runInNewContext(
  (await read('library/screens.js')) + '\nphScreenGroups',
);
const screenTitles = new Map(
  catalog.flatMap(([group, , views]) =>
    views.map(([id, name]) => [id, group + ' / ' + name]),
  ),
);
const icons = runInNewContext(
  (await read('catalog.js')) + '\nphosphor.icons.map(i=>i[0])',
);
const failures = [];
const rows = [];
function record(area, source, name, dest, kind = 'Example') {
  if (
    !dest ||
    (dest.startsWith('screens/') && !screenTitles.has(dest.slice(8)))
  )
    failures.push('No specimen for ' + source);
  rows.push([area, source, name, dest, kind]);
}
function compare(expected, actual, scope) {
  const a = new Set(expected),
    b = new Set(actual);
  for (const key of a)
    if (!b.has(key)) failures.push('Missing ' + scope + ': ' + key);
  for (const key of b)
    if (!a.has(key)) failures.push('Unmapped ' + scope + ': ' + key);
}
async function scan(root, dir = '') {
  let files = [];
  for (const item of await readdir(resolve(here, root, dir), {
    withFileTypes: true,
  })) {
    if (
      item.name.startsWith('.') ||
      ['__tests__', 'node_modules', 'test', 'dist'].includes(item.name)
    )
      continue;
    const file = dir + item.name;
    if (item.isDirectory()) files.push(...(await scan(root, file + '/')));
    else if (
      item.isFile() &&
      /\.(tsx|css)$/.test(file) &&
      !/\.(test|spec|stories)\./.test(file)
    )
      files.push(file);
  }
  return files;
}
const web = '../../apps/web/src';
const sources = [
  ...(await scan(web)),
  ...(await scan('../../packages/ui/src')).map((f) => 'shared/' + f),
].sort();
compare(
  Object.keys(mappings.files),
  sources.filter((f) => f.endsWith('.tsx')),
  'UI source',
);
compare(
  Object.keys(mappings.styles),
  sources.filter((f) => f.endsWith('.css')).map((f) => basename(f, '.css')),
  'stylesheet',
);
const routed = await read(web + '/lib/hash-route.ts');
const pages = [
  ...routed
    .split('HASH_PAGES = [')[1]
    .split(']')[0]
    .matchAll(/['"]([\w-]+)['"]/g),
].map((m) => m[1]);
// Read the same page and tab names as Settings search. This module has no runtime imports.
const { settingsPages } = createRequire(import.meta.url)(
  '../../apps/web/src/lib/settings-pages.ts',
);
const destinations = {};
for (const page of settingsPages('agent')) {
  destinations[page.id] = page.label;
  for (const part of page.parts ?? [])
    destinations[page.id + '/' + part.id] = page.label + ' / ' + part.label;
}
compare(
  Object.keys(mappings.routes),
  [
    ...pages,
    ...Object.keys(destinations),
    'session',
    'home',
    'shared',
    'project',
    'projects',
  ],
  'route',
);
for (const [key, target] of Object.entries(mappings.routes)) {
  const name = destinations[key];
  record(
    'Destinations',
    key,
    name ? 'Settings / ' + name : screenTitles.get(target),
    'screens/' + target,
  );
}
for (const path of sources) {
  const style = path.endsWith('.css');
  const target = style
    ? 'screens/' + mappings.styles[basename(path, '.css')]
    : mappings.files[path];
  const source = path.startsWith('shared/')
    ? 'packages/ui/src/' + path.slice(7)
    : 'apps/web/src/' + path;
  const label = basename(path)
    .replace(/\.(tsx|css)$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/-/g, ' ');
  record(
    style ? 'Stylesheets' : 'UI sources',
    source,
    label,
    target,
    /FirstTaskGuide|Onboarding/.test(path) ? 'Adapted' : 'Example',
  );
}
for (const [path, target] of Object.entries(mappings.studies)) {
  if (sources.includes(path)) failures.push('Study has shipped: ' + path);
  const label = basename(path, '.tsx').replace(/([a-z])([A-Z])/g, '$1 $2');
  record('UI studies', basename(path), label, target, 'Study');
}
const board = JSON.parse(await read('../design.pen')).children;
compare(
  Object.keys(mappings.frames),
  board.map((n) => n.id),
  'design board',
);
const children = (n) => [n, ...(n.children ?? []).flatMap(children)];
for (const frame of board) {
  const dest = mappings.frames[frame.id];
  const group =
    frame.name.startsWith('Section') ||
    frame.name.startsWith('Journey') ||
    frame.name.includes('Flow Map');
  const study = /^(Landing|README)/.test(frame.name);
  const old = /Onboarding|Avatar|Background/.test(frame.name);
  record(
    'Design board',
    frame.id,
    frame.name,
    dest,
    group ? 'Index' : study ? 'Study' : old ? 'Adapted' : 'Example',
  );
  const targets = mappings.states[frame.id] || {};
  const states = children(frame).filter((c) =>
    /^(Spec|State) · /.test(c.name ?? ''),
  );
  compare(
    Object.keys(targets),
    states.map((n) => n.id),
    'design state in ' + frame.id,
  );
  for (const [id, [label, target]] of Object.entries(targets)) {
    const current = states
      .find((s) => s.id === id)
      ?.name.split(' · ')
      .slice(1)
      .join(' · ');
    if (label !== current)
      failures.push('Review renamed state ' + frame.id + '/' + id);
    record(
      'Design states',
      frame.id + '/' + id,
      label,
      'screens/' + target,
      frame.id === 'e0xQKb' ? 'Example' : 'Adapted',
    );
  }
}
for (const [dest, file] of Object.entries(mappings.related)) {
  const study = Object.hasOwn(mappings.studies, file);
  if ((!mappings.files[file] && !study) || !file.endsWith('.tsx'))
    failures.push('Missing related source ' + file);
  record(
    'Related states',
    study ? basename(file) : 'apps/web/src/' + file,
    screenTitles.get(dest),
    'screens/' + dest,
    study ? 'Study' : 'Related',
  );
}
const pictures = async (dir) =>
  (await readdir(resolve(here, '..', dir)))
    .filter((f) => f.endsWith('.png'))
    .map((f) => basename(f, '.png'));
compare(
  Object.keys(mappings.journey),
  await pictures('journey'),
  'journey picture',
);
compare(
  Object.keys(mappings.shots),
  await pictures('images/landing'),
  'product shot',
);
const journey = board.find((n) => n.name === 'Journey · End to end');
const journeyIds = [];
for (const phase of journey.children ?? []) {
  for (const step of phase.children ?? []) {
    const key = JSON.stringify(step).match(/journey\/(\w+)\.png/)?.[1];
    if (!key) continue;
    journeyIds.push(key);
    record(
      'Journey',
      'design/journey/' + key + '.png',
      phase.name + ' · ' + step.name,
      'screens/' + mappings.journey[key],
      'Adapted',
    );
  }
}
compare(Object.keys(mappings.journey), journeyIds, 'journey step');
for (const [id, [name, target]] of Object.entries(mappings.shots)) {
  record(
    'Product shots',
    'design/images/landing/' + id + '.png',
    name,
    'screens/' + target,
    'Adapted',
  );
}
const tour = await read('references/anima-onboarding-flow.html');
const cases = [
  ...tour
    .split('id="case"')[1]
    .split('</select>')[0]
    .matchAll(/<option value="([^"]+)">([^<]+)</g),
];
compare(
  Object.keys(mappings.recovery),
  cases.map((m) => m[1]),
  'recovery',
);
for (const [, key, label] of cases)
  record('Setup recovery', key, label, 'screens/' + mappings.recovery[key]);
if (screenTitles.size !== catalog.flatMap(([, , views]) => views).length)
  failures.push('Repeated screen ID');

// The record of decisions has to match the screens and files it talks about.
const gold = runInNewContext((await read('gold.js')) + '\nphGold');
const listed = [
  ...gold.approved,
  ...gold.waiting,
  ...Object.keys(gold.replaced),
];
for (const id of listed)
  if (!screenTitles.has(id)) failures.push('gold.js names no screen: ' + id);
if (new Set(listed).size !== listed.length)
  failures.push('gold.js lists a screen twice');
if (gold.decisions.some(([date]) => date > gold.updated))
  failures.push('gold.js: `updated` is older than its newest decision');
const setupQuestions = new Set(
  [...(await read('setup.js')).matchAll(/^    (\w+): \{\n/gm)].map((m) => m[1]),
);
for (const link of [
  gold.latest.page,
  ...gold.latest.shots.flatMap(([view, , shot]) => [
    gold.latest.page + '#' + view,
    shot,
  ]),
  ...Object.values(gold.replaced),
  ...gold.more.map(([path]) => path),
  ...gold.next.flatMap(([, , path]) => path ?? []),
]) {
  const [path, view] = link.split('#');
  if (path === 'setup.html' && view && !setupQuestions.has(view))
    failures.push('gold.js: no setup question ' + view);
  await readFile(resolve(here, path)).catch(() =>
    failures.push('gold.js: missing file ' + path),
  );
}

const iconFiles = (await readdir(resolve(here, 'icons'))).filter((f) =>
  f.endsWith('.svg'),
);

const index = await read('index.html');
const sections = new Set(
  [...index.matchAll(/\bdata-page="([\w-]+)"/g)].map((m) => m[1]),
);
const scripts = [...index.matchAll(/<script\s+src="([^"]+)"/g)].map(
  (m) => m[1],
);
const files = scripts.filter(
  (p) => p === 'catalog.js' || p.startsWith('library/'),
);
const code = await Promise.all(
  files.map((p) =>
    p === 'library/inventory.js'
      ? 'const phCoverage = ' + JSON.stringify(rows) + ';'
      : read(p),
  ),
);
const [patterns, specimens, refs, compact, related] = runInNewContext(
  code.join('\n') +
    '\n;[phPatterns,phSpecimens(),phosphor.screens.flatMap(s=>s[1].map(v=>v[0])),phosphor.compact,phRelated]',
);
compare(
  [...screenTitles.keys()],
  related.flatMap(([, ids]) => ids),
  'related screen',
);
compare(
  [...icons, ...compact.map((k) => k + '-small')].map((id) => id + '.svg'),
  iconFiles,
  'icon',
);
const categories = new Set(specimens.map(([id]) => id));
for (const [, path, , destination] of rows) {
  if (!destination) continue;
  const [page, id] = destination.split('/');
  if (
    !sections.has(page) ||
    (page === 'references' && id && !refs.includes(id)) ||
    (page === 'components' && id && !categories.has(id))
  ) {
    failures.push('Invalid source destination ' + destination + ' for ' + path);
  }
}
const markup = new Set(),
  assets = new Set(),
  controls = new Set();
const inspect = (name, body) => {
  if (!body || body.includes('undefined') || body.includes('[object Object]'))
    failures.push('Invalid example ' + name);
  if (/<script\b|<iframe\b|on\w+=["']|<form\b/i.test(body))
    failures.push('Unexpected active markup in ' + name);
  for (const [, target] of body.matchAll(/data-go="([^"]+)"/g)) {
    if (!screenTitles.has(target))
      failures.push('Dead link from ' + name + ' to ' + target);
  }
  for (const [, src] of body.matchAll(/\bsrc="([^"]+)"/g)) assets.add(src);
  for (const [, act] of body.matchAll(/data-act="([^"]+)"/g)) controls.add(act);
};
compare([...screenTitles.keys()], [...patterns.templates.keys()], 'template');
for (const [id] of screenTitles) {
  const body = patterns.render(id);
  inspect(id, body);
  if (markup.has(body)) failures.push('Duplicate layout ' + id);
  markup.add(body);
  if (!rows.some((r) => r[3] === 'screens/' + id))
    failures.push('Missing coverage entry for ' + id);
}
for (const [, , items] of catalog)
  for (const [id] of items)
    if (!patterns.lookup.has(id)) failures.push('Missing metadata ' + id);
for (const [group, , , items] of specimens) {
  for (const [name, , body, target] of items) {
    if (!screenTitles.has(target))
      failures.push('Invalid component target ' + target);
    inspect(group + ' / ' + name, body);
  }
}
for (const [group, icon] of catalog)
  if (!icons.includes(icon)) failures.push('No icon for ' + group);
for (const asset of assets) {
  if (!/^(brand|icons|artwork)\/[\w/.-]+\.(png|svg)$/.test(asset))
    failures.push('Unexpected asset ' + asset);
  else if (!(await readFile(resolve(here, asset))).length)
    failures.push('Empty asset ' + asset);
}
const specTotal =
  specimens.reduce((sum, r) => sum + r[3].length, 0) +
  [...index.matchAll(/data-copy-example="/g)].length;
console.log(
  'Unique screens',
  markup.size,
  'component examples',
  specTotal,
  'linked sources',
  rows.length,
  'interactive actions',
  controls.size,
);
if (failures.length) throw Error(failures.join('\n'));
const output =
  '// Generated by audit.mjs. Source, location, label, example and relationship.\nconst phCoverage = [\n' +
  rows.map((row) => '  ' + JSON.stringify(row)).join(',\n') +
  '\n];\n';
const csv =
  [
    ['Source group', 'Location', 'Name', 'Example', 'Relationship'],
    ...rows.map(([group, source, name, dest, status]) => [
      group,
      source,
      name,
      'index.html#' + dest,
      status,
    ]),
  ]
    .map((r) => r.map((v) => '"' + v.replaceAll('"', '""') + '"').join(','))
    .join('\r\n') + '\r\n';
for (const [name, data] of [
  ['library/inventory.js', output],
  ['downloads/ui-coverage.csv', csv],
]) {
  if (process.argv.includes('--write'))
    await writeFile(resolve(here, name), data);
  else if (
    (await read(name)).replaceAll('\r\n', '\n') !==
    data.replaceAll('\r\n', '\n')
  )
    throw Error(
      'Stale inventory ' +
        name +
        '. Check the mappings and run node audit.mjs --write.',
    );
}
console.log(
  'Screens',
  screenTitles.size,
  'settings',
  Object.keys(destinations).length,
  'glyphs',
  icons.length,
  'SVGs',
  iconFiles.length,
);
for (const source of new Set(rows.map((r) => r[0])))
  console.log(source, rows.filter((r) => r[0] === source).length);
