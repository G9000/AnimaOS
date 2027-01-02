// Component examples share the product patterns and their local interactions.
function phSpecimens() {
  const {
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
    table,
    disclosure,
    brand,
    empty,
    loader,
    header,
    shell,
    page,
    chips,
    user,
    reply,
    composer,
    chat,
    seed,
    overlay,
    toast,
    settings,
  } = phPatterns;
  const hint = (name, content) =>
    `<div class="ph-tip">${ib(name, '!demo-help', 'info')}<span role="tooltip">${content}</span></div>`;
  const trigger = (text = 'Continue', variant = '') =>
    b(text, '!demo-help', '', variant);
  const sample = (state, markup) =>
    `<div class="ph-sample-state"><small>${state}</small>${markup}</div>`;
  const stateButton = (state, variant) =>
    sample(state, trigger('Continue', 'primary ' + variant));
  const secret = `<div class="ph-secret"><span>${icon('key-small')} Example key</span><div><input aria-label="Example key" readonly class="ph-control" type="password" value="preview-only-0123">${ib('Show sample key', '!reveal', 'eye')}</div></div>`;
  const accessChoices = [
    ['eye', 'Read only', 'Use the project files.'],
    ['pencil', 'Edit with approval', 'Review each proposed change.'],
  ];
  const chipList = `<div class="ph-chips" data-file-demo><span class="ph-file-chip">${icon('doc')}Lumen.pdf${ib('Remove file', '!remove', 'close')}</span></div>`;
  const demos = [
    ['essentials', 'Essentials', '', []],
    [
      'buttons',
      'Buttons',
      'Use one filled primary action per decision. Keep the 3 px corners and a visible keyboard cue.',
      [
        [
          'Action hierarchy',
          'Primary, secondary, quiet and inline actions.',
          actions(
            primary('Continue', '!demo-help', 'right'),
            trigger('Cancel'),
            quiet('Back', '!demo-help', 'left'),
            link('Learn more', 'permissions'),
          ),
          'workspace',
        ],
        [
          'Button states',
          'Compare the same action from rest to disabled.',
          `<div class="ph-states">${stateButton('Default', '') + stateButton('Hover', 'is-hover') + stateButton('Pressed', 'is-pressed') + stateButton('Keyboard', 'is-focused') + sample('Disabled', primary('Continue', ''))}</div>`,
          'key',
        ],
        [
          'Icon actions',
          'Give every standalone control a name and a keyboard target.',
          actions(
            ib('Add a file', 'add-menu', 'plus'),
            ib('Open history', 'recent', 'history'),
            ib('Search', 'search', 'search'),
            ib('Settings', 'profile', 'settings'),
            ib('Send sample', '!demo-help', 'send', 'primary'),
            ib('Send unavailable', null, 'send', 'primary'),
          ),
          'conversation',
        ],
        [
          'Destructive actions',
          'Use an explicit verb and keep Cancel available.',
          box(
            intro(
              'Forget this memory?',
              'The example will disappear from the current preview.',
            ) +
              actions(
                quiet('Cancel', '!demo-help'),
                b('Forget memory', '!forget', 'trash', 'danger'),
              ),
          ),
          'memory-edit',
        ],
      ],
    ],
    [
      'fields',
      'Fields',
      'A darker fill and a two-pixel bottom edge mark focus. Each field keeps its label when filled.',
      [
        [
          'Text entry',
          'Compare empty, filled, hover and keyboard focus.',
          stack(
            field(
              'Workspace name',
              '',
              'folder',
              'text',
              'Name your workspace',
            ),
            field('Your name', 'Alex'),
            field('Hover', 'Studio').replace(
              'class="ph-control"',
              'class="ph-control is-hover"',
            ),
            field('Keyboard focus', 'Field guide').replace(
              'class="ph-control"',
              'class="ph-control is-focused"',
            ),
          ),
          'new-project',
        ],
        [
          'Help and validation',
          'Explain a problem below the field, with a way to fix it.',
          stack(
            field('Model host', 'localhost', 'globe', 'url').replace(
              '<input ',
              '<input aria-invalid="true" aria-describedby="address-help" ',
            ),
            '<small id="address-help" class="bad">Include the protocol, for example http://localhost.</small>',
            field('Workspace path', 'D:/Anima/Studio').replace(
              '<input ',
              '<input readonly ',
            ),
            field('Account unavailable', 'Studio').replace(
              '<input ',
              '<input disabled ',
            ),
          ),
          'local-host',
        ],
        [
          'Protected value',
          'The visibility control only reveals an inert sample.',
          stack(secret, note('Never paste a real key into a design example.')),
          'key',
        ],
        [
          'Multiline',
          'Use a resizable field for longer instructions.',
          textarea(
            'Project instructions',
            'Include delivery in every price comparison. Cite the page that lists it.',
            4,
          ),
          'edit-document',
        ],
        [
          'Choice and schedule',
          'Use native selectors for time, date and recurring choices.',
          stack(
            select(
              'Repeat',
              ['Every Friday', 'Every weekday', 'Once'],
              'calendar',
            ),
            cols(
              field('Date', '2026-12-18', 'calendar', 'date'),
              field('Time', '16:00', 'clock', 'time'),
            ),
          ),
          'automation-edit',
        ],
        [
          'Search',
          'Filter in place and offer an explicit reset.',
          stack(
            filter('Search project files'),
            list(
              ['doc', 'Print brief.docx', 'Document', '', 'document'],
              [
                'chart',
                'Printer comparison.csv',
                'Spreadsheet',
                '',
                'file-preview',
              ],
            ),
            link('Clear search', '!clear-demo', 'again'),
          ),
          'files',
        ],
      ],
    ],
    [
      'selection',
      'Selection',
      'Let a single setting use a switch. Use radio buttons for mutually exclusive choices.',
      [
        [
          'Radio rows',
          'Selection changes the fill and indicator.',
          radios('Choose access', accessChoices, 1),
          'permissions',
        ],
        [
          'Checkboxes',
          'Unchecked, checked, mixed and unavailable states.',
          stack(
            check('All files').replace('<input ', '<input data-mixed '),
            check('Guide.pdf', true),
            check('Print brief.docx'),
            check('Archive · Locked').replace('<input ', '<input disabled '),
          ),
          'source-picker',
        ],
        [
          'Switches',
          'Show scope and consequences next to the switch.',
          stack(
            toggle(
              'Remember preferences',
              'Save across chats in Studio.',
              true,
            ),
            toggle('Post to a channel', 'Review the destination first.'),
          ),
          'memory',
        ],
        [
          'Segments and range',
          'Keep the active value and numeric readout visible.',
          stack(
            segments(
              'Message density',
              ['Compact', 'Comfortable', 'Spacious'],
              1,
            ),
            slider('Reading size', 64),
          ),
          'appearance',
        ],
        [
          'Attachments',
          'Identify the file and keep the remove target separate.',
          stack(chipList, link('Add sample file', '!add-demo', 'attach')),
          'attachments',
        ],
        [
          'Status and scope',
          'Use text alongside color and symbols.',
          stack(
            actions(
              tag('Field guide', 'doc'),
              tag('Read only', 'eye'),
              tag('Local model', 'computer-small'),
            ),
            actions(
              status('Ready', 'good'),
              status('Checking', 'accent'),
              status('Review', 'warn'),
              status('Blocked', 'bad'),
            ),
          ),
          'project',
        ],
      ],
    ],
    [
      'navigation',
      'Navigation',
      'Keep a clear path back. On small screens a labeled selector replaces the settings rail.',
      [
        [
          'Tabs',
          'The active page uses a short underline.',
          tabs('memory', [
            ['Saved', 'memory'],
            ['Facts', 'memory-facts'],
            ['People', 'memory-entities'],
            ['Core', 'core-memory'],
          ]),
          'memory',
        ],
        [
          'List rows',
          'Use the same slots for the icon, summary, status and destination.',
          list(
            [
              'folder',
              'Field guide',
              'Print quotes and proofs.',
              '',
              'project',
            ],
            [
              '@presence',
              'anima',
              'Main agent',
              status('Active', 'accent'),
              'profile',
            ],
            [
              'plug',
              'Studio library',
              'Account needs attention.',
              status('Review', 'warn'),
              'mcp-account',
            ],
          ),
          'agents',
        ],
        [
          'Disclosure',
          'Keep optional evidence one step away.',
          stack(
            disclosure(
              'Source files',
              chips(['Lumen.pdf', 'Paperfold.pdf']),
              true,
            ),
            disclosure(
              'Delivery terms',
              p('Both printers can deliver all 200 copies by Friday.'),
            ),
          ),
          'work-details',
        ],
        [
          'Commands',
          'Use arrow keys and Enter to select a result.',
          stack(
            filter('Find a command'),
            list(
              ['search', 'Search chats', '', '<kbd>Ctrl K</kbd>', 'search'],
              ['folder', 'Projects', '', '<kbd>P</kbd>', 'projects'],
              ['settings', 'Settings', '', '<kbd>Ctrl ,</kbd>', 'profile'],
            ),
          ),
          'commands',
        ],
        [
          'Compact settings',
          'Select a destination to see its full layout.',
          `<select class="ph-control" aria-label="Settings" data-destination>${phPatterns.destinations.flatMap(([, links]) => links.map(([id, name]) => `<option value="${id}">${name}</option>`)).join('')}</select>`,
          'profile',
        ],
        [
          'Pagination',
          'Keep the current position between the two directions.',
          actions(
            ib('Previous file', 'file-preview', 'left'),
            mono('2 / 3'),
            ib('Next file', 'document', 'right'),
          ),
          'pdf',
        ],
      ],
    ],
    [
      'overlays',
      'Overlays',
      'Keep the conversation behind transient controls. Return to it when the decision is complete.',
      [
        [
          'Confirmation',
          'Ask for one explicit decision.',
          box(
            intro(
              'Allow this change?',
              'Replace guide.pdf in the print folder.',
            ) +
              actions(
                quiet('Decline', '!decline'),
                primary('Allow once', '!approved', 'check'),
              ),
          ),
          'approval',
        ],
        [
          'Popover',
          'Anchor short actions near their trigger.',
          box(
            list(
              ['upload', 'Add files', 'From this device', '', 'attachments'],
              [
                'folder',
                'Project files',
                'Use an existing source',
                '',
                'files',
              ],
              [
                'link',
                'Connect a source',
                'Search a connected account',
                '',
                'connected-source',
              ],
            ),
          ),
          'add-menu',
        ],
        [
          'Side panel',
          'Keep the selected item visible while exposing its details.',
          box(
            intro('Edit memory', 'From the print comparison') +
              textarea(
                'Saved text',
                'Use Malaysian ringgit for cost comparisons.',
                2,
              ) +
              actions(
                quiet('Close', 'memory'),
                primary('Save', '!saved', 'check'),
              ),
          ),
          'memory-edit',
        ],
        [
          'Tooltip',
          'Hover or focus the info control. Essential guidance stays visible.',
          actions(
            p('Approval is required.'),
            hint(
              'About approvals',
              'Review each request before allowing a change.',
            ),
          ),
          'access-gate',
        ],
        [
          'Compact notification',
          'Provide a destination and a separate dismiss button.',
          box(
            row(
              'bell',
              'Print report ready',
              '2 tasks done · 1 decision open',
              ib('Dismiss', '!dismiss', 'close'),
            ) + link('Read report', 'weekly', 'right'),
          ).replace('ph-inset', 'ph-inset ph-demo-toast'),
          'report-toast',
        ],
        [
          'Search dialog',
          'Open commands, file search or history in context.',
          actions(
            b('Commands', 'commands', 'terminal'),
            b('Search', 'search', 'search'),
            b('History', 'recent', 'history'),
          ),
          'search',
        ],
      ],
    ],
    [
      'feedback',
      'Feedback',
      'Pair each state with a clear label and a useful next step.',
      [
        [
          'Inline messages',
          'Include a recovery action for failures.',
          stack(
            notice('Your draft stays on this device.'),
            notice('Changes saved.', 'good'),
            notice('Approval needed.', 'warn', link('Review', 'inbox')),
            notice('Connection failed.', 'bad', link('Retry', 'reconnect')),
            notice(
              'This view could not load. Reload Anima to try again.',
              'bad',
            ),
          ),
          'diagnostics',
        ],
        [
          'Progress and loading',
          'Show a percentage only when progress is measurable.',
          stack(progress('Reading project files', 64), loader(3)),
          'file-progress',
        ],
        [
          'Activity',
          'Show completed steps and keep the current step distinct.',
          steps([
            ['Read files', '2 quotes', 'done'],
            ['Compare totals', 'Checking delivery', 'active'],
            ['Prepare reply', 'Awaiting results'],
          ]),
          'executing',
        ],
        [
          'Empty state',
          'Give the first useful action a clear label.',
          empty(
            'folder',
            'No projects yet',
            'Create a space for related files and chats.',
            primary('New project', 'new-project', 'plus'),
          ),
          'project-empty',
        ],
        [
          'Recovery',
          'Keep failed work and the next action in the same place.',
          box(
            steps([
              ['Read sources', '2 of 2', 'done'],
              ['Post report', 'Studio access expired', 'failed'],
            ]) + link('Reconnect Studio', 'accounts', 'again'),
          ),
          'attempt',
        ],
        [
          'Offline',
          'Keep the draft and explain why sending is unavailable.',
          stack(
            notice(
              'Offline. The draft is still here.',
              'offline',
              link('Reconnect', 'reconnect'),
            ),
            `<div class="ph-thread">${notice('Waiting for connection.', 'offline')}${composer('Can we print this on Friday?', 'offline')}</div>`,
          ),
          'offline',
        ],
      ],
    ],
    [
      'data',
      'Data & files',
      'Align quantities and show units. Keep documents, citations and editable results connected to the source.',
      [
        [
          'Table',
          'Use row and column headings, plus a descriptive table label.',
          table(
            ['Printer', 'Delivery', 'Total'],
            [
              ['Lumen Press', 'Friday', 'RM 840'],
              ['Paperfold', 'Friday', 'RM 960'],
            ],
            'Quote comparison',
          ),
          'results',
        ],
        [
          'Metrics',
          'Label the quantity and the period.',
          cols(
            metric('Last 7 days', '200 requests'),
            metric('Peak day', 'Thursday'),
          ) + progress('anima · 146 of 200 requests', 73),
          'usage',
        ],
        [
          'Citation',
          'Give the file and page together.',
          box(
            row('doc', 'Lumen.pdf', 'Page 2 · Terms') +
              p('“All 200 copies are due by Friday.”') +
              link('Open source', 'citation', 'external'),
          ),
          'citation',
        ],
        [
          'Code and log text',
          'Use mono for content that benefits from character alignment.',
          stack(
            pre(
              '09:42:18  Mail     Sign-in expired\n09:41:03  Model    Run complete',
            ),
            disclosure('Build command', pre('bun run check')),
          ),
          'logs',
        ],
        [
          'Image preview',
          'Keep pixel art at an integer scale wherever possible.',
          stack(
            art('memory', 'Pixel memory loop', 'preview-art'),
            link('Review image', 'image-review', 'image'),
          ),
          'image-preview',
        ],
        [
          'Editable result',
          'Keep the value, unit and source on the same form.',
          stack(
            cols(
              field('Copies', '200', '', 'number'),
              field('Total (RM)', '840', '', 'number'),
            ),
            actions(
              b('View source', 'citation', 'doc'),
              primary('Save edit', '!saved', 'check'),
            ),
          ),
          'edit-result',
        ],
      ],
    ],
  ];
  const excerpts = [
    status('Ready', 'good'),
    status('Working', 'accent'),
    status('Needs you', 'warn'),
    status('Offline', 'warn'),
    composer(),
    composer('Ask about recycled paper.'),
    composer('One more thing…', 'working'),
    composer('Plan the print run', 'plan'),
    list(
      ['attach', 'Add a file', '', '', 'attachments'],
      ['folder', 'Use project files', '', '', 'files'],
    ),
    stack(
      segments('Mode', ['Ask', 'Plan', 'Do']),
      select('Model', ['Local model', 'Connected model']),
    ),
    list(
      ['chip', '/model', 'Choose a model', '', 'mode'],
      ['agents', '/agent', 'Choose an agent', '', 'agent-menu'],
    ),
    list(
      [
        '@presence',
        'anima',
        'Main agent',
        status('Active', 'accent'),
        'profile',
      ],
      ['search', 'Scout', 'Research helper', '', 'helper-profile'],
    ),
    user('Which printer should we use?', chips(['Lumen.pdf'])),
    reply(
      'I saved the new brief.',
      actions(b('View receipt', 'receipt', 'check')),
    ),
    box(
      label('Queued') +
        p('Ask about recycled paper too.') +
        actions(
          quiet('Edit', 'queued', 'pencil'),
          quiet('Remove', '!remove', 'close'),
        ),
    ),
    steps([
      ['Read quotes', '2 PDFs', 'done'],
      ['Compare delivery', 'Including fees', 'active'],
    ]),
    box(
      intro('Compare quotes', 'Review the steps before starting.') +
        link('View plan', 'plan', 'list'),
    ),
    box(
      row('check', 'Print brief updated', 'Saved in Field guide') +
        link('Undo change', 'undo', 'undo'),
    ),
    notice(
      'Model unavailable. Your draft is saved.',
      'bad',
      link('Retry', 'resume'),
    ),
    box(
      row('bell', 'Confirm the paper stock', 'Due now') +
        actions(
          b('Done', '!done', 'check'),
          quiet('Snooze', '!snooze', 'snooze'),
        ),
    ),
    row(
      'calendar',
      'Friday print report',
      '4:00 pm · Every Friday',
      '',
      'automation-edit',
    ),
    list(
      ['check', 'Scout', 'Compared 2 quotes.', '', 'results'],
      ['check', 'Builder', 'Prepared a patch.', '', 'coding-ask'],
    ),
    row(
      'idea',
      'Compare print quotes',
      'Draft skill · Needs review',
      '',
      'skill-draft',
    ),
    composer(
      '',
      '',
      phPatterns.asking(
        'Replace guide.pdf?',
        'Field guide / print, saved on Friday',
        '',
        primary('Replace', '!approved'),
        quiet('Don’t replace', '!decline'),
      ),
    ),
    notice('Reminder · Confirm paper stock.', 'pending', link('Open', 'due')),
    notice('Weekly report posted.', 'good', link('Read report', 'weekly')),
    notice('Offline. Draft kept here.', 'offline', link('Reconnect', 'resume')),
    notice('Print brief saved.', 'good', link('Undo', 'undo')),
    progress('Core memory · 640 of 1,000 characters', 64),
  ];
  const matches = phCoverage.filter(
    (r) => r[0] === 'Design states' && r[1].startsWith('e0xQKb/'),
  );
  if (matches.length !== excerpts.length)
    throw Error('Check chat-kit excerpts against the design board.');
  demos.push([
    'chat-kit',
    'Chat kit',
    'The 29 parts of the original chat board, in board order. Each part links to the complete screen.',
    matches.map(([, path, title, dest], i) => [
      title,
      '',
      excerpts[i],
      dest.split('/')[1],
    ]),
  ]);
  return demos;
}

