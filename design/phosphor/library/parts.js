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
  function header(context = 'Field guide', state = '') {
    return `<div class="ph-appbar"><button type="button" class="ph-home" data-go="agent-menu" aria-label="Switch agent">${brand()}${icon('down')}</button>${context ? `<button class="ph-context" type="button" data-go="project">${icon('folder', 24)}<span>${context}</span></button>` : ''}${state ? `<span class="ph-runstate">${state}</span>` : ''}<div class="ph-app-actions">${ib('Needs you', 'inbox', 'inbox') + ib('History', 'recent', 'history') + ib('Search', 'search', 'search') + ib('Settings', 'profile', 'settings')}</div></div>`;
  }
  const shell = (body, context = '', state = '') =>
    header(context, state) + body;
  const page = (name, subtitle, body, context = '') =>
    shell(
      `<div class="ph-page">${title(name, subtitle)}${body}</div>`,
      context,
    );
  const chips = (names, target = 'file-preview') =>
    `<div class="ph-chips">${names.map((n) => b(n, target, 'doc', 'file-pill')).join('')}</div>`;
  function turn(who, body, time = '9:42 am') {
    return `<article class="ph-turn"><div class="ph-byline"><strong>${who}</strong><time>${time}</time>${who === 'anima' ? `<div>${ib('Copy response', '!copy', 'copy') + ib('Read aloud', 'speaking', 'speaker') + ib('More actions', 'message-actions', 'more')}</div>` : ''}</div>${body}</article>`;
  }
  const user = (text, extra = '') => turn('You', p(text) + extra, '9:41 am');
  const reply = (text, extra = '') =>
    turn('anima', (text ? p(text) : '') + extra);
  function composer(value = '', state = '') {
    const running = state === 'working',
      offline = state === 'offline';
    return `<div class="ph-write"><div class="ph-compose">${ib('Add files', 'add-menu', 'plus')}<textarea aria-label="Message Anima" placeholder="Message Anima" rows="1" maxlength="2400">${escape(value)}</textarea>${ib('Start dictation', 'voice', 'mic')}${running ? ib('Stop work', 'recovery', 'stop', 'primary') : ib('Send preview', value && !offline ? '!send' : '', 'send', 'primary send')}</div><div class="ph-compose-tools">${quiet(state === 'plan' ? 'Plan' : 'Ask', 'mode', 'down') + quiet('Local model', 'mode', 'computer-small')}<span></span>${quiet('Project sources', 'chat-scope', 'book')}</div></div>`;
  }
  function chat(content, opts = {}) {
    const {
      draft = '',
      state = '',
      status = '',
      context = 'Field guide',
      tools = true,
      extra = '',
      tail = '',
    } = opts;
    return (
      header(context, status) +
      `<div class="ph-thread"><div class="ph-transcript">${content}</div>${extra}${tools ? composer(draft, state) : ''}${tail}</div>`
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
    {
      type = 'dialog',
      back = 'conversation',
      base = '',
      context = 'Field guide',
    } = {},
  ) {
    return `<div class="ph-underlay" inert aria-hidden="true">${base || chat(seed, { context })}</div><div class="ph-scrim ${type}"><div class="ph-window" role="group" aria-label="${escape(name)}"><div class="ph-window-head"><h3>${name}</h3>${ib('Close', back, 'close')}</div>${body}</div></div>`;
  }
  const toast = (text, detail, control, base = '') =>
    `<div class="ph-toast-wrap">${base || chat(seed)}<aside class="ph-toast">${icon('bell')}<div class="ph-label"><strong>${text}</strong><small>${detail}</small>${control}</div>${ib('Dismiss', '!dismiss', 'close')}</aside></div>`;
  const destinations = [
    [
      'Personal',
      [
        ['profile', 'Profile', 'user'],
        ['appearance', 'Appearance', 'palette'],
        ['notifications', 'Notifications', 'bell'],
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
        ['files', 'Files', 'folder'],
      ],
    ],
    [
      'Advanced',
      [
        ['models', 'Model', 'chip'],
        ['skills', 'Skills', 'idea'],
        ['tools', 'Tools', 'tool'],
        ['runtime', 'Runtime', 'drive'],
        ['usage', 'Usage', 'chart'],
        ['diagnostics', 'Diagnostics', 'pulse'],
        ['logs', 'Logs', 'logs'],
      ],
    ],
  ];
  function settings(id, name, body, subtitle = '', agent = 'anima') {
    const all = [
      'appearance',
      'notifications',
      'work',
      'runtime',
      'usage',
      'diagnostics',
      'logs',
    ].includes(id);
    const scope = all ? 'All agents' : agent;
    const dest = destinations.flatMap((d) => d[1]).find((d) => d[0] === id);
    const side = destinations
      .map(
        ([group, items]) =>
          `<div class="ph-setgroup">${label(group)}${items.map(([key, label, glyph]) => `<button type="button" data-go="${key}" ${key === id ? 'aria-current="page"' : ''}>${icon(glyph)}${label}</button>`).join('')}</div>`,
      )
      .join('');
    const mobile = `<select class="ph-control ph-destination" aria-label="Settings section" data-destination>${destinations.map(([group, items]) => `<optgroup label="${group}">${items.map(([key, text]) => `<option value="${key}" ${id === key ? 'selected' : ''}>${text}</option>`).join('')}</optgroup>`).join('')}</select>`;
    return `<div class="ph-appbar">${brand()}<span class="ph-caption">Settings</span><div class="ph-app-actions">${quiet(agent, 'helper-switch', 'down') + ib('Search settings', 'settings-search', 'search') + ib('Close settings', 'conversation', 'close')}</div></div><div class="ph-settings"><nav aria-label="Settings preview">${side}</nav><div class="ph-setmain">${mobile}<div class="ph-scope">${id !== '' && name !== dest?.[1] ? link(dest?.[1], id, 'left') : ''}${scope}</div>${title(name, subtitle)}${body}</div></div>`;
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
    turn,
    user,
    reply,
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
