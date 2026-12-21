// Every example is built from the same local markup. Resolve assets before mounting
// so a single-file download works without a server or a sibling asset directory.
function initPhLibrary({ asset, copy, notify, syncDetail, fileAction }) {
  const q = (selector) => document.querySelector(selector);
  const { views, lookup, render, icon } = phPatterns;
  const scene = q('#scene'),
    viewer = q('#viewer'),
    stage = q('#stage'),
    magnifier = q('#magnifier');
  const familyPicker = q('#choose-family'),
    itemPicker = q('#choose-scene');
  const rail = q('#families'),
    search = q('#find-scene');
  const searchKeys = new Map(
    views.map((v) => [
      v.id,
      [v.id, v.title, v.note, v.group].join(' ').toLowerCase(),
    ]),
  );
  for (const [, source, name, destination] of phCoverage) {
    if (!destination.startsWith('screens/')) continue;
    const id = destination.slice(8);
    const file = source
      .split('/')
      .at(-1)
      .replace(/\.(tsx|css|png)$/, '');
    searchKeys.set(id, searchKeys.get(id) + ' ' + file + ' ' + name);
  }
  const groups = phScreenGroups.map(([title, icon, rows]) => ({
    title,
    icon,
    items: rows.map(([id]) => lookup.get(id)),
  }));
  const ids = views.map((v) => v.id);
  let current = 'welcome',
    expanded = lookup.get(current).group;
  const textMatches = (value, query) =>
    query
      .toLowerCase()
      .trim()
      .split(/\s+/)
      .every((word) => value.toLowerCase().includes(word));
  const node = (tag, text = '', className = '') => {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (className) el.className = className;
    return el;
  };
  function mount(el, markup) {
    const tpl = document.createElement('template');
    tpl.innerHTML = markup;
    for (const img of tpl.content.querySelectorAll('img[src]')) {
      const src = img.getAttribute('src');
      img.setAttribute('src', asset(src));
    }
    el.replaceChildren(tpl.content);
  }
  function button(label, fn) {
    const el = node('button', label);
    el.type = 'button';
    el.addEventListener('click', fn);
    return el;
  }
  const markupFor = (html) => `<div class="ph-scene">\n${html}\n</div>`;
  function jump(id) {
    if (!lookup.has(id)) return;
    const returnToPreview =
      scene.contains(document.activeElement) ||
      rail.contains(document.activeElement) ||
      q('#related-scenes').contains(document.activeElement);
    if (q('[data-page="screens"]').hidden) {
      location.hash = 'screens/' + id;
      return;
    }
    showScene(id);
    syncDetail('screens', id);
    if (returnToPreview) q('#scene-name').focus({ preventScroll: true });
    if (magnifier.open) magnifier.scrollTop = 0;
    else if (viewer.getBoundingClientRect().top < 0)
      viewer.scrollIntoView({ block: 'start' });
  }
  const interaction = phInteractions({ asset, copy, notify, jump, mount });
  function railView(reset = false) {
    if (reset) search.value = '';
    const query = search.value.trim();
    const results = groups
      .map((g) => ({
        ...g,
        items: g.items.filter((v) => textMatches(searchKeys.get(v.id), query)),
      }))
      .filter((g) => g.items.length);
    const total = results.reduce((a, g) => a + g.items.length, 0);
    q('#family-total').textContent = query
      ? total + (total === 1 ? ' result' : ' results')
      : views.length + ' screens · ' + groups.length + ' groups';
    q('#clear-scenes').hidden = !query;
    const fold = q('#fold-scenes');
    fold.hidden = Boolean(query);
    const action = expanded ? 'Collapse groups' : 'Show current group';
    fold.setAttribute('aria-label', action);
    fold.title = action;
    mount(fold, icon(expanded ? 'collapse' : 'expand'));
    fold.onclick = () => {
      expanded = expanded ? '' : lookup.get(current).group;
      railView();
    };
    rail.dataset.query = String(Boolean(query));
    rail.replaceChildren();
    for (const g of results) {
      const container = node('div', '', 'scene-family');
      const open = Boolean(query) || expanded === g.title;
      const groupButton = button('', () => {
        if (query) return jump(g.items[0].id);
        const offset =
          groupButton.getBoundingClientRect().top -
          rail.getBoundingClientRect().top;
        expanded = expanded === g.title ? '' : g.title;
        railView();
        const header = Array.from(rail.querySelectorAll('.family-name')).find(
          (n) => n.dataset.title === g.title,
        );
        header.focus({ preventScroll: true });
        rail.scrollTop +=
          header.getBoundingClientRect().top -
          rail.getBoundingClientRect().top -
          Math.min(offset, rail.clientHeight * 0.45);
      });
      groupButton.className = 'family-name';
      groupButton.dataset.title = g.title;
      if (!query) groupButton.setAttribute('aria-expanded', String(open));
      mount(groupButton, icon(g.icon, 16));
      groupButton.append(
        node('span', g.title),
        node('small', String(g.items.length)),
      );
      container.append(groupButton);
      if (open) {
        const children = node('div', '', 'family-items');
        for (const v of g.items) {
          const item = button(v.title, () => jump(v.id));
          item.dataset.scene = v.id;
          if (current === v.id) item.setAttribute('aria-current', 'page');
          children.append(item);
        }
        container.append(children);
      }
      rail.append(container);
    }
    if (!total)
      rail.append(
        node('p', 'Try a different screen, task or keyword.', 'no-matches'),
      );
    rail.scrollTop = 0;
    const active = rail.querySelector('[aria-current]');
    if (active && !query && rail.clientHeight) {
      const offset =
        active.getBoundingClientRect().top - rail.getBoundingClientRect().top;
      if (offset > rail.clientHeight - 40)
        rail.scrollTop = offset - rail.clientHeight * 0.48;
    }
  }
  for (const { title, items } of groups)
    familyPicker.add(new Option(title + ' · ' + items.length, title));
  function populatePicker(group) {
    const items = groups.find((g) => g.title === group).items;
    familyPicker.value = group;
    itemPicker.replaceChildren(...items.map((v) => new Option(v.title, v.id)));
    itemPicker.value = current;
  }
  familyPicker.onchange = () =>
    jump(groups.find((g) => g.title === familyPicker.value).items[0].id);
  itemPicker.onchange = () => jump(itemPicker.value);
  search.oninput = () => railView();
  search.onkeydown = (event) => {
    if (event.key === 'Escape' && search.value) {
      event.preventDefault();
      railView(true);
    }
    if (event.key === 'Enter' || event.key === 'ArrowDown') {
      event.preventDefault();
      const first = rail.querySelector('[data-scene]');
      if (event.key === 'Enter') first?.click();
      else first?.focus();
    }
  };
  rail.onkeydown = (event) => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const items = [...rail.querySelectorAll('button')];
    const i = items.indexOf(event.target) + (event.key === 'ArrowUp' ? -1 : 1);
    if (i < 0) search.focus();
    else items[i]?.focus();
  };
  q('#clear-scenes').onclick = () => {
    railView(true);
    search.focus();
  };
  const sourceLink = q('#trace-scene');
  function showScene(id) {
    const v = lookup.get(id) || lookup.get(current);
    current = v.id;
    expanded = v.group;
    interaction.stop();
    q('#scene-name').textContent = v.title;
    q('#scene-group').textContent = v.group;
    q('#scene-note').textContent = v.note;
    const idx = ids.indexOf(current);
    q('#scene-index').textContent = idx + 1 + ' / ' + ids.length;
    q('#prev-scene').onclick = () =>
      jump(ids[(idx + ids.length - 1) % ids.length]);
    q('#next-scene').onclick = () => jump(ids[(idx + 1) % ids.length]);
    const sources = phCoverage.filter((r) => r[3] === 'screens/' + current);
    sourceLink.href = sources.length ? '#coverage/' + current : '#coverage';
    sourceLink.textContent = sources.length
      ? 'Sources · ' + sources.length
      : 'Coverage';
    const related = q('#related-scenes');
    related.replaceChildren();
    for (const [name, steps] of phRelated.filter(([, list]) =>
      list.includes(current),
    )) {
      const row = node('div', '', 'related-row');
      row.append(node('span', name));
      for (const key of steps) {
        if (key !== current)
          row.append(button(lookup.get(key).title, () => jump(key)));
      }
      related.append(row);
    }
    populatePicker(v.group);
    railView(true);
    mount(scene, render(current));
    interaction.prepare(scene);
    stage.scrollTop = 0;
    stage.scrollLeft = 0;
  }
  interaction.listen(scene);
  q('#reset-scene').onclick = () => {
    showScene(current);
    notify('Preview reset');
  };
  q('#copy-scene').onclick = () =>
    copy(markupFor(render(current)), 'Screen markup copied');
  function setWidth(slim) {
    stage.classList.toggle('is-slim', slim);
    q('#wide-view').setAttribute('aria-pressed', String(!slim));
    q('#slim-view').setAttribute('aria-pressed', String(slim));
  }
  q('#wide-view').onclick = () => setWidth(false);
  q('#slim-view').onclick = () => setWidth(true);
  const expand = q('#expand-scene'),
    placeholder = document.createComment('screen preview');
  viewer.before(placeholder);
  function expandState(active) {
    expand.setAttribute('aria-pressed', String(active));
    const label = active ? 'Exit expanded preview' : 'Expand preview';
    expand.setAttribute('aria-label', label);
    expand.title = label;
    mount(expand, icon(active ? 'collapse' : 'expand'));
    document.documentElement.classList.toggle('viewing-screen', active);
  }
  expand.onclick = () => {
    if (magnifier.open) {
      magnifier.close();
      return;
    }
    magnifier.append(viewer);
    magnifier.showModal();
    expandState(true);
    expand.focus({ preventScroll: true });
  };
  magnifier.addEventListener('close', () => {
    placeholder.after(viewer);
    expandState(false);
    if (!viewer.closest('[hidden]')) expand.focus({ preventScroll: true });
  });
  document.addEventListener('keydown', (event) => {
    if (
      q('[data-page="screens"]').hidden ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.defaultPrevented
    )
      return;
    if (
      event.target.closest(
        'input,select,textarea,[contenteditable],dialog:not(#magnifier)',
      )
    )
      return;
    if (event.key === '/' && !magnifier.open) {
      event.preventDefault();
      search.focus();
      search.select();
    }
    if (event.target.closest('.ph-scene')) return;
    if (event.target.closest('#families') || event.target.closest('.view-mode'))
      return;
    if (event.key === 'ArrowLeft') q('#prev-scene').click();
    if (event.key === 'ArrowRight') q('#next-scene').click();
  });
  const componentView = phComponents({
    mount,
    interaction,
    syncDetail,
    copy,
    fileAction,
    markupFor,
  });
  const sourceGroups = ['All', ...new Set(phCoverage.map((r) => r[0]))];
  const kind = q('#audit-kind'),
    find = q('#audit-search'),
    table = q('#audit-table');
  let family = 'All',
    linked = '';
  for (const type of new Set(phCoverage.map((row) => row[4])))
    kind.add(new Option(type, type));
  const filters = sourceGroups.map((name) => {
    const total =
      name === 'All'
        ? phCoverage.length
        : phCoverage.filter((r) => r[0] === name).length;
    const filter = button('', () => {
      family = name;
      updateCoverage();
    });
    filter.append(node('strong', String(total)), node('span', name));
    q('#audit-groups').append(filter);
    return filter;
  });
  function updateCoverage() {
    const query = find.value.trim();
    const rows = phCoverage.filter(
      ([group, path, title, destination, type]) => {
        if (linked && destination !== 'screens/' + linked) return false;
        if (family !== 'All' && group !== family) return false;
        if (kind.value && kind.value !== type) return false;
        const v = lookup.get(destination.split('/')[1]);
        return textMatches(
          [group, path, title, destination, v?.group, v?.title].join(' '),
          query,
        );
      },
    );
    filters.forEach((b, i) =>
      b.setAttribute('aria-pressed', String(sourceGroups[i] === family)),
    );
    q('#audit-count').textContent =
      rows.length +
      ' of ' +
      phCoverage.length +
      ' links' +
      (linked ? ' · ' + lookup.get(linked).title : '');
    const frag = document.createDocumentFragment();
    if (!rows.length)
      frag.append(
        node(
          'p',
          'No matches. Clear your filters to see every source.',
          'no-matches',
        ),
      );
    for (const [group, path, title, destination, type] of rows) {
      const el = node('a', '', 'audit-row');
      el.href = '#' + destination;
      const v =
        destination.startsWith('screens/') && lookup.get(destination.slice(8));
      const location = node('span');
      location.append(node('strong', title), node('code', path));
      const target = node('span', '', 'audit-target');
      const sectionTitle = destination.startsWith('references/')
        ? 'Original studies'
        : destination === 'components/chat-kit'
          ? 'Chat kit'
          : destination === 'components/buttons'
            ? 'Buttons'
            : destination[0].toUpperCase() + destination.slice(1);
      target.append(
        node('span', v ? v.title : sectionTitle),
        node('small', v ? v.group : type),
      );
      el.append(
        node('small', group),
        location,
        node('span', type, 'audit-tag'),
        target,
      );
      frag.append(el);
    }
    table.replaceChildren(frag);
  }
  find.oninput = updateCoverage;
  kind.onchange = updateCoverage;
  q('#audit-clear').onclick = () => {
    find.value = '';
    kind.value = '';
    family = 'All';
    linked = '';
    if (location.hash.startsWith('#coverage/')) syncDetail('coverage', '');
    updateCoverage();
    find.focus();
  };
  // Render real examples as inert previews and keep form groups isolated.
  const indexSearch = q('#index-search'),
    groupSelect = q('#index-group'),
    grid = q('#mosaic');
  const featured = [
    'welcome',
    'key',
    'conversation',
    'commands',
    'mail-review',
    'projects',
    'artifact',
    'voice',
    'memory',
    'agents',
    'permissions',
    'connections',
    'automations',
    'usage',
    'banner',
  ];
  for (const g of groups) groupSelect.add(new Option(g.title, g.items[0].id));
  const fitSamples = new ResizeObserver((entries) => {
    for (const { target } of entries) {
      const frame = target.closest('.mosaic-window');
      if (!frame?.offsetWidth) continue;
      const sample = frame.firstElementChild;
      const scale = Math.min(
        frame.clientWidth / 860,
        frame.clientHeight / sample.offsetHeight,
      );
      sample.style.setProperty('--sample-scale', scale);
    }
  });
  const batch = 15;
  let allowed = batch;
  function tileGrid(reset = true) {
    const group = groups.find((g) => g.items[0].id === groupSelect.value);
    const query = indexSearch.value.trim();
    const listing = !group && !query;
    if (reset) allowed = batch;
    const items = listing
      ? featured.map((id) => lookup.get(id))
      : (group?.items || views).filter((v) =>
          textMatches(searchKeys.get(v.id), query),
        );
    const shown = items.slice(0, allowed);
    q('#index-stat').textContent = listing
      ? views.length +
        ' screens across ' +
        groups.length +
        ' groups. Choose a group to browse.'
      : (group ? group.title + ' · ' : '') +
        items.length +
        (items.length === 1 ? ' screen' : ' screens') +
        (shown.length < items.length ? ' · Showing ' + shown.length : '');
    q('#index-more').hidden = items.length <= shown.length;
    q('#index-reset').hidden = listing;
    fitSamples.disconnect();
    grid.replaceChildren();
    if (!shown.length)
      grid.append(
        node(
          'p',
          'No matching screens. Try a different term or group.',
          'no-matches',
        ),
      );
    const content = document.createDocumentFragment();
    for (const v of shown) {
      const item = node('article', '', 'mosaic-item');
      const frame = node('div', '', 'mosaic-window');
      frame.inert = true;
      frame.setAttribute('aria-hidden', 'true');
      const sample = node('form', '', 'ph-scene');
      sample.setAttribute('autocomplete', 'off');
      sample.addEventListener('submit', (e) => e.preventDefault());
      mount(sample, render(v.id));
      frame.append(sample);
      const link = node('a', listing ? v.group : v.title, 'mosaic-name');
      const groupInfo = groups.find((g) => g.title === v.group);
      link.href = listing
        ? '#overview/' + groupInfo.items[0].id
        : '#screens/' + v.id;
      const caption = node('div', '', 'mosaic-caption');
      caption.append(
        link,
        node('span', listing ? groupInfo.items.length + ' screens' : v.group),
      );
      item.append(frame, caption);
      content.append(item);
      fitSamples.observe(frame);
      fitSamples.observe(sample);
    }
    grid.append(content);
  }
  const setGridGroup = (value) => {
    groupSelect.value = value;
    indexSearch.value = '';
    syncDetail('overview', value);
    tileGrid();
  };
  indexSearch.oninput = () => tileGrid();
  indexSearch.onkeydown = (event) => {
    if (event.key === 'Enter') grid.querySelector('a')?.click();
  };
  groupSelect.onchange = () => setGridGroup(groupSelect.value);
  q('#index-reset').onclick = () => {
    setGridGroup('');
    q('.mosaic-head').scrollIntoView({ block: 'start' });
    groupSelect.focus({ preventScroll: true });
  };
  q('#index-more').onclick = () => {
    const old = allowed;
    allowed += batch;
    tileGrid(false);
    grid.children[old]?.querySelector('a').focus({ preventScroll: true });
  };
  const refreshIndex = (id) => {
    indexSearch.value = '';
    groupSelect.value = groups.some((g) => g.items[0].id === id) ? id : '';
    tileGrid();
  };
  function visit(section, id) {
    interaction.stop();
    if (section !== 'screens' && magnifier.open) magnifier.close();
    if (section === 'overview') refreshIndex(id);
    else if (grid.childElementCount) {
      fitSamples.disconnect();
      grid.replaceChildren();
    }
    if (section === 'screens') showScene(id);
    if (section === 'components') componentView(id);
    if (section === 'coverage') {
      const target = lookup.has(id) ? id : '';
      if (linked !== target) {
        find.value = '';
        kind.value = '';
        family = 'All';
      }
      linked = target;
      updateCoverage();
    }
  }
  return { visit };
}
