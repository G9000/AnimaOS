// Draws the Today page from gold.js, and marks each screen with where it stands.
(() => {
  const q = (s) => document.querySelector(s);
  const el = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs))
      node.setAttribute(key, value);
    node.append(...children);
    return node;
  };
  // The single-file edition carries its pictures inside phosphorFiles.
  const asset = (path) => phosphorFiles[path] || path;
  const day = (iso) =>
    new Date(iso + 'T12:00').toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });

  const state = (id) =>
    phGold.replaced[id]
      ? 'replaced'
      : phGold.approved.includes(id)
        ? 'approved'
        : phGold.waiting.includes(id)
          ? 'waiting'
          : 'earlier';
  const words = {
    approved: 'Approved',
    waiting: 'New look, waiting for you',
    replaced: 'Replaced',
    earlier: 'Earlier drawing',
  };

  const { latest } = phGold;
  q('#gold-date').textContent = 'Last decision ' + day(phGold.updated);
  q('#gold-latest-title').textContent = latest.title;
  q('#gold-latest-note').textContent = latest.note;
  q('#gold-play').href = latest.page;
  q('#gold-shots').append(
    ...latest.shots.map(([view, name, path]) =>
      el(
        'a',
        { href: latest.page + '#' + view },
        el('img', { src: asset(path), alt: '', width: 1200, height: 700 }),
        el('span', {}, name),
      ),
    ),
  );
  const open = (href) => (href.startsWith('references/') ? asset(href) : href);
  const pairs = (rows) =>
    rows.map(([name, text, href]) =>
      el(
        'li',
        {},
        el('strong', {}, href ? el('a', { href: open(href) }, name) : name),
        el('span', {}, text),
      ),
    );
  q('#gold-next').append(...pairs(phGold.next));
  q('#gold-questions').append(...pairs(phGold.questions));
  q('#gold-rules').append(...pairs(phGold.rules));
  q('#gold-dropped').append(...pairs(phGold.dropped));
  q('#gold-building').append(...pairs(phGold.building));
  q('#gold-decisions').append(
    ...phGold.decisions.map(([date, area, title, why], i, all) =>
      el(
        'li',
        {},
        // Name each day once.
        el(
          'time',
          { datetime: date },
          all[i - 1]?.[0] === date ? '' : day(date),
        ),
        el('strong', {}, title),
        el('span', {}, area + '. ' + why),
      ),
    ),
  );
  q('#gold-more').append(
    ...phGold.more.map(([href, name, note]) =>
      el(
        'a',
        { href: open(href) },
        el('strong', {}, name),
        el('span', {}, note),
      ),
    ),
  );

  // One row for each group of screens.
  const totals = { approved: 0, waiting: 0, earlier: 0 };
  const row = (name, href, count) => {
    const all =
      count.approved + count.waiting + count.earlier + (count.toDraw || 0);
    for (const key in totals) totals[key] += count[key];
    const bar = el('i', { class: 'gold-bar', 'aria-hidden': 'true' });
    for (const key of ['approved', 'waiting'])
      if (count[key]) {
        const part = el('b', { class: key });
        part.style.width = (count[key] / all) * 100 + '%';
        bar.append(part);
      }
    const said = [];
    if (count.approved) said.push(count.approved + ' approved');
    if (count.waiting) said.push(count.waiting + ' waiting for you');
    if (count.earlier) said.push(count.earlier + ' earlier');
    if (count.toDraw) said.push(count.toDraw + ' to draw');
    return el(
      'li',
      {},
      el('a', { href }, name),
      bar,
      el('span', {}, said.join(', ')),
    );
  };
  q('#gold-areas').append(
    row('Setup', latest.page, {
      approved: latest.shots.length,
      waiting: latest.waiting,
      earlier: 0,
      toDraw: latest.toDraw,
    }),
    ...phScreenGroups.map(([name, , items]) => {
      const count = { approved: 0, waiting: 0, earlier: 0 };
      for (const [id] of items)
        if (state(id) !== 'replaced') count[state(id)]++;
      return row(
        name === 'Onboarding' ? 'Setup problems and extras' : name,
        '#overview/' + items[0][0],
        count,
      );
    }),
  );
  q('#gold-total').textContent =
    totals.approved +
    ' approved, ' +
    totals.waiting +
    ' in the new look waiting for you, ' +
    totals.earlier +
    ' earlier drawings to go through.';

  // The private online copy can't save files, and leaves out the oldest pages.
  // Say where the file is instead of doing nothing.
  if (location.protocol === 'https:')
    document.addEventListener(
      'click',
      (event) => {
        const link = event.target.closest?.('a');
        const href = link?.getAttribute('href') || '';
        const old =
          /^references\/anima-(app-walkthrough|first-reply-flow|onboarding-flow|phosphor)\.html/;
        if (!link || (!link.download && !old.test(href))) return;
        event.preventDefault();
        event.stopPropagation();
        const name = link.download || href.split('#')[0].split('/').pop();
        link.textContent = name + ' is in the design/phosphor folder';
      },
      true,
    );

  // The same mark on every screen in the library.
  const mark = q('#scene-status');
  const ids = new Map(
    phPatterns.views.map((v) => [v.group + '/' + v.title, v.id]),
  );
  const update = () => {
    const id = ids.get(
      q('#scene-group').textContent.trim() +
        '/' +
        q('#scene-name').textContent.trim(),
    );
    if (!id) return mark.replaceChildren();
    mark.dataset.state = state(id);
    mark.replaceChildren(
      phGold.replaced[id]
        ? el('a', { href: phGold.replaced[id] }, 'Replaced. See the new one')
        : words[state(id)],
    );
  };
  // Watch the title only. Watching the mark as well would never stop.
  new MutationObserver(update).observe(q('#scene-name'), { childList: true });
  update();
})();