function phComponents({
  mount,
  interaction,
  syncDetail,
  copy,
  fileAction,
  markupFor,
}) {
  const families = phSpecimens();
  const nav = document.querySelector('#spec-nav');
  const source = document.querySelector('#original-specs');
  const sheet = document.querySelector('#spec-sheet');
  const triggers = new Map();
  for (const [id, title] of families) {
    const control = document.createElement('button');
    control.type = 'button';
    control.textContent = title;
    control.onclick = () => {
      show(id);
      syncDetail('components', id);
    };
    nav.append(control);
    triggers.set(id, control);
  }
  function show(id) {
    const [key, , summary, items] =
      families.find((s) => s[0] === id) || families[0];
    const core = key === 'essentials';
    for (const [name, button] of triggers)
      button.setAttribute('aria-pressed', String(key === name));
    source.hidden = !core;
    sheet.hidden = core;
    sheet.replaceChildren();
    fileAction(
      document.querySelector('#spec-css'),
      core ? 'components.css' : 'patterns.css',
      core ? 'Save controls CSS' : 'Save patterns CSS',
    );
    if (core) return;
    const heading = document.createElement('div');
    heading.className = 'spec-lead';
    const lead = document.createElement('p');
    lead.textContent = summary;
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'text-action';
    reset.textContent = 'Reset examples';
    reset.onclick = () => {
      show(key);
      triggers.get(key).focus({ preventScroll: true });
    };
    heading.append(lead, reset);
    const grid = document.createElement('div');
    grid.className = 'spec-grid';
    for (const [title, caption, html, target] of items) {
      const sample = document.createElement('article');
      sample.className = 'spec-sample';
      const header = document.createElement('div');
      const name = document.createElement('h3');
      name.textContent = title;
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'muted-link';
      action.textContent = 'Copy HTML';
      action.setAttribute('aria-label', 'Copy HTML for ' + title);
      action.onclick = () => copy(markupFor(html), 'Component markup copied');
      header.append(name, action);
      sample.append(header);
      if (caption) {
        const p = document.createElement('p');
        p.textContent = caption;
        sample.append(p);
      }
      const preview = document.createElement('div');
      preview.className = 'ph-scene';
      mount(preview, html);
      interaction.listen(preview);
      sample.append(preview);
      const full = document.createElement('a');
      full.className = 'text-action';
      full.href = '#screens/' + target;
      full.textContent = phPatterns.lookup.get(target).title + ' ↗';
      sample.append(full);
      grid.append(sample);
    }
    sheet.append(heading, grid);
    for (const root of grid.querySelectorAll('.ph-scene'))
      interaction.prepare(root);
  }
  return { show, title: (id) => triggers.get(id)?.textContent };
}
