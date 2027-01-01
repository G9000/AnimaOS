// A small vocabulary shared by the interactive, local examples.
const phPatterns = (() => {
  const templates = new Map();
  const views = phScreenGroups.flatMap(([group, glyph, entries]) =>
    entries.map(([id, title, note]) => ({ id, title, note, group, glyph })),
  );
  const lookup = new Map(views.map((v) => [v.id, v]));
  const escape = (text) =>
    String(text)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  const paths = new Map(phosphor.icons.map(([name, , size]) => [name, size]));
  for (const compact of phosphor.compact) paths.set(compact + '-small', 16);
  function icon(name, size) {
    if (!name) return '';
    if (name.startsWith('@')) return art(name.slice(1), '', 'emblem');
    const px = size || paths.get(name);
    if (!px) throw new Error('Unknown icon ' + name);
    return `<img class="ph-pixel" alt="" src="icons/${name}.svg" width="${px}" height="${px}">`;
  }
  const art = (name, alt = '', kind = '') =>
    `<img class="ph-art ${kind}" src="artwork/${name}.png" alt="${escape(alt)}">`;
  const attr = (action) =>
    !action
      ? 'disabled'
      : action[0] === '!'
        ? `data-act="${escape(action.slice(1))}"`
        : `data-go="${action}"`;
  const b = (label, action, glyph = '', mode = '') =>
    `<button type="button" class="ph-action ${mode}" ${attr(action)}>${glyph === 'right' ? label + icon(glyph) : icon(glyph) + label}</button>`;
  const primary = (label, action, glyph = '') =>
    b(label, action, glyph, 'primary');
  const quiet = (label, action, glyph = '') => b(label, action, glyph, 'quiet');
  const link = (label, action, glyph = '') => b(label, action, glyph, 'link');
  const ib = (name, action, glyph, mode = '') =>
    `<button class="ph-action icon-only ${mode}" type="button" aria-label="${escape(name)}" title="${escape(name)}" ${attr(action)}>${icon(glyph)}</button>`;
  const actions = (...items) =>
    `<div class="ph-actions">${items.join('')}</div>`;
  const stack = (...items) => `<div class="ph-stack">${items.join('')}</div>`;
  const cols = (...items) => `<div class="ph-cols">${items.join('')}</div>`;
  const title = (text, sub = '') =>
    `<div class="ph-title"><h2>${text}</h2>${sub ? `<p>${sub}</p>` : ''}</div>`;
  const intro = (text, sub = '') =>
    `<div class="ph-intro"><h3>${text}</h3>${sub ? `<p>${sub}</p>` : ''}</div>`;
  const p = (text) => `<p>${text}</p>`;
  const note = (text) => `<p class="ph-note">${text}</p>`;
  const mono = (text) => `<code>${escape(text)}</code>`;
  const pre = (text) => `<pre>${escape(text)}</pre>`;
  const label = (text) => `<div class="ph-caption">${text}</div>`;
  const section = (text, ...items) =>
    `<div class="ph-block">${text ? label(text) : ''}${items.join('')}</div>`;
  const box = (...items) => `<div class="ph-inset">${items.join('')}</div>`;
  const rule = () => '<hr>';
  const status = (text, tone = '') =>
    `<span class="ph-flag ${tone}">${text}</span>`;
  const tag = (text, glyph = '') =>
    `<span class="ph-tag">${icon(glyph)}${text}</span>`;
  const notice = (text, tone = 'info', button = '') =>
    `<div class="ph-feedback ${tone}">${icon({ good: 'check', warn: 'alert', bad: 'alert', offline: 'off', pending: 'clock' }[tone] || 'info')}<span>${text}</span>${button}</div>`;
  function row(glyph, name, detail = '', value = '', target = '') {
    const type = target ? 'button' : 'div';
    const lead = glyph?.startsWith('@')
      ? art(glyph.slice(1), '', 'emblem')
      : icon(glyph);
    return `<${type} class="ph-item" ${target ? 'type="button" ' + attr(target) : ''}>${lead}<span class="ph-label"><strong>${name}</strong>${detail ? `<small>${detail}</small>` : ''}</span>${value ? `<span class="ph-value">${value}</span>` : ''}${target && !value ? icon('right') : ''}</${type}>`;
  }
  const list = (...rows) =>
    `<div class="ph-list">${rows.map((r) => (Array.isArray(r) ? row(...r) : r)).join('')}</div>`;
  const field = (
    name,
    value = '',
    glyph = '',
    type = 'text',
    placeholder = '',
  ) =>
    `<label class="ph-field"><span>${icon(glyph)}${name}</span><input class="ph-control" type="${type}" autocomplete="off" value="${escape(value)}" placeholder="${escape(placeholder)}" /></label>`;
  const select = (name, options, glyph = '') =>
    `<label class="ph-field"><span>${icon(glyph)}${name}</span><select class="ph-control">${options.map((t) => `<option>${escape(t)}</option>`).join('')}</select></label>`;
  const textarea = (name, text, lines = 3) =>
    `<label class="ph-field"><span>${name}</span><textarea class="ph-control" rows="${lines}">${escape(text)}</textarea></label>`;
  const check = (name, on = false) =>
    `<label class="ph-check"><input type="checkbox" ${on ? 'checked' : ''}>${name}</label>`;
  const toggle = (name, detail = '', on = false) =>
    `<label class="ph-toggle"><span class="ph-label"><strong>${name}</strong>${detail ? `<small>${detail}</small>` : ''}</span><input type="checkbox" role="switch" ${on ? 'checked' : ''}></label>`;
  const radios = (name, items, selected = 0) =>
    `<fieldset class="ph-options"><legend>${escape(name)}</legend>${items.map(([glyph, item, detail], i) => `<label class="ph-choice">${icon(glyph)}<span>${item}${detail ? `<small>${detail}</small>` : ''}</span><input type="radio" name="${escape(name)}" value="${i}" ${i === selected ? 'checked' : ''}></label>`).join('')}</fieldset>`;
  const tabs = (current, items) =>
    `<div class="ph-tabs">${items.map(([text, to]) => `<button type="button" ${attr(to)} ${current === to ? 'aria-current="page"' : ''}>${text}</button>`).join('')}</div>`;
  const segments = (name, values, selected = 0) =>
    `<div class="ph-segments" role="group" aria-label="${escape(name)}">${values.map((v, i) => `<button type="button" data-act="segment" aria-pressed="${i === selected}">${escape(v)}</button>`).join('')}</div>`;
  const slider = (name, value = 50) =>
    `<label class="ph-range"><span>${name}</span><input type="range" min="0" max="100" value="${value}"><output>${value}%</output></label>`;
  const filter = (placeholder, value = '') =>
    `<label class="ph-filter">${icon('search')}<input type="search" placeholder="${escape(placeholder)}" aria-label="${escape(placeholder)}" autocomplete="off" value="${escape(value)}" data-filter></label>`;
  const metric = (text, value) =>
    `<div class="ph-stat"><small>${text}</small><strong>${value}</strong></div>`;
  const progress = (text, pct) =>
    `<div class="ph-progress"><span>${text}</span><code>${pct}%</code><progress aria-label="${escape(text)}" max="100" value="${pct}"></progress></div>`;
  const steps = (items) =>
    `<ol class="ph-steps">${items.map(([t, d, state = '']) => `<li class="${state}"><span>${state === 'done' ? icon('check') : state === 'failed' ? icon('alert') : ''}</span><div class="ph-label"><strong>${t}</strong>${d ? `<small>${d}</small>` : ''}</div></li>`).join('')}</ol>`;
  const bars = (labels, counts, caption) =>
    `<figure class="ph-chart" aria-label="${caption}">${counts.map((v, i) => `<div><span>${v}</span><i style="height:${Math.round((90 * v) / Math.max(...counts))}px"></i><small>${labels[i]}</small></div>`).join('')}</figure>`;
  const table = (cols, rows, description) =>
    `<div class="ph-table-wrap"><table aria-label="${escape(description || cols.join(', '))}"><thead><tr>${cols.map((s) => `<th scope="col">${s}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((v, i) => (i ? `<td>${v}</td>` : `<th scope="row">${v}</th>`)).join('')}</tr>`).join('')}</tbody></table></div>`;
  const disclosure = (text, html, open = false) =>
    `<details class="ph-disclose" ${open ? 'open' : ''}><summary>${text}</summary><div>${html}</div></details>`;
  const brand = () =>
    '<img class="ph-word" src="brand/anima-wordmark.svg" width="78" height="20" alt="Anima">';
  const empty = (glyph, text, hint, action = '') =>
    `<div class="ph-empty">${icon(glyph, 32)}${intro(text, hint)}${action}</div>`;
  const loader = (count = 3) =>
    `<div class="ph-skeleton" role="status" aria-label="Loading">${Array.from({ length: count }, (_, i) => `<i style="width:${[85, 59, 73, 44][i % 4]}%"></i>`).join('')}</div>`;
  const orb = (px = 28) =>
    `<img class="ph-orb" alt="" src="brand/${px < 28 ? 'orb-small' : 'orb'}.svg" width="${px}" height="${px}">`;
  const moving = () =>
    `<span class="ph-working" aria-hidden="true">${[1, 2, 3].map((n) => `<img alt="" src="brand/working-${n}.svg">`).join('')}</span>`;
  // One menu for everything, and Search. The small line says what Anima is doing.
  function header(context = '', state = '', back = '') {
    return `<div class="ph-appbar"><button type="button" class="ph-home" data-go="agent-menu" aria-label="Anima menu">${orb()}<span>${brand()}<small>${state || context || 'Ready'}</small></span>${icon('down')}</button><div class="ph-app-actions">${quiet('Search', 'search', 'search')}${back ? ib('Back to chat', back, 'close') : ''}</div></div>`;
  }
  const shell = (body, context = '', state = '') =>
    header(context, state, 'conversation') + body;
  const page = (name, subtitle, body, context = '') =>
    shell(
      `<div class="ph-page">${title(name, subtitle)}${body}</div>`,
      context,
    );
  const chips = (names, target = 'file-preview') =>
    `<div class="ph-chips">${names.map((n) => b(n, target, 'doc', 'file-pill')).join('')}</div>`;
  const tools = () =>
    `<div class="ph-turn-tools">${ib('Copy response', '!copy', 'copy') + ib('Read aloud', 'speaking', 'speaker') + ib('More actions', 'message-actions', 'more')}</div>`;
  const user = (text, extra = '', time = '9:41 am') =>
    `<article class="ph-turn ph-asked"><time>${time}</time><h3>${text}</h3>${extra}</article>`;
  const reply = (text, extra = '') =>
    `<article class="ph-turn">${text ? p(text) : ''}${extra}${tools()}</article>`;
  // Names appear only when more than two people share a chat.
  const said = (who, body, time = '9:42 am') =>
    `<article class="ph-turn ph-said"><div class="ph-byline"><strong>${who}</strong><time>${time}</time></div>${body}</article>`;
  // Something Anima did without being asked. The only turn that carries the orb.
  const away = (body, time = '8:12 am', heading = 'While you were away') =>
    `<article class="ph-turn ph-away"><time>${time}</time><h3 class="ph-away-head">${orb(18)}${heading}</h3>${body}</article>`;
  const day = (name) => `<h3 class="ph-day">${name}</h3>`;
  const earlier = (name, count, body) =>
    `<details><summary class="ph-day">${name}<span>${count}</span></summary>${body}</details>`;
  const fold = (ask, answer, extra = '') =>
    `<details class="ph-fold"><summary><strong>${ask}</strong><span>${answer}</span></summary>${reply(answer, extra)}</details>`;
  const result = (glyph, name, detail, target, verb = 'Open') =>
    `<${target ? 'button type="button" ' + attr(target) : 'div'} class="ph-item ph-result">${icon(glyph)}<span class="ph-label"><strong>${name}</strong><small>${detail}</small></span>${target ? `<span class="ph-open">${verb}</span>` : ''}</${target ? 'button' : 'div'}>`;
  // Whatever waits for you opens inside the message box, in full.
  const asking = (heading, detail, body, ...buttons) =>
    `<section class="ph-asking" aria-label="Needs your answer"><div><h3>${heading}</h3>${detail ? p(detail) : ''}</div>${body}${actions(...buttons)}</section>`;
  const letter = (...lines) =>
    `<div class="ph-letter">${lines.map((line) => p(line)).join('')}</div>`;
  function composer(value = '', state = '', ask = '') {
    const working = state === 'working';
    const words = {
      listening: ['Listening', ib('Expand Live', 'live-call', 'expand')],
      speaking: ['Reading aloud', ''],
    }[state];
    const line = words
      ? `<span class="ph-heard" role="status"><small>${words[0]}</small>${value}</span>${words[1]}${quiet(state === 'speaking' ? 'Stop' : 'Done', state === 'speaking' ? 'conversation' : 'voice-approval')}`
      : `${ib('Add', 'add-menu', 'plus')}<textarea aria-label="Message Anima" placeholder="${ask ? 'Or say what to change' : 'Message Anima…'}" rows="1" maxlength="2400">${escape(value)}</textarea>${state === 'plan' ? quiet('Plan', 'mode', 'list') : ''}${working ? quiet('Stop', 'recovery') : ''}${working || ask ? '' : `<button type="button" class="ph-action icon-only talk" aria-label="Talk" title="Talk" data-go="voice" ${value ? 'hidden' : ''}>${orb()}</button>`}<button type="button" class="ph-action icon-only send" aria-label="Send" title="Send" ${value && state !== 'offline' ? 'data-act="send"' : 'disabled'} ${value ? '' : 'hidden'}>${icon('send')}</button>`;
    return `<div class="ph-write"><div class="ph-box ${ask ? 'asking' : ''}">${working || words ? moving() : ''}${ask}<div class="ph-compose">${line}</div></div></div>`;
  }
  function chat(content, opts = {}) {
    const {
      draft = '',
      state = '',
      status = '',
      context = '',
      box = true,
      ask = '',
      extra = '',
      tail = '',
    } = opts;
    return (
      header(context, status) +
      `<div class="ph-thread"><div class="ph-transcript">${content}</div>${extra}${content ? tail : ''}${box ? composer(draft, state, ask) : ''}${content ? '' : tail}</div>`
    );
  }
  const seed =
    user(
      'Can we print 200 copies by Friday?',
      chips(['Lumen.pdf', 'Paperfold.pdf']),
    ) +
    reply(
      'Both printers can deliver by Friday. Lumen saves RM 120 including delivery.',
    );
  function overlay(
    name,
    body,
    { type = 'dialog', back = 'conversation', base = '', context = '' } = {},
  ) {
    return `<div class="ph-underlay" inert aria-hidden="true">${base || chat(seed, { context })}</div><div class="ph-scrim ${type}"><div class="ph-window" role="group" aria-label="${escape(name)}"><div class="ph-window-head"><h3>${name}</h3>${ib('Close', back, 'close')}</div>${body}</div></div>`;
  }
  const toast = (text, detail, control, base = '') =>
    `<div class="ph-toast-wrap">${base || chat(seed)}<aside class="ph-toast">${icon('bell')}<div class="ph-label"><strong>${text}</strong><small>${detail}</small>${control}</div>${ib('Dismiss', '!dismiss', 'close')}</aside></div>`;
  // The same eight pages as the app, named by what they are for.
  const destinations = [
    [
      'Personal',
      [
        ['profile', 'You and Anima', 'user'],
        ['memory', 'Memory', 'memory'],
      ],
    ],
    [
      'Workspace',
      [
        ['permissions', 'Permissions', 'secure'],
        ['connections', 'Connections', 'plug'],
        ['automations', 'Automations', 'calendar'],
        ['work', 'Work', 'list'],
      ],
    ],
    [
      'Advanced',
      [
        ['models', 'Model and skills', 'chip'],
        ['runtime', 'System', 'pulse'],
      ],
    ],
  ];
  // Page: tab target, tab label, name used by the screen.
  const parts = {
    profile: [
      ['profile', 'Profile', 'Profile'],
      ['voice-settings', 'Voice', 'Voice'],
      ['appearance', 'Look', 'Appearance'],
      ['notifications', 'Notifications', 'Notifications'],
    ],
    models: [
      ['models', 'Model', 'Model'],
      ['skills', 'Skills', 'Skills'],
    ],
    runtime: [
      ['usage', 'Cost', 'Usage'],
      ['runtime', 'Where it runs', 'Runtime'],
      ['logs', 'Activity log', 'Logs'],
    ],
  };
  const inside = {
    appearance: 'profile',
    notifications: 'profile',
    files: 'work',
    skills: 'models',
    tools: 'connections',
    usage: 'runtime',
    diagnostics: 'runtime',
    logs: 'runtime',
  };
  function settings(id, name, body, subtitle = '', agent = 'anima') {
    const pageId = inside[id] || id;
    const all = [
      'appearance',
      'notifications',
      'work',
      'runtime',
      'usage',
      'diagnostics',
      'logs',
    ].includes(id);
    const dest = destinations.flatMap((d) => d[1]).find((d) => d[0] === pageId);
    const tab = parts[pageId]?.find((t) => t[2] === name);
    const top = tab || name === dest[1];
    const up = parts[pageId]?.find((t) => t[0] === id) || dest;
    const side = destinations
      .map(
        ([group, items]) =>
          `<div class="ph-setgroup">${label(group)}${items.map(([key, label, glyph]) => `<button type="button" data-go="${key}" ${key === pageId ? 'aria-current="page"' : ''}>${icon(glyph)}${label}</button>`).join('')}</div>`,
      )
      .join('');
    const mobile = `<select class="ph-control ph-destination" aria-label="Settings page" data-destination>${destinations.map(([group, items]) => `<optgroup label="${group}">${items.map(([key, text]) => `<option value="${key}" ${pageId === key ? 'selected' : ''}>${text}</option>`).join('')}</optgroup>`).join('')}</select>`;
    const scope = top
      ? all || agent === 'anima'
        ? ''
        : `<div class="ph-scope">${agent}</div>`
      : `<div class="ph-scope">${link(up[1], up[0], 'left')}</div>`;
    return `<div class="ph-appbar"><strong class="ph-settings-name">Settings</strong><div class="ph-app-actions">${quiet('Search', 'settings-search', 'search') + ib('Close settings', 'conversation', 'close')}</div></div><div class="ph-settings"><nav aria-label="Settings pages">${side}</nav><div class="ph-setmain">${mobile}${scope}${title(tab ? dest[1] : name, tab ? '' : subtitle)}${
      tab
        ? tabs(
            tab[0],
            parts[pageId].map(([to, text]) => [text, to]),
          ) + (subtitle ? note(subtitle) : '')
        : ''
    }${body}</div></div>`;
  }
  function setup(name, sub, body, scene = 'workspace', step = '') {
    const artwork =
      scene === 'welcome'
        ? art('hello', 'Framed eyes with a 4× detail', 'hello')
        : `<div class="ph-plate"><div>${art('scene/' + scene + '-halo', '', 'scene-orb')}<small>${(step ? (scene === 'model' ? '02   ' : '01   ') : '') + (scene === 'model' ? 'MODEL' : 'WORKSPACE')}</small></div>${art('scene/' + scene + '-detail', '', 'scene-detail')}</div>`;
    return `<div class="ph-setup">${scene === 'welcome' ? '' : brand()}<div class="ph-split"><div>${step ? label(step) : ''}${scene === 'welcome' ? brand() + p(sub) : title(name, sub)}${body}</div><div class="ph-scene-art">${artwork}</div></div></div>`;
  }
  const nav = (previous, next, name = 'Continue') =>
    actions(quiet('Back', previous, 'left'), primary(name, next, 'right'));
  const save = (name = 'Save changes') =>
    actions(quiet('Cancel', '!reset'), primary(name, '!saved', 'check'));
  const add = (entries) => {
    for (const [id, fn] of Object.entries(entries)) {
      if (templates.has(id) || !lookup.has(id))
        throw Error('Unrecognized or repeated screen ' + id);
      templates.set(id, fn);
    }
  };
  const render = (id) => {
    if (!templates.has(id)) throw Error('Missing example ' + id);
    return templates.get(id)();
  };
  return {
    views,
    lookup,
    templates,
    add,
    render,
    icon,
    art,
    b,
    primary,
    quiet,
    link,
    ib,
    actions,
    stack,
    cols,
    title,
    intro,
    p,
    note,
    mono,
    pre,
    label,
    section,
    box,
    rule,
    status,
    tag,
    notice,
    row,
    list,
    field,
    select,
    textarea,
    check,
    toggle,
    radios,
    tabs,
    segments,
    slider,
    filter,
    metric,
    progress,
    steps,
    bars,
    table,
    disclosure,
    brand,
    empty,
    loader,
    header,
    shell,
    page,
    chips,
    orb,
    user,
    reply,
    said,
    away,
    day,
    earlier,
    fold,
    result,
    asking,
    letter,
    composer,
    chat,
    seed,
    overlay,
    toast,
    destinations,
    settings,
    setup,
    nav,
    save,
  };
})();
