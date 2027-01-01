// Local interactions only. Typed values enter text nodes and stay in the mounted example.
function phInteractions({ asset, copy, notify, jump, mount }) {
  const { notice, icon, actions, b, quiet, primary, row } = phPatterns;
  let wave;
  const scoped = (element) => element.querySelector('.ph-window') || element;
  function waveButton(trigger, playing) {
    const glyph = icon(playing ? 'stop' : 'play');
    if (trigger.dataset.act === 'voice-preview') {
      mount(trigger, glyph + (playing ? 'Stop' : 'Preview'));
      return;
    }
    const label = playing ? 'Stop voice wave' : 'Play voice wave';
    trigger.setAttribute('aria-label', label);
    trigger.title = label;
    trigger.setAttribute('aria-pressed', String(playing));
    mount(trigger, glyph);
  }
  function stop() {
    if (!wave) return;
    const { frame, canvas, trigger } = wave;
    cancelAnimationFrame(frame);
    canvas.hidden = true;
    canvas.previousElementSibling.hidden = false;
    waveButton(trigger, false);
    wave = undefined;
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
  });
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener(
    'change',
    stop,
  );
  function play(root, trigger) {
    const same = wave?.trigger === trigger;
    stop();
    if (same) return;
    const canvas = root.querySelector('.ph-sound canvas');
    canvas.previousElementSibling.hidden = true;
    canvas.hidden = false;
    waveButton(trigger, true);
    wave = { trigger, canvas };
    let start = performance.now(),
      last = 0;
    const draw = (now) => {
      if (!canvas.isConnected || !canvas.getClientRects().length) return stop();
      if (now - last >= 1000 / 22) {
        drawPhosphorVoice(canvas, now - start);
        last = now;
      }
      wave.frame = requestAnimationFrame(draw);
    };
    draw(start);
  }
  function updateDraft(area) {
    const control = area.closest('.ph-compose');
    const send = control.querySelector('.send');
    if (send) {
      const text = Boolean(area.value.trim());
      const talk = control.querySelector('.talk');
      send.hidden = !text;
      if (talk) talk.hidden = text;
      send.disabled =
        !text ||
        Boolean(
          control.closest('.ph-thread')?.querySelector('.ph-feedback.offline'),
        );
      if (!send.disabled) send.dataset.act = 'send';
    }
    if (!CSS.supports('field-sizing', 'content')) {
      area.style.height = 'auto';
      area.style.height = Math.min(156, area.scrollHeight) + 'px';
    }
  }
  function sendDraft(target) {
    const composer = target.closest('.ph-compose');
    const draft = composer.querySelector('textarea');
    const text = draft.value.trim();
    if (target.disabled || !text) return;
    const thread =
      composer.closest('.ph-thread') || composer.closest('.ph-scene');
    thread.querySelector('.ph-greeting')?.remove();
    const transcript = thread.querySelector('.ph-transcript') || thread;
    const turn = document.createElement('article');
    turn.className = 'ph-turn ph-asked';
    mount(turn, '<time>Now</time><h3></h3>');
    turn.querySelector('h3').textContent = text;
    const attachments = thread.querySelector('.ph-chips:has(.ph-file-chip)');
    if (attachments) {
      attachments.querySelectorAll('button').forEach((b) => b.remove());
      turn.append(attachments);
    }
    if (transcript === thread) composer.closest('.ph-write').before(turn);
    else {
      transcript.querySelector('.ph-empty')?.remove();
      transcript.append(turn);
    }
    draft.value = '';
    updateDraft(draft);
    draft.focus({ preventScroll: true });
    // Your new message goes to the top of the view, with room below for the answer.
    let view = thread.parentElement;
    while (view && !/auto|scroll/.test(getComputedStyle(view).overflowY))
      view = view.parentElement;
    if (!view) return;
    transcript.style.minHeight =
      turn.getBoundingClientRect().top -
      transcript.getBoundingClientRect().top +
      view.clientHeight -
      (thread.querySelector('.ph-write')?.offsetHeight || 0) -
      40 +
      'px';
    view.scrollTop +=
      turn.getBoundingClientRect().top - view.getBoundingClientRect().top - 72;
  }
  function segment(button) {
    const parent = button.closest('.ph-segments');
    for (const item of parent.querySelectorAll('button'))
      item.setAttribute('aria-pressed', String(item === button));
    const state = button.textContent.trim();
    const scope = scoped(button.closest('.ph-scene'));
    switch (parent.getAttribute('aria-label')) {
      case 'Severity':
      case 'Search scope':
      case 'Memory type':
        filterList(scope);
        break;
      case 'Presence size': {
        const art = scope.querySelector('.preview-art');
        if (art)
          art.style.width =
            { Small: 126, Medium: 205, Large: 280 }[state] + 'px';
        break;
      }
      case 'Avatar image': {
        const image = scope.querySelector('.preview-art');
        image.hidden = false;
        image.alt = state;
        image.src = asset(
          'artwork/' +
            {
              Presence: 'presence',
              Memory: 'memory',
              'Layered pages': 'pages',
            }[state] +
            '.png',
        );
        scope.querySelector('[data-act="remove-avatar"]').disabled = false;
        break;
      }
      case 'Diagram zoom': {
        const viewport = scope.querySelector('[data-diagram]');
        viewport.querySelector('svg').style.width =
          state === 'Fit' ? '100%' : state;
        viewport.scrollLeft = (viewport.scrollWidth - viewport.clientWidth) / 2;
        break;
      }
      case 'Reading density':
        scope.classList.toggle('compact-demo', state === 'Compact');
        break;
    }
  }
  function filterList(scope) {
    const field = scope.querySelector('[data-filter]');
    const term = (field?.value || '').trim().toLowerCase();
    const choice = scope.querySelector(
      '.ph-segments [aria-pressed=true]',
    )?.textContent;
    const typeField = scope.querySelector('[data-memory-type]');
    const type = typeField?.value;
    const queueFields = scope.querySelector(
      '[placeholder="Search assignments"]',
    )
      ? Array.from(scope.querySelectorAll('.ph-cols select'))
      : [];
    const results = scope.querySelectorAll(
      '.ph-list>.ph-item,.ph-filter~.ph-check,.ph-table-wrap tbody tr',
    );
    let shown = 0;
    for (const item of results) {
      const hit = item.textContent.toLowerCase().includes(term);
      const severity =
        choice === 'Warnings' ? '.warn' : choice === 'Errors' ? '.bad' : '';
      const groupOk =
        choice === 'Projects'
          ? item.dataset.go === 'project'
          : choice === 'Chats'
            ? item.dataset.go !== 'project'
            : true;
      const typeOk =
        !type || type === 'All types' || type === item.dataset.memoryType;
      const queueOk = queueFields.every(
        (el) => el.selectedIndex === 0 || item.textContent.includes(el.value),
      );
      item.hidden = !(
        queueOk &&
        hit &&
        groupOk &&
        typeOk &&
        (!severity || item.querySelector(severity))
      );
      if (!item.hidden) shown++;
    }
    let empty = scope.querySelector('[data-no-match]');
    if (results.length && !empty) {
      empty = document.createElement('p');
      empty.dataset.noMatch = '';
      empty.role = 'status';
      empty.className = 'ph-note';
      empty.textContent = 'No matches. Change the search or filters.';
      (
        field?.parentElement || scope.querySelector('.ph-list,.ph-table-wrap')
      ).after(empty);
    }
    if (empty) empty.hidden = Boolean(shown);
  }
  function prepare(root) {
    for (const area of root.querySelectorAll('.ph-compose textarea'))
      updateDraft(area);
    const scope = scoped(root);
    const search = scope.querySelector('[data-filter]');
    if (
      search?.placeholder === 'Search saved memories' &&
      scope.querySelector('.ph-cols')
    ) {
      const [type, order] = scope.querySelectorAll('.ph-cols select');
      type.dataset.memoryType = '';
      order.dataset.memorySort = '';
      scope.querySelectorAll('.ph-list .ph-item').forEach((item, i) => {
        item.dataset.memoryType = ['Project', 'Preference', 'Instruction'][i];
        item.dataset.date = [15, 16, 12][i];
      });
      sortMemories(order);
    }
    for (const el of root.querySelectorAll('[data-mixed]'))
      el.indeterminate = true;
  }
  function sortMemories(el) {
    const scope = scoped(el.closest('.ph-scene'));
    const items = [...scope.querySelectorAll('.ph-list .ph-item[data-date]')];
    const dir = el.selectedIndex === 0 ? -1 : 1;
    const sorted = items.sort(
      (a, b) => dir * (Number(a.dataset.date) - Number(b.dataset.date)),
    );
    scope.querySelector('.ph-list')?.replaceChildren(...sorted);
  }
  function outcome(button, message, tone = 'good') {
    const el = button.closest('.ph-actions') || button;
    const result = document.createElement('div');
    result.role = 'status';
    result.tabIndex = -1;
    mount(result, notice(message, tone));
    // An answered request leaves the message box and its result joins the chat.
    const box = button.closest('.ph-box.asking');
    if (box) {
      const thread = box.closest('.ph-thread');
      const fresh = document.createElement('div');
      mount(fresh, phPatterns.composer());
      const write = box.closest('.ph-write');
      if (thread) {
        thread.querySelector('.ph-transcript').append(result);
        thread.parentElement.querySelector('.ph-home small').textContent =
          'Ready';
      } else write.before(result);
      write.replaceWith(fresh.firstElementChild);
    } else el.replaceWith(result);
    result.focus({ preventScroll: true });
  }
  function download(name, data, type = 'text/plain') {
    const url = URL.createObjectURL(
      new Blob([data], { type: type + ';charset=utf-8' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  async function saveDiagram(svg) {
    const image = new Image();
    image.src =
      'data:image/svg+xml;charset=utf-8,' +
      encodeURIComponent(new XMLSerializer().serializeToString(svg));
    try {
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth * 2;
      canvas.height = image.naturalHeight * 2;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const link = document.createElement('a');
      link.download = 'print-workflow.png';
      link.href = canvas.toDataURL();
      link.click();
    } catch {
      notify('Couldn’t save the sample diagram.');
    }
  }
  function exportSample(scope, forChat) {
    const second =
      scope.querySelector('input[type=radio]:checked')?.value === '1';
    const markdown = forChat
      ? !second
      : scope.querySelector('select')?.value === 'Markdown';
    const detail = scope.querySelector('input[type=checkbox]')?.checked;
    const items = forChat
      ? [
          'You · Which printer should we use for 200 copies?',
          'anima · Both deliver by Friday. Lumen saves RM 120.',
          ...(detail ? ['Compared Lumen.pdf and Paperfold.pdf.'] : []),
        ]
      : [
          'Use Malaysian ringgit for cost comparisons.',
          ...(second
            ? []
            : [
                'Keep Friday afternoons free for design work.',
                'Ask before sending a message.',
              ]),
        ];
    const title = forChat ? 'Chat' : 'Memory';
    const body = markdown
      ? '# ' + title + ' sample\n\n' + items.join('\n\n') + '\n'
      : JSON.stringify({ sample: true, items }, null, 2);
    download(
      'anima-' + title.toLowerCase() + '-sample.' + (markdown ? 'md' : 'json'),
      body,
      markdown ? 'text/markdown' : 'application/json',
    );
  }
  function samplePage(scope, increment) {
    const counter = scope.querySelector('[data-pdf-page]');
    const page = Math.min(
      32,
      Math.max(1, parseInt(counter.textContent, 10) + increment),
    );
    const sheet = scope.querySelector('.ph-sheet');
    if (!sheet.dataset.original) sheet.dataset.original = sheet.innerHTML;
    if (page === 4) mount(sheet, sheet.dataset.original);
    else {
      const topics = [
        'Cover',
        'Contents',
        'Paper stock',
        'Print specifications',
        'Delivery',
        'Proof checklist',
      ];
      const heading = topics[page - 1] || 'Field notes';
      const body =
        page === 3
          ? 'Inner pages · 120 gsm uncoated paper.'
          : page === 5
            ? 'Friday delivery to Studio reception.'
            : 'Sample page from the Field guide preview.';
      mount(
        sheet,
        `<div class="ph-paper-label">FIELD GUIDE &nbsp; / &nbsp; ${String(page).padStart(2, '0')}</div><h3>${heading}</h3><p>${body}</p>`,
      );
    }
    counter.textContent = page + ' / 32';
    scope.querySelector('[data-act="prev-page"]').disabled = page === 1;
    scope.querySelector('[data-act="next-page"]').disabled = page === 32;
  }
  function showNextStep(current) {
    const next = current.nextElementSibling;
    current.hidden = true;
    next.hidden = false;
    next.querySelector('summary, button, select').focus();
  }
  function run(button, root) {
    const scope = scoped(root);
    const id = button.dataset.act;
    if (button.disabled) return;
    const responses = {
      approved: ['Approved in this preview. No external changes were made.'],
      resolved: ['Sample delivery marked as reviewed. Nothing was resent.'],
      decline: ['Declined. Nothing was changed.', 'info'],
      done: ['Reminder completed in this preview.'],
      snooze: ['Snoozed for 10 minutes in this preview.'],
      remind: ['Reminder added to this preview only.'],
      forget: ['Removed from the preview. The original sample is unchanged.'],
      saved: ['Saved in this preview.'],
      example: ['Example action completed.'],
    };
    if (responses[id]) return outcome(button, ...responses[id]);
    switch (id) {
      case 'refresh':
        return notify('Showing the latest sample');
      case 'undo-look': {
        mount(
          button.closest('.ph-feedback'),
          icon('check') + '<span>Text size restored to 16 px.</span>',
        );
        return;
      }
      case 'dismiss-card':
        button.closest('.ph-inset')?.remove();
        return;
      case 'dismiss-note':
        button.closest('.ph-feedback')?.remove();
        return;
      case 'revoke': {
        mount(
          button.closest('.ph-inset'),
          row(
            'user',
            'Maya',
            'Read only · Field guide',
            phPatterns.status('Access ended'),
          ),
        );
        return;
      }
      case 'preview-undo':
        return outcome(button, 'Previous draft restored in the preview.');
      case 'plan-update': {
        const draft = scope.querySelector('.ph-asking textarea');
        if (!draft.value.trim()) {
          draft.focus();
          return;
        }
        const old = scope.querySelector('.ph-asking');
        const note = draft.value;
        mount(
          old,
          phPatterns.intro('Plan updated') +
            '<p></p>' +
            actions(
              quiet('Edit again', 'plan-edit', 'pencil'),
              primary('Start plan', 'executing', 'play'),
            ),
        );
        old.querySelector('p').textContent = note;
        return;
      }
      case 'output-next': {
        const second = button.dataset.second !== 'yes';
        scope.querySelector('pre').textContent = second
          ? 'Field guide / Print\n  cover.png        620 KB\n  proof-notes.txt  740 B'
          : 'Field guide / Print\n  guide-v3.pdf     2.4 MB\n  print-brief.docx 82 KB\n  comparison.csv   1 KB';
        scope.querySelector('.ph-item small').textContent =
          'Read-only output · Page ' + (second ? '2' : '1') + ' of 2';
        button.dataset.second = second ? 'yes' : 'no';
        button.textContent = second ? 'First page' : 'Next page';
        return;
      }
      case 'save-excerpt':
        return download(
          'inventory-sample.txt',
          scope.querySelector('pre').textContent,
        );
      case 'version-prev':
      case 'version-next': {
        const original = id === 'version-prev';
        const target = scope.querySelector('[data-version-preview]');
        const img = original ? 'presence' : 'memory';
        mount(
          target,
          phPatterns.art(
            img,
            original
              ? 'First version · Pixel orb'
              : 'Second version · Memory loop',
            'preview-art',
          ) +
            phPatterns.intro(
              original ? 'Presence · Version 1' : 'Memory loop · Version 2',
              original
                ? 'Use a circular, dithered form.'
                : 'Use rose and ivory on a black canvas.',
            ),
        );
        const prev = scope.querySelector('[data-act="version-prev"]');
        const next = scope.querySelector('[data-act="version-next"]');
        prev.disabled = original;
        next.disabled = !original;
        prev.parentElement.querySelector('code').textContent = original
          ? '1 / 2'
          : '2 / 2';
        (original ? next : prev).focus();
        return;
      }
      case 'attach-audio':
      case 'insert-transcript': {
        const recorded = id === 'attach-audio';
        const draft = recorded
          ? 'Listen to this voice note.'
          : scope.querySelector('textarea').value;
        jump('chat');
        const composer = document.querySelector('#scene .ph-compose textarea');
        if (!composer) return;
        if (recorded) {
          const chips = document.createElement('div');
          chips.className = 'ph-chips';
          mount(
            chips,
            '<span class="ph-file-chip">' +
              icon('mic') +
              'Voice note.wav' +
              phPatterns.ib('Remove voice note', '!remove', 'close') +
              '</span>',
          );
          composer.closest('.ph-write').before(chips);
        }
        composer.value = draft;
        updateDraft(composer);
        composer.focus();
        return;
      }
      case 'remove-avatar': {
        const image = scope.querySelector('.preview-art');
        image.hidden = true;
        button.disabled = true;
        return notify('Preview image removed');
      }
      case 'add-task': {
        const input = scope.querySelector('input[type=text]');
        if (!input.value.trim()) {
          input.focus();
          return;
        }
        const list = scope.querySelector('.ph-list');
        const item = document.createElement('template');
        item.innerHTML = row(
          'clock',
          'New task',
          'Scout',
          phPatterns.status('Pending', 'warn'),
        );
        item.content.querySelector('strong').textContent = input.value;
        for (const img of item.content.querySelectorAll('img'))
          img.src = asset(img.getAttribute('src'));
        list.prepend(item.content);
        input.value = '';
        return;
      }
      case 'remove-rule': {
        const item = button.closest('.ph-item');
        mount(item, phPatterns.note('Rule removed from the preview.'));
        return;
      }
      case 'pause-job': {
        const paused = button.getAttribute('aria-pressed') !== 'true';
        const flag = scope.querySelector('.ph-item .ph-flag');
        flag.className = 'ph-flag ' + (paused ? 'warn' : 'good');
        flag.textContent = paused ? 'Paused' : 'Active';
        button.setAttribute('aria-pressed', String(paused));
        mount(
          button,
          icon(paused ? 'play' : 'pause') + (paused ? 'Resume' : 'Pause'),
        );
        return;
      }
      case 'trial-run':
        return notify('Sample run finished. No report was delivered.');
      case 'remove-job': {
        mount(
          scope.querySelector('.ph-setmain'),
          phPatterns.title('Automation removed') +
            phPatterns.note(
              'Previous reports remain in this sample conversation.',
            ) +
            phPatterns.link('All automations', 'automations', 'left'),
        );
        return;
      }
      case 'advance-update':
        return showNextStep(button.closest('.ph-update'));
      case 'remind-update':
      case 'reload-update':
      case 'dismiss-update':
        button.closest('aside').remove();
        scope
          .querySelector('.ph-compose textarea')
          .focus({ preventScroll: true });
        if (id === 'remind-update')
          return notify('Reminder deferred for 24 hours in this example.');
        if (id === 'reload-update')
          return notify('Simulated reload. Your draft is unchanged.');
        return;
      case 'stop-check': {
        mount(
          button.closest('.ph-actions'),
          phPatterns.notice(
            'The preview stays open. Stop the simulated app?',
            'warn',
          ) +
            quiet('Cancel', 'desktop') +
            b('Stop preview', 'unavailable', 'stop', 'danger'),
        );
        return;
      }
      case 'send':
        return sendDraft(button);
      case 'segment':
        return segment(button);
      case 'install-voice':
        showNextStep(button.closest('.ph-item'));
        return notify(
          'Kokoro is ready in this example. No files were downloaded.',
        );
      case 'live-mic':
      case 'live-camera':
      case 'live-screen': {
        const call = button.closest('.ph-live');
        button.setAttribute(
          'aria-pressed',
          String(button.getAttribute('aria-pressed') !== 'true'),
        );
        const mic = call.querySelector('[data-act="live-mic"]');
        const screen = call.querySelector('[data-act="live-screen"]');
        const camera = call.querySelector('[data-act="live-camera"]');
        // Anima sees one view at a time.
        if (button === camera) screen.setAttribute('aria-pressed', 'false');
        if (button === screen) camera.setAttribute('aria-pressed', 'false');
        const seeing = camera.getAttribute('aria-pressed') === 'true';
        const muted = mic.getAttribute('aria-pressed') === 'true';
        const screenShared = screen.getAttribute('aria-pressed') === 'true';
        const sharing = seeing || screenShared;
        call.querySelector('.ph-live-orb').hidden = sharing && !muted;
        call.querySelector('.ph-live-share').hidden = !sharing || muted;
        call.querySelector(':scope > h3').textContent = muted
          ? sharing
            ? 'Sharing paused'
            : 'Mic off'
          : seeing
            ? 'Sample camera on'
            : sharing
              ? 'Sample screen shared'
              : 'Listening';
        screen.disabled = muted && !screenShared;
        camera.disabled = muted && !seeing;
        const label = sharing
          ? muted
            ? 'Resume both'
            : 'Pause both'
          : muted
            ? 'Unmute'
            : 'Mute';
        mount(mic, icon(muted ? 'play' : sharing ? 'pause' : 'mic') + label);
        mount(
          camera,
          seeing ? icon('stop') + 'Stop camera' : icon('eye') + 'Camera',
        );
        mount(
          screen,
          screenShared
            ? icon('stop') + 'Stop sharing'
            : icon('computer') + 'Share screen',
        );
        return;
      }
      case 'voice-preview':
      case 'wave':
        return play(scope, button);
      case 'reset':
        return root.id === 'scene'
          ? document.querySelector('#reset-scene').click()
          : notify('Preview cancelled');
      case 'copy': {
        const part = button.closest('.ph-turn');
        const body = [...part.children]
          .filter((n) => !n.matches('.ph-byline, .ph-turn-tools, time'))
          .map((n) => n.innerText)
          .join('\n');
        return copy(body, 'Response copied');
      }
      case 'diagram-png':
        return saveDiagram(scope.querySelector('[data-diagram] svg'));
      case 'copy-table':
        return copy(
          scope.querySelector('table').innerText,
          'Visible events copied',
        );
      case 'dismiss':
        button.closest('.ph-toast,.ph-demo-toast')?.remove();
        return;
      case 'remove':
        (button.closest('.ph-file-chip,.ph-inset') || button).remove();
        return;
      case 'edit-queue': {
        const queue = button.closest('.ph-inset');
        const draft = scope.querySelector('.ph-compose textarea');
        draft.value = queue.querySelector('p').textContent;
        queue.remove();
        updateDraft(draft);
        draft.focus();
        return;
      }
      case 'export-chat':
      case 'export-memory':
        return exportSample(scope, id === 'export-chat');
      case 'reveal': {
        const input = button.closest('.ph-secret').querySelector('input');
        input.type = input.type === 'password' ? 'text' : 'password';
        const desc =
          input.type === 'password' ? 'Show sample key' : 'Hide sample key';
        button.setAttribute('aria-label', desc);
        button.title = desc;
        button.setAttribute('aria-pressed', String(input.type === 'text'));
        return;
      }
      case 'confirm-forget': {
        const options = button.closest('.ph-actions');
        mount(
          options,
          notice('Forget this sample memory?', 'warn') +
            quiet('Cancel', '!reset') +
            b('Forget memory', '!forget', 'trash', 'danger'),
        );
        options.querySelector('button').focus();
        return;
      }
      case 'file': {
        const table = scope.querySelector('table');
        if (table)
          return download(
            table.getAttribute('aria-label')?.includes('spend')
              ? 'usage-sample.csv'
              : 'printer-comparison.csv',
            [...table.rows]
              .map((r) =>
                [...r.cells].map((cell) => cell.textContent).join(','),
              )
              .join('\r\n'),
            'text/csv',
          );
        const paper = scope.querySelector('.ph-sheet,.ph-inset');
        return download('field-guide-excerpt.txt', paper.innerText);
      }
      case 'image': {
        const a = document.createElement('a');
        a.href =
          phosphorFiles['artwork/memory.png'] ||
          scope.querySelector('img.preview-art').src;
        a.download = 'memory.png';
        a.click();
        return;
      }
      case 'prev-page':
      case 'next-page':
        return samplePage(scope, id === 'next-page' ? 1 : -1);
      case 'sync':
      case 'check-service':
      case 'pair':
      case 'recheck':
      case 'rerun': {
        const messages = {
          sync: '18 files available in this sample.',
          pair: 'Sample chat paired.',
          rerun: '2 of 3 checks passed. Delivery is still missing.',
          recheck: 'Email still needs sign-in. Other checks passed.',
          'check-service': 'Preview check complete. No connection was opened.',
        };
        const warn = ['recheck', 'rerun'].includes(id);
        const target = button.closest('.ph-actions') || button;
        let result = target.nextElementSibling;
        if (!result?.hasAttribute('data-check-output')) {
          result = document.createElement('div');
          result.dataset.checkOutput = '';
          result.role = 'status';
          target.after(result);
        }
        mount(result, notice(messages[id], warn ? 'warn' : 'good'));
        return;
      }
      case 'add-demo': {
        const dest = scope.querySelector('[data-file-demo]');
        if (!dest.children.length)
          mount(
            dest,
            '<span class="ph-file-chip">' +
              icon('doc') +
              'Lumen.pdf' +
              phPatterns.ib('Remove file', '!remove', 'close') +
              '</span>',
          );
        return;
      }
      case 'demo-help':
        return notify('This control belongs to the local preview.');
      case 'clear-demo': {
        const input = scope.querySelector('input[type=search]');
        if (input) {
          input.value = '';
          filterList(scope);
          input.focus();
        }
        return;
      }
    }
  }
  function listen(root) {
    root.addEventListener('pointerdown', (event) => {
      const handle = event.target.closest('.ph-handle input');
      if (!handle) return;
      event.preventDefault();
      handle.focus({ preventScroll: true });
      handle.setPointerCapture(event.pointerId);
      const start = event.clientX,
        initial = Number(handle.value);
      const width = handle.closest('.ph-panes').clientWidth;
      handle.onpointermove = (e) => {
        handle.value = String(
          Math.round(initial + (100 * (e.clientX - start)) / width),
        );
        handle.dispatchEvent(new Event('input', { bubbles: true }));
      };
      handle.onlostpointercapture = () => {
        handle.onpointermove = null;
      };
    });
    root.addEventListener('dblclick', (event) => {
      const handle = event.target.closest('.ph-handle input');
      if (!handle) return;
      handle.value = '44';
      handle.dispatchEvent(new Event('input', { bubbles: true }));
    });
    root.addEventListener('click', (event) => {
      const trigger = event.target.closest('button[data-go],button[data-act]');
      if (!trigger || trigger.closest('[inert]')) return;
      if (trigger.dataset.go) return jump(trigger.dataset.go);
      run(trigger, root);
    });
    root.addEventListener('change', (event) => {
      const el = event.target;
      if (el.closest('[data-voice-engine], [data-voice-panel]')) stop();
      if (el.closest('[data-voice-engine]')) {
        const panels = el
          .closest('.ph-inset')
          .querySelectorAll('[data-voice-panel]');
        panels.forEach((panel, i) => {
          panel.hidden = el.selectedIndex !== i;
        });
      }
      if (el.hasAttribute('data-destination')) jump(el.value);
      if (
        el.hasAttribute('data-memory-type') ||
        (el.matches('.ph-cols select') &&
          root.querySelector('[placeholder="Search assignments"]'))
      )
        filterList(scoped(root));
      if (el.hasAttribute('data-memory-sort')) sortMemories(el);
    });
    root.addEventListener('input', (event) => {
      const el = event.target;
      if (el.matches('[data-filter]')) filterList(scoped(root));
      if (el.matches('.ph-compose textarea')) updateDraft(el);
      if (el.matches('.ph-handle input')) {
        const box = el.closest('.ph-panes');
        box.style.setProperty('--pane-width', el.value + '%');
        el.setAttribute('aria-valuetext', el.value + '% chat width');
        return;
      }
      if (el.matches('.ph-range input[type=range]')) {
        el.parentElement.querySelector('output').value = el.value + '%';
        if (el.closest('.ph-setmain')?.querySelector('.preview-art')) {
          el
            .closest('.ph-setmain')
            .querySelector('.preview-art').style.opacity = String(
            0.5 + el.value / 200,
          );
        }
      }
    });
    root.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      const target = event.target;
      if (
        target.matches('.ph-compose textarea') &&
        event.key === 'Enter' &&
        !event.shiftKey
      ) {
        const send = target.closest('.ph-compose').querySelector('.send');
        if (send) {
          event.preventDefault();
          send.click();
        }
      }
      const scope = scoped(root);
      if (
        event.key === 'Escape' &&
        scope.classList.contains('ph-window') &&
        !target.matches('select')
      ) {
        if (target.type === 'search' && target.value) return;
        event.preventDefault();
        scope.querySelector('.ph-window-head button').click();
        return;
      }
      const search = scope.querySelector('[data-filter]');
      if (!search || (!target.closest('.ph-item') && target !== search)) return;
      const rows = [...scope.querySelectorAll('button.ph-item:not([hidden])')];
      if (event.key === 'Enter' && target === search) {
        event.preventDefault();
        rows[0]?.click();
      }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        const index = rows.indexOf(target) + (event.key === 'ArrowUp' ? -1 : 1);
        if (index < 0) search.focus();
        else rows[index]?.focus();
      }
    });
  }
  return { listen, prepare, stop };
}
