// The whole app in order, built from the same screens as the guide. Nothing here leaves the page.
(() => {
  const q = (s) => document.querySelector(s);
  const steps = [
    ['Set up', 'welcome', 'Two choices and nothing else.', 'Welcome'],
    [
      'Set up',
      'workspace',
      'Pick a folder and what Anima may touch.',
      'Folder',
    ],
    ['Set up', 'model', 'Pick what Anima thinks with.', 'Model'],
    [
      'Set up',
      'creating',
      'Moves on by itself when it is done.',
      'Getting ready',
    ],
    [
      'First chat',
      'chat',
      'One clear line. Press the arrow to send the question.',
      'First message',
    ],
    [
      'First chat',
      'thinking',
      'The dots move only while Anima works. Stop is always there.',
      'Working',
    ],
    [
      'First chat',
      'conversation',
      'Your question is the heading. Press the arrow to ask for the email.',
      'The answer',
    ],
    [
      'Your OK',
      'mail-review',
      'Anything that needs you opens in the message box, in full.',
      'Send this email?',
    ],
    [
      'Your OK',
      'mail-sent',
      'It becomes one line. Open shows what went out.',
      'Sent',
    ],
    [
      'The next morning',
      'morning',
      'Older questions fold to one line. Click one to open it.',
      'Coming back',
    ],
    [
      'The next morning',
      'letter',
      'Files open beside the chat, and close back to it.',
      'Open a file',
    ],
    [
      'Talking',
      'voice',
      'Press the orb to talk. The chat stays in view.',
      'Talking',
    ],
    [
      'Talking',
      'voice-approval',
      'Spoken requests wait for your OK too.',
      'Asked out loud',
    ],
    [
      'Your OK',
      'question',
      'A choice works the same way as an OK.',
      'A choice',
    ],
    [
      'Getting around',
      'agent-menu',
      'One menu, opened from the orb.',
      'The menu',
    ],
    ['Getting around', 'search', 'Find any chat or project.', 'Search'],
    [
      'Getting around',
      'project',
      'Chats and files that belong together.',
      'A project',
    ],
    [
      'Settings',
      'profile',
      'Eight pages in all, the same as today.',
      'You and Anima',
    ],
    [
      'Settings',
      'memory',
      'What Anima remembers, and how to change it.',
      'Memory',
    ],
    [
      'Settings',
      'permissions',
      'What Anima may do without asking.',
      'Permissions',
    ],
    ['Settings', 'connections', 'Email, files and messages.', 'Connections'],
    [
      'Settings',
      'automations',
      'Things Anima does on a schedule.',
      'Automations',
    ],
    ['Settings', 'runtime', 'What is running, and where.', 'System'],
    [
      'When something breaks',
      'offline',
      'Your words stay in the box.',
      'No connection',
    ],
  ];
  // Words already typed when a step opens, so the arrow has something to send.
  const drafts = {
    chat: 'Which printer should we use for 200 copies of the field guide?',
    conversation: 'email Lumen and ask for a recycled paper sample too',
  };
  const sends = { chat: 'thinking', conversation: 'mail-review' };
  const waits = { creating: ['chat', 2600], thinking: ['conversation', 3600] };
  const { render, lookup, composer, reply } = phPatterns;
  const view = q('#view'),
    scene = q('#scene'),
    pick = q('#step'),
    toast = q('#notice');
  let current = '',
    at = 0,
    timer = 0,
    hide = 0;
  // A single-file copy carries its images in phosphorFiles.
  const single = !document.querySelector('script[src]');
  const asset = (path) =>
    single && phosphorFiles[path] ? phosphorFiles[path] : path;
  function mount(el, html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    for (const img of tpl.content.querySelectorAll('img[src]'))
      img.setAttribute('src', asset(img.getAttribute('src')));
    el.replaceChildren(tpl.content);
  }
  function notify(text) {
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(hide);
    hide = setTimeout(() => (toast.hidden = true), 2600);
  }
  const copy = async (text, done) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(done);
    } catch {
      notify('Your browser did not allow copying.');
    }
  };
  // Some viewers block changes to the address. The story works without them.
  function remember(id) {
    try {
      history.pushState(null, '', '#' + id);
    } catch {
      /* Keep going. */
    }
  }
  function show(id, record = true) {
    if (!lookup.has(id)) return;
    clearTimeout(timer);
    interaction.stop();
    current = id;
    const step = steps.findIndex((s) => s[1] === id);
    if (step >= 0) at = step;
    pick.value = String(at);
    q('#about').textContent =
      step >= 0 ? steps[at][2] : lookup.get(id).title + '. Next continues.';
    q('#back').disabled = at === 0 && step >= 0;
    q('#next').textContent = at === steps.length - 1 ? 'Start over' : 'Next';
    mount(scene, render(id));
    if (drafts[id])
      scene.querySelector('.ph-compose textarea').value = drafts[id];
    interaction.prepare(scene);
    view.scrollTop = scene.querySelector('.ph-thread') ? view.scrollHeight : 0;
    if (record && location.hash.slice(1) !== id) remember(id);
    if (waits[id])
      timer = setTimeout(
        () => current === id && show(waits[id][0]),
        waits[id][1],
      );
  }
  const interaction = phInteractions({
    asset,
    copy,
    notify,
    jump: (id) => show(id),
    mount,
  });
  interaction.listen(scene);
  // After a message goes out, the box works for a moment and then the story continues.
  scene.addEventListener('click', (event) => {
    if (!event.target.closest('.send') || !scene.querySelector('.ph-thread'))
      return;
    const from = current;
    const write = scene.querySelector('.ph-write');
    clearTimeout(timer);
    if (from === 'chat') return show('thinking');
    const busy = document.createElement('div');
    mount(busy, composer('', 'working'));
    write.replaceWith(busy.firstChild);
    scene.querySelector('.ph-home small').textContent = 'Working';
    scene.querySelector('.ph-home small').classList.add('accent');
    timer = setTimeout(() => {
      if (current !== from) return;
      if (sends[from]) return show(sends[from]);
      const answer = document.createElement('div');
      mount(
        answer,
        reply('This is a design sample, so I can only play out the story.'),
      );
      scene.querySelector('.ph-transcript').append(answer.firstChild);
      const idle = document.createElement('div');
      mount(idle, composer());
      scene.querySelector('.ph-write').replaceWith(idle.firstChild);
      scene.querySelector('.ph-home small').textContent = 'Ready';
      scene.querySelector('.ph-home small').classList.remove('accent');
      interaction.prepare(scene);
    }, 1600);
  });
  let group;
  steps.forEach(([name, , , title], i) => {
    if (group?.label !== name) {
      group = document.createElement('optgroup');
      group.label = name;
      pick.append(group);
    }
    group.append(new Option(i + 1 + '. ' + title, String(i)));
  });
  pick.onchange = () => show(steps[Number(pick.value)][1]);
  q('#back').onclick = () =>
    show(steps[current === steps[at][1] ? Math.max(0, at - 1) : at][1]);
  q('#next').onclick = () => show(steps[(at + 1) % steps.length][1]);
  q('#phone').onclick = (event) => {
    const on = document.body.classList.toggle('phone');
    event.currentTarget.setAttribute('aria-pressed', String(on));
  };
  document.addEventListener('keydown', (event) => {
    if (event.target.closest('input,select,textarea') || event.defaultPrevented)
      return;
    if (event.key === 'ArrowRight') q('#next').click();
    if (event.key === 'ArrowLeft') q('#back').click();
  });
  const open = () => show(location.hash.slice(1) || 'welcome', false);
  addEventListener('popstate', open);
  show(
    lookup.has(location.hash.slice(1)) ? location.hash.slice(1) : 'welcome',
    false,
  );
})();
