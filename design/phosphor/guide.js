(() => {
  'use strict';
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const standalone = Boolean(
    phosphorFiles['references/anima-onboarding-flow.html'],
  );
  const references = new Map();
  function asset(path) {
    if (!standalone) return path;
    const [file, hash] = path.split('#');
    const data = phosphorFiles[file];
    if (!data || !file.startsWith('references/')) return data || path;
    if (!references.has(file)) {
      const type = data.slice(5, data.indexOf(';'));
      references.set(
        file,
        URL.createObjectURL(new Blob([bytes(data)], { type })),
      );
    }
    return references.get(file) + (hash ? '#' + hash : '');
  }
  if (standalone) {
    for (const link of $$('a[href]:not([download])')) {
      const path = link.getAttribute('href');
      if (!path.startsWith('#')) link.href = asset(path);
    }
    for (const image of $$('img[data-asset]'))
      image.src = asset(image.dataset.asset);
  }
  const svgText = (path) =>
    new TextDecoder().decode(bytes(phosphorFiles[path]));
  function bytes(dataURL) {
    return Uint8Array.from(atob(dataURL.split(',')[1]), (c) => c.charCodeAt(0));
  }
  // An offline browser can navigate to an adjacent document instead of downloading it.
  function fileAction(link, path, label) {
    const source = phosphorFiles[path] || asset(path);
    const open =
      location.protocol === 'file:' &&
      !phosphorFiles[path] &&
      !path.endsWith('.zip');
    link.href = source;
    if (open) {
      link.removeAttribute('download');
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = label.replace(/^Save /, 'Open ');
    } else {
      link.download = path.split('/').pop();
      if (link.textContent !== label) link.textContent = label;
    }
    return link;
  }
  for (const link of $$('a[download][href]')) {
    fileAction(link, link.getAttribute('href'), link.textContent);
  }
  const token = (name) =>
    getComputedStyle(document.documentElement)
      .getPropertyValue('--ph-' + name)
      .trim();
  const hex = (name) => token(name).toUpperCase();
  const button = (text, attrs = {}) =>
    make('button', { type: 'button', ...attrs }, text);
  const picture = (path, size, alt = '') =>
    make('img', { src: asset(path), alt, width: size, height: size });
  const download = (path, label) =>
    fileAction(make('a', { class: 'text-action' }, label), path, label);
  const small = matchMedia('(max-width: 680px)');

  function make(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs))
      node.setAttribute(key, value);
    node.append(...children);
    return node;
  }

  let noticeTimer;
  function notify(message) {
    clearTimeout(noticeTimer);
    const toast = $('#notice');
    const parent = $('#magnifier').open ? $('#magnifier') : $('#phosphor');
    if (toast.parentElement !== parent) parent.append(toast);
    toast.textContent = message;
    noticeTimer = setTimeout(() => {
      $('#notice').textContent = '';
    }, 2100);
  }
  async function copy(text, success) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = $('#copy-value');
      const dialog = $('#copy-dialog');
      area.value = text;
      dialog.showModal();
      area.focus();
      area.select();
      let copied = false;
      try {
        copied = document.execCommand('copy');
      } catch {
        /* The text stays selected for a manual copy. */
      }
      if (!copied) return;
      dialog.close();
    }
    notify(success);
  }

  function setPressed(parent, current) {
    for (const child of parent.querySelectorAll('button')) {
      child.setAttribute('aria-pressed', child === current);
    }
  }

  const baseColors = phosphor.colors[0][1];
  function selectTone(index) {
    const [id, name] = baseColors[index];
    setPressed($('#strip'), $('#strip').children[index]);
    $('#tone-name').textContent = name;
    $('#tone-hex').textContent = hex(id);
    $('#tone-hex').setAttribute('aria-label', 'Copy ' + hex(id));
  }
  for (const [index, [id, name]] of baseColors.entries()) {
    const swatch = button('', {
      'aria-label': name,
      title: name,
      class: index >= 2 ? 'dark-tick' : '',
    });
    swatch.style.setProperty('--swatch', hex(id));
    swatch.append(picture('icons/check.svg', 16));
    swatch.onclick = () => selectTone(index);
    $('#strip').append(swatch);
  }
  selectTone(0);
  $('#tone-hex').onclick = () => copy($('#tone-hex').textContent, 'Hex copied');

  const tiles = new Map();
  let currentIcon;
  let iconMarkup;
  let currentSize;
  for (const row of phosphor.icons) {
    const [stem, name, grid] = row;
    const tile = button('', {
      class: 'tile',
      'data-icon': stem,
      'aria-pressed': false,
    });
    const size = grid === 12 ? 24 : grid * 2;
    tile.append(
      make('span', {}, picture('icons/' + stem + '.svg', size)),
      name,
    );
    tile.onclick = () => {
      chooseIcon(row);
      syncDetail('icons', stem);
      if (small.matches) {
        $('#inspector').scrollIntoView({ block: 'start' });
        $('#toggle-grid').focus({ preventScroll: true });
      }
    };
    tiles.set(stem, tile);
    $('#gallery').append(tile);
  }

  function chooseIcon(row) {
    const [stem, name, grid, example, meaning] = row;
    currentIcon = stem;
    setPressed($('#gallery'), tiles.get(stem));
    $('#icon-title').textContent = name;
    $('#example').textContent = example;
    $('#meaning').textContent = meaning;
    $('#in-use').style.flexDirection = ['right', 'down'].includes(stem)
      ? 'row-reverse'
      : 'row';
    $('#in-use').style.justifyContent = ['right', 'down'].includes(stem)
      ? 'end'
      : 'start';
    const compact = phosphor.compact.includes(stem);
    const sizes = compact
      ? [16, 24, 32, 48]
      : [grid, grid * 2, grid * 3, grid * 4];
    const controls = sizes.map((size) => {
      const option = button(String(size), {
        'aria-label': size + ' px',
        'data-size': size,
      });
      option.onclick = () => {
        currentSize = size;
        const useSmall = compact && size % 16 === 0 && size < 48;
        const native = useSmall ? 16 : grid;
        const file = stem + (useSmall ? '-small' : '') + '.svg';
        const path = 'icons/' + file;
        const zoom = Math.floor(128 / native);
        setPressed($('#sizes'), option);
        $('#icon-file').textContent = file;
        $('#proof-scale').textContent = zoom + '×';
        const dot = `<svg xmlns="http://www.w3.org/2000/svg" width="${zoom}" height="${zoom}"><rect width="1" height="1" fill="#413b43"/></svg>`;
        $('#proof').style.setProperty(
          '--dots',
          `url("data:image/svg+xml,${encodeURIComponent(dot)}")`,
        );
        $('#proof').style.setProperty('--origin', `calc(50% + ${zoom / 2}px)`);
        $('#enlarged').src = asset(path);
        $('#enlarged').width = $('#enlarged').height = native * zoom;
        $('#real-size').src = asset(path);
        $('#real-size').width = $('#real-size').height = size;
        $('#size-note').textContent = compact
          ? (useSmall ? 'Hand-drawn 16 px version' : 'Original 24 px version') +
            ' · ' +
            size / native +
            '×'
          : 'Native grid ' +
            native +
            ' × ' +
            native +
            ' · ' +
            size / native +
            '×';
        fileAction($('#save-icon'), path, 'Save SVG');
        $('#copy-vector').onclick = () => copy(svgText(path), 'SVG copied');
        iconMarkup = `<img src="${path}" width="${size}" height="${size}" alt="">`;
      };
      return option;
    });
    $('#sizes').replaceChildren(...controls);
    const pick = sizes.indexOf(currentSize);
    controls[pick === -1 ? sizes.indexOf(grid) : pick].click();
  }

  const categories = {
    Setup: 'key computer user folder memory spark secure eye globe chip lock',
    Navigation:
      'left right down again plus close menu more search settings history external expand collapse filter return undo',
    Chat: 'send mic hang-up chat speaker mail at attach share channel smile',
    Work: 'pencil doc focus copy download upload image list drive workflow calendar book agents idea code trash',
    Status:
      'info check alert off inbox bell clock play pause stop snooze pulse',
    Tools:
      'sliders plug link tool terminal chart logs rocket moon bolt hash palette',
  };
  let iconCategory = 'All';
  const categoryButtons = ['All', ...Object.keys(categories)].map((name) => {
    const category = button(name, {
      'aria-pressed': String(name === iconCategory),
    });
    category.onclick = () => {
      iconCategory = name;
      $('#icon-search').value = '';
      filterIcons();
    };
    $('#icon-categories').append(category);
    return category;
  });
  function filterIcons() {
    const query = $('#icon-search').value.trim().toLowerCase();
    categoryButtons.forEach((b) =>
      b.setAttribute('aria-pressed', String(b.textContent === iconCategory)),
    );
    const matches = phosphor.icons.filter((row) => {
      const hit =
        (iconCategory === 'All' ||
          categories[iconCategory].split(' ').includes(row[0])) &&
        row.join(' ').toLowerCase().includes(query);
      tiles.get(row[0]).hidden = !hit;
      return hit;
    });
    $('#count').textContent =
      query || iconCategory !== 'All'
        ? matches.length + (matches.length === 1 ? ' result' : ' results')
        : phosphor.icons.length +
          ' icons · ' +
          phosphor.compact.length +
          ' small variants';
    $('#empty').hidden = matches.length !== 0;
    $('#inspector').hidden = matches.length === 0;
    if (matches.length && tiles.get(currentIcon).hidden) {
      chooseIcon(matches[0]);
      syncDetail('icons', currentIcon);
    }
  }
  $('#clear').onclick = () => {
    iconCategory = 'All';
    $('#icon-search').value = '';
    filterIcons();
    $('#icon-search').focus();
  };
  $('#icon-search').oninput = () => {
    iconCategory = 'All';
    filterIcons();
  };
  $('#toggle-grid').onclick = (event) => {
    const toggle = event.currentTarget;
    toggle.setAttribute(
      'aria-pressed',
      toggle.getAttribute('aria-pressed') !== 'true',
    );
  };
  $('#copy-icon').onclick = () => copy(iconMarkup, 'Icon HTML copied');
  $('#return-grid').onclick = () => {
    const chosen = tiles.get(currentIcon);
    chosen.focus({ preventScroll: true });
    chosen.scrollIntoView({ block: 'center' });
  };

  const key = new DOMParser().parseFromString(
    svgText('icons/key.svg'),
    'image/svg+xml',
  );
  $('.key-demo').append(document.importNode(key.documentElement, true));
  const layers = [
    ['All', '', 'The open ring and two teeth carry the shape at small sizes.'],
    [
      'Glint',
      '#FFF3D9',
      'Warm white catches the top of the ring and the shaft.',
    ],
    [
      'Edge',
      '#FFC4D2',
      'Pale pink connects the glints to the face of the key.',
    ],
    ['Face', '#FF91B6', 'The midtone defines the ring, shaft and teeth.'],
    [
      'Shade',
      '#EC679F',
      'The deeper pink turns the edges away from the light.',
    ],
    [
      'Shadow',
      '#BD4D81',
      'A dark underside separates the teeth and leaves the center open.',
    ],
  ];
  for (const [label, fill, caption] of layers) {
    const swatch = button(label, { title: fill || 'Full drawing' });
    if (fill) {
      const dot = make('span');
      dot.style.background = fill;
      swatch.prepend(dot);
    }
    swatch.onclick = () => {
      setPressed($('#key-layers'), swatch);
      for (const path of $$('.key-demo path')) {
        path.style.opacity =
          !fill || path.getAttribute('fill').toUpperCase() === fill
            ? '1'
            : '.14';
      }
      $('#layer-caption').textContent = (fill ? fill + ' · ' : '') + caption;
    };
    $('#key-layers').append(swatch);
  }
  $('#key-layers button').click();

  let colorFormat = 'hex';
  function listColors() {
    $('#palette').replaceChildren();
    for (const [name, colors] of phosphor.colors) {
      const group = make('div', { class: 'swatches' });
      for (const [id, label, usage] of colors) {
        const value = colorFormat === 'hex' ? hex(id) : `var(--ph-${id})`;
        const swatch = button('', { class: 'swatch', title: 'Copy ' + value });
        const chip = make('span', { class: 'chip' });
        chip.style.backgroundColor = hex(id);
        swatch.append(
          chip,
          make('strong', {}, label),
          make('code', {}, value),
          make('small', {}, usage),
        );
        swatch.onclick = () => copy(value, value + ' copied');
        group.append(swatch);
      }
      $('#palette').append(
        make('div', { class: 'palette-group' }, make('h3', {}, name), group),
      );
    }
  }
  for (const format of $$('#format button')) {
    format.onclick = () => {
      colorFormat = format.dataset.format;
      setPressed($('#format'), format);
      listColors();
    };
  }
  listColors();

  const specimens = phosphor.type.map(([id, name, example]) => {
    const text = make('span', { class: 'specimen' }, example);
    text.style.font = token(id);
    if (id === 'heading') text.style.letterSpacing = '-.04em';
    const info = make('code');
    const meta = make('div', {}, make('strong', {}, name), info);
    const copyStyle = button('Copy CSS', {
      class: 'muted-link',
      'aria-label': 'Copy ' + name + ' CSS',
    });
    copyStyle.onclick = () =>
      copy(
        `font: var(--ph-${id});` +
          (id === 'heading' ? '\nletter-spacing: -.04em;' : ''),
        'Type style copied',
      );
    $('#type-scale').append(
      make('div', { class: 'type-row' }, meta, text, copyStyle),
    );
    const css = getComputedStyle(text);
    info.textContent = css.fontSize + ' / ' + css.fontWeight;
    return { text, example };
  });
  $('#phrase').oninput = (event) => {
    for (const { text, example } of specimens)
      text.textContent = event.target.value || example;
  };
  for (const [step, use] of phosphor.spacing) {
    const width = token('space-' + step);
    const bar = make('span', { class: 'bar' });
    bar.style.width = width;
    $('#spacing').append(
      make('div', {}, make('code', {}, width), bar, make('span', {}, use)),
    );
  }

  // Save clean snippets before the interactive examples change any state.
  for (const trigger of $$('[data-copy-example]')) {
    const example = document.getElementById(trigger.dataset.copyExample);
    const code = example.cloneNode(true);
    code.removeAttribute('id');
    for (const icon of code.querySelectorAll('img[data-asset]')) {
      icon.removeAttribute('src');
    }
    if (code.tagName === 'FIELDSET') code.className = 'ph-field';
    if (code.tagName === 'DIV' && !code.classList.contains('ph-composer')) {
      code.removeAttribute('class');
      code.style.cssText =
        'display:flex; gap:var(--ph-space-4); ' +
        (example.id === 'buttons'
          ? 'align-items:center; flex-wrap:wrap;'
          : 'flex-direction:column;');
    }
    const legend = code.querySelector('legend');
    if (legend) legend.removeAttribute('class');
    const html = code.outerHTML.replaceAll('data-asset=', 'src=');
    trigger.onclick = () => copy(html, 'Component HTML copied');
  }
  for (const action of $$('#buttons button:enabled')) {
    action.onclick = () => {
      $('#button-state').textContent =
        'Preview · ' + action.textContent.trim() + ' pressed';
    };
  }
  const draft = $('#composer textarea');
  const add = $('#composer button:first-child');
  const send = $('#composer button:last-child');
  let attached = false;
  function attach(value) {
    attached = value;
    add.setAttribute('aria-pressed', attached);
    $('#attachment').hidden = !attached;
    draft.focus();
  }
  add.onclick = () => attach(!attached);
  $('#attachment').onclick = () => attach(false);
  function resizeDraft() {
    send.disabled = !draft.value.trim();
    if (!CSS.supports('field-sizing', 'content')) {
      draft.style.height = 'auto';
      draft.style.height = draft.scrollHeight + 'px';
    }
  }
  function sendPreview() {
    if (!draft.value.trim()) return;
    $('#last-message p').textContent =
      draft.value.trim() + (attached ? '\nField guide.pdf' : '');
    $('#last-message').hidden = false;
    $('#composer-state').textContent = 'Local preview only. Nothing was sent.';
    draft.value = '';
    attach(false);
    resizeDraft();
  }
  draft.oninput = resizeDraft;
  draft.onkeydown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendPreview();
    }
  };
  send.onclick = sendPreview;

  function artPiece([id, title, detail], folder = 'artwork') {
    const path = folder + '/' + id + '.png';
    const image = make('img', {
      src: asset(path),
      alt: title,
      loading: 'lazy',
    });
    const stage = make('div', { class: 'piece-stage' }, image);
    if (id === 'voice') {
      const canvas = make('canvas', { 'aria-hidden': true, id: 'wave' });
      canvas.hidden = true;
      stage.append(canvas);
    }
    const label = make('span', {}, title);
    if (detail) label.append(make('small', {}, detail));
    const link = download(path, 'Save PNG');
    link.setAttribute('aria-label', 'Save ' + title + ' PNG');
    return make(
      'figure',
      { class: 'piece', 'data-piece': id },
      stage,
      make('figcaption', {}, label, link),
    );
  }
  for (const kind of ['signals', 'emblems', 'layers']) {
    const holder = $('#' + kind);
    if (!holder) continue;
    for (const row of phosphor[kind]) {
      holder.append(
        artPiece(row, kind === 'layers' ? 'artwork/scene' : 'artwork'),
      );
    }
  }
  const wave = $('#wave');
  let frame,
    startedAt,
    lastPaint = 0;
  function stopWave() {
    cancelAnimationFrame(frame);
    frame = undefined;
    wave.previousElementSibling.hidden = false;
    wave.hidden = true;
    $('#play').textContent = 'Play voice wave';
    $('#play').setAttribute('aria-pressed', 'false');
  }
  function animateWave(now) {
    if (now - lastPaint >= 1000 / 22) {
      drawPhosphorVoice(wave, now - startedAt);
      lastPaint = now;
    }
    frame = requestAnimationFrame(animateWave);
  }
  function playWave() {
    if (frame !== undefined) return stopWave();
    $('#play').textContent = 'Stop voice wave';
    $('#play').setAttribute('aria-pressed', 'true');
    wave.previousElementSibling.hidden = true;
    wave.hidden = false;
    startedAt = performance.now();
    drawPhosphorVoice(wave, 0);
    frame = requestAnimationFrame(animateWave);
  }
  $('#play').onclick = playWave;
  stopWave();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopWave();
  });
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener(
    'change',
    stopWave,
  );

  const screens = new Map();
  function showScreen(id) {
    const { control, title, description, group } = screens.get(id);
    const path = 'references/screens/' + id + '.webp';
    setPressed($('#screen-list'), control);
    $('#screen-name').textContent = title;
    $('#screen-caption').textContent = description;
    $('#screen-shot').src = asset(path);
    $('#screen-shot').alt = group + ' · ' + title + '. ' + description;
    $('#large-screen').href = asset(path);
    fileAction($('#save-screen'), path, 'Save WebP');
  }
  for (const [group, items] of phosphor.screens) {
    const list = make('div', { class: 'screen-group' }, make('h3', {}, group));
    for (const [id, title, description] of items) {
      const control = button(title, { 'data-screen': id });
      control.onclick = () => {
        showScreen(id);
        syncDetail('references', id);
        if (small.matches) {
          $('#screen-sample').scrollIntoView({ block: 'nearest' });
        }
      };
      list.append(control);
      screens.set(id, { control, title, description, group });
    }
    $('#screen-list').append(list);
  }

  function addFiles(name, files, open = false) {
    const list = make('details', { class: 'file-group' });
    list.open = open;
    const links = [];
    for (const [path, title] of files) {
      if (!asset(path)) continue;
      const file = path.split('/').pop();
      const link = download(
        path,
        'Save ' + file.split('.').pop().toUpperCase(),
      );
      link.setAttribute(
        'aria-label',
        (link.hasAttribute('download') ? 'Save ' : 'Open ') + title,
      );
      link.dataset.file = path;
      const label = make(
        'div',
        { class: 'file-title' },
        make('span', {}, title),
        make('code', {}, path),
      );
      links.push(make('div', { class: 'file-entry' }, label, link));
    }
    if (!links.length) return;
    list.append(make('summary', {}, name + ' · ' + links.length), ...links);
    $('#file-list').append(list);
  }
  addFiles(
    'Essentials',
    [
      ['brand/anima-wordmark.svg', 'Anima wordmark'],
      ['downloads/anima-pixel-icons.zip', 'Complete pixel icon set'],
      ['references/anima-pixel-icons.png', 'Icon contact sheet'],
      ['tokens.css', 'Design tokens'],
      ['components.css', 'Component styles'],
      ['patterns.css', 'Screen and state styles'],
      ['downloads/ui-coverage.csv', 'Screen coverage index'],
      ['artwork/motion.js', 'Voice motion'],
      ['README.md', 'Usage guide'],
    ],
    true,
  );
  addFiles(
    'Icons',
    phosphor.icons.flatMap(([id, label, grid]) => {
      const entries = [['icons/' + id + '.svg', label + ' · ' + grid + ' px']];
      if (phosphor.compact.includes(id))
        entries.push(['icons/' + id + '-small.svg', label + ' · 16 px']);
      return entries;
    }),
  );
  addFiles('Artwork', [
    ['artwork/hello.png', 'Welcome artwork'],
    ...[...phosphor.signals, ...phosphor.emblems].map(([id, label]) => [
      'artwork/' + id + '.png',
      label,
    ]),
    ...phosphor.layers.map(([id, label]) => [
      'artwork/scene/' + id + '.png',
      label,
    ]),
  ]);
  addFiles(
    'Fonts & licenses',
    ['geist', 'geist-mono'].flatMap((id) => {
      const family = id === 'geist' ? 'Geist' : 'Geist Mono';
      return [
        [
          'fonts/' + id + '-latin-wght-normal.woff2',
          family + ' · Variable Latin',
        ],
        ['fonts/' + id + '-LICENSE.txt', family + ' · License'],
      ];
    }),
  );
  addFiles('Walkthrough & references', [
    ['references/anima-app-walkthrough.html', 'Whole app walkthrough'],
    ['references/anima-app-storyboard.png', 'Whole app storyboard'],
    ['references/anima-first-reply-flow.html', 'First reply walkthrough'],
    ['references/anima-first-reply-storyboard.png', 'First reply storyboard'],
    ['references/anima-onboarding-flow.html', 'Interactive walkthrough'],
    ['references/anima-onboarding-flow.svg', 'Onboarding flow diagram'],
    ['references/anima-onboarding-flow.mmd', 'Editable Mermaid source'],
    ['references/anima-onboarding-storyboard.png', 'Onboarding storyboard'],
    ['references/anima-phosphor.png', 'Original moodboard'],
    ['references/anima-phosphor.html', 'Earlier interactive moodboard'],
  ]);
  addFiles(
    'Original studies',
    [...screens.entries()].map(([id, { title, group }]) => [
      'references/screens/' + id + '.webp',
      group + ' · ' + title,
    ]),
  );

  function syncDetail(section, id) {
    const hash = '#' + section + (id ? '/' + id : '');
    if (location.hash === hash) return;
    try {
      history.replaceState(null, '', hash);
    } catch {
      /* A sandbox may disallow changing its URL. */
    }
  }
  const library = initPhLibrary({
    asset,
    copy,
    notify,
    syncDetail,
    fileAction,
  });
  function route() {
    if (
      location.hash === '#content' &&
      document.querySelector('#mosaic .mosaic-item,#scene>*')
    )
      return;
    let [requested, id] = location.hash.slice(1).split('/');
    if (requested === 'screens' && id?.startsWith('study-'))
      requested = 'references';
    const pages = $$('[data-page]');
    const section = pages.some((node) => node.dataset.page === requested)
      ? requested
      : 'today';
    for (const page of pages) page.hidden = page.dataset.page !== section;
    for (const link of $$('[data-section]')) {
      if (link.dataset.section === section)
        link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    if (section === 'icons') {
      const row =
        phosphor.icons.find(([name]) => name === (id || currentIcon)) ||
        phosphor.icons[0];
      if (tiles.get(row[0]).hidden) {
        $('#icon-search').value = '';
        iconCategory = 'All';
      }
      chooseIcon(row);
      filterIcons();
    }
    if (section === 'references') showScreen(screens.has(id) ? id : 'welcome');
    library.visit(section, id);
    if (section !== 'artwork') stopWave();
    if (section === 'components') resizeDraft();
    if ($('.sections').getBoundingClientRect().top < 0) window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', route);
  $('.skip').onclick = (event) => {
    event.preventDefault();
    $('#content').focus();
  };
  document.addEventListener('click', (event) => {
    const a = event.target.closest('a[data-section],a.brand');
    if (!a || a.hash !== location.hash) return;
    if (a.hash === '#screens') library.visit('screens', 'welcome');
    if (a.hash === '#overview') library.visit('overview');
  });
  $('#top').onclick = () => {
    window.scrollTo(0, 0);
    $('.brand').focus({ preventScroll: true });
  };
  route();
})();
