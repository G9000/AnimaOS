(() => {
  const {
    add,
    icon,
    art,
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
    section,
    box,
    status,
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
    filter,
    metric,
    progress,
    table,
    empty,
    shell,
    page,
    chips,
    reply,
    chat,
    overlay,
    settings,
  } = phPatterns;

  const projectTabs = (id) =>
    tabs(id, [
      ['Conversations', 'project'],
      ['Knowledge', 'knowledge'],
      ['Files', 'files'],
      ['Report', 'project-report'],
    ]);
  const projectArt = (name) => art(name, '', 'emblem');
  const projectHead = () =>
    `<div class="ph-project-title">${projectArt('layers')}${title('Field guide', 'Print quotes, proofs and delivery.')}</div>`;
  const docs = () =>
    list(
      ['doc', 'guide-v3.pdf', '2.4 MB · Today', '', 'pdf'],
      ['doc', 'Print brief.docx', '82 KB · Yesterday', '', 'document'],
      ['chart', 'Printer comparison.csv', '1 KB · Monday', '', 'tracker'],
      ['image', 'Cover options', '3 illustrations', '', 'images'],
    );
  const sources = () =>
    list(
      [
        'folder',
        'Studio / Print',
        'Local folder · 12 files',
        status('Linked', 'good'),
        'folder-grant',
      ],
      [
        'doc',
        'Print brief.docx',
        'Uploaded yesterday',
        status('Ready', 'good'),
        'document',
      ],
      [
        'plug',
        'Drive / Quotes',
        'Studio account',
        status('Sync paused', 'warn'),
        'connected-source',
      ],
    );
  const file = (name, metadata, body, back = 'files') =>
    overlay(
      name,
      stack(
        note(metadata),
        body,
        actions(
          quiet('Back', back, 'left'),
          primary('Sample download', '!file', 'download'),
        ),
      ),
      { type: 'large', back, base: page('Workspace files', 'Studio', docs()) },
    );
  const trackerTable = () =>
    table(
      ['Task', 'Owner', 'Status'],
      [
        ['Approve cover', 'Alex', status('Done', 'good')],
        ['Print 200 copies', 'Lumen', status('In review', 'warn')],
        ['Collect boxes', 'Studio', 'Friday'],
      ],
      'Field guide task tracker',
    );
  const sheet = () =>
    `<div class="ph-sheet"><div class="ph-paper-label">FIELD GUIDE &nbsp; / &nbsp; 04</div><h3>Print specifications</h3><p>Trim to A5. Allow 3 mm of bleed on each side.</p><p><mark>All 200 copies are due by Friday.</mark></p><p>Use the approved rose cover. Include two folded proofs for the studio.</p></div>`;
  const media = () =>
    `<div class="ph-media">${['memory', 'voice', 'presence'].map((name, i) => `<button type="button" data-go="image-preview">${art(name, '')}<span>${['Memory loop', 'Voice ribbon', 'Presence'][i]}</span></button>`).join('')}</div>`;
  add({
    projects: () =>
      page(
        'Projects',
        'Conversations and sources grouped by project.',
        actions(primary('New project', 'new-project', 'plus')) +
          filter('Search projects') +
          list(
            [
              '@layers',
              'Field guide',
              'Print quotes, proofs and delivery',
              'Today',
              'project',
            ],
            [
              '@iris',
              'Photo archive',
              'Contact sheets and selects',
              'Monday',
              'images',
            ],
            [
              '@pages',
              'Studio notes',
              'Interviews and sketches',
              '14 Dec',
              'project-empty',
            ],
          ),
      ),
    'new-project': () =>
      overlay(
        'New project',
        stack(
          field('Project name', 'Field guide', 'folder'),
          textarea('Description', 'Print quotes, proofs and delivery.', 2),
          select('Emblem', ['Layers', 'Iris', 'Pages']),
          check('Use local workspace files', true),
          actions(
            quiet('Cancel', 'projects'),
            primary('Create project', 'project'),
          ),
        ),
        { back: 'projects' },
      ),
    project: () =>
      shell(
        `<div class="ph-page">${projectHead() + projectTabs('project') + list(['chat', 'Compare printer quotes', 'Two quotes · Today', '', 'conversation'], ['chat', 'Confirm the binding', 'Last week', '', 'history']) + actions(primary('New chat', 'chat', 'plus'), quiet('Add sources', 'source-types', 'book'), quiet('Members', 'project-members', 'agents'))}</div>`,
      ),
    'project-empty': () =>
      page(
        'Studio notes',
        'Interviews and sketches',
        projectTabs('project') +
          empty(
            'chat',
            'Start a conversation',
            'There are no conversations here yet.',
            actions(
              primary('New chat', 'chat'),
              quiet('Add sources', 'source-picker'),
            ),
          ),
      ),
    knowledge: () =>
      shell(
        `<div class="ph-page">${projectHead() + projectTabs('knowledge') + sources() + actions(primary('Add sources', 'source-types', 'plus'), quiet('Search', 'knowledge-results', 'search'), quiet('Context for chat', 'chat-scope'))}</div>`,
      ),
    'source-picker': () =>
      overlay(
        'Add sources',
        stack(
          filter('Find a file'),
          check('Print brief.docx', true),
          check('Lumen.pdf', true),
          check('Paperfold.pdf'),
          list(
            [
              'plug',
              'Connected services',
              'Drive and Microsoft files',
              '',
              'connected-source',
            ],
            ['folder', 'Link a local folder', '', '', 'folder-grant'],
          ),
          actions(
            quiet('Cancel', 'knowledge'),
            primary('Add selected', 'knowledge'),
          ),
        ),
        { back: 'knowledge' },
      ),
    'connected-source': () =>
      overlay(
        'Connected files',
        stack(
          select('Account', ['Studio · Drive', 'Studio · Microsoft'], 'plug'),
          filter('Search connected files'),
          list(
            [
              'doc',
              'Print order.pdf',
              'Quotes · Today',
              check('Include', true),
            ],
            [
              'doc',
              'Delivery dates.xlsx',
              'Schedules · Yesterday',
              check('Include'),
            ],
          ),
          note('Only selected files will be added.'),
          primary('Add to Field guide', 'knowledge'),
        ),
        { back: 'knowledge' },
      ),
    'folder-grant': () =>
      overlay(
        'Link a folder',
        stack(
          box(row('folder', 'D:/Studio/Print', '12 local files')),
          radios('Folder access', [
            ['eye', 'Read only', 'Use files as project context'],
            ['pencil', 'Allow edits', 'Ask before changing a file'],
          ]),
          notice('Access applies only to this project.'),
          actions(
            quiet('Cancel', 'knowledge'),
            primary('Link folder', 'knowledge'),
          ),
        ),
        { back: 'knowledge' },
      ),
    citation: () =>
      overlay(
        'Source · page 4',
        stack(
          row('doc', 'guide-v3.pdf', 'Field guide · Print specifications'),
          `<blockquote>All 200 copies are due by Friday.</blockquote>`,
          note('Cited in “Compare printer quotes”.'),
          actions(
            quiet('Back to chat', 'conversation'),
            primary('Open page', 'pdf', 'external'),
          ),
        ),
        { type: 'right' },
      ),
    'chat-scope': () =>
      overlay(
        'Sources for this chat',
        stack(
          toggle('Project knowledge', 'Field guide · 3 sources', true),
          toggle('Workspace files', 'Studio / Print', true),
          toggle('Connected search', 'Only when requested'),
          notice('Other chats keep their own settings.'),
          primary('Use these sources', 'conversation'),
        ),
        { type: 'popover' },
      ),
    'project-report': () =>
      page(
        'Field guide',
        'Weekly project report · 14–20 December',
        projectTabs('project-report') +
          cols(
            metric('Print budget', 'RM 1,000'),
            metric('Remaining', 'RM 160'),
          ) +
          section(
            'Latest decision',
            p(
              'Lumen Press can deliver all 200 copies on Friday. The draft is ready to review.',
            ),
            chips(['Lumen.pdf', 'Paperfold.pdf']),
          ) +
          actions(
            link('Review draft', 'mail-review', 'mail'),
            quiet('All reports', 'weekly'),
          ),
      ),
    files: () =>
      settings(
        'files',
        'Files',
        filter('Search workspace files') +
          docs() +
          actions(link('Change folder', 'workspace-switch', 'folder')),
        'D:/Anima/Studio',
      ),
    attachments: () =>
      chat(reply('Add the two printer quotes and I’ll compare them.'), {
        draft: 'Compare these two PDFs.',
        extra: `<div class="ph-chips">${['Lumen.pdf', 'Paperfold.pdf'].map((name) => `<span class="ph-file-chip">${icon('doc')}${name}${ib('Remove ' + name, '!remove', 'close')}</span>`).join('')}</div>`,
      }),
    'file-progress': () =>
      overlay(
        'Adding files',
        stack(
          row('check', 'Print brief.docx', '82 KB', status('Ready', 'good')),
          progress('guide-v3.pdf', 68),
          notice(
            'Cover.psd could not be read.',
            'bad',
            link('Retry', 'attachments'),
          ),
          actions(
            quiet('Cancel', 'chat'),
            primary('Use ready files', 'attachments'),
          ),
        ),
        { back: 'attachments' },
      ),
    'file-rule': () =>
      overlay(
        'File access denied',
        stack(
          row(
            'lock',
            'Studio / Private / notes.md',
            'Outside the approved folder',
          ),
          notice(
            'Choose a file inside Studio / Print or review the folder access.',
            'warn',
          ),
          actions(
            quiet('Review access', 'folder-grant'),
            primary('Choose another', 'source-picker'),
          ),
        ),
        { back: 'files' },
      ),
    'file-preview': () =>
      file(
        'Printer comparison.csv',
        'Generated in Field guide · 2 data rows',
        table(
          ['Printer', 'Copies', 'Total'],
          [
            ['Lumen Press', '200', 'RM 840'],
            ['Paperfold', '200', 'RM 960'],
          ],
        ) + link('Go to source chat', 'conversation', 'chat'),
      ),
    pdf: () =>
      file(
        'guide-v3.pdf',
        'PDF · 2.4 MB',
        sheet() +
          actions(
            ib('Previous page', '!prev-page', 'left'),
            `<code data-pdf-page>4 / 32</code>`,
            ib('Next page', '!next-page', 'right'),
            link('View citation', 'citation'),
          ),
      ),
    document: () =>
      file(
        'Print brief.docx',
        'Word document · Version 3',
        box(
          intro('Field guide · Print brief', 'Final trim and binding') +
            p(
              'Print 200 copies. Use 120 gsm recycled stock for the inner pages, and a matte finish on the cover.',
            ) +
            list(['calendar', 'Delivery', 'Friday · Studio reception']),
        ) + link('Review suggested edit', 'edit-document', 'pencil'),
      ),
    'edit-document': () =>
      overlay(
        'Suggested change',
        stack(
          row('doc', 'Print brief.docx', 'Paragraph 2 · One edit'),
          `<div class="ph-diff"><del>Deliver the printed copies next week.</del><ins>Deliver 200 copies by Friday at 3 pm.</ins></div>`,
          actions(
            quiet('Reject edit', 'document'),
            primary('Apply to preview', 'receipt', 'check'),
          ),
        ),
        { back: 'document' },
      ),
    images: () =>
      page(
        'Image gallery',
        'Photo archive · 3 images',
        media() +
          actions(
            link('Review selection', 'image-review', 'eye'),
            quiet('Versions', 'image-versions', 'history'),
            quiet('All projects', 'projects', 'folder'),
          ),
      ),
    'image-review': () =>
      overlay(
        'Review image',
        stack(
          art('memory', 'Rose pixel loop', 'preview-art'),
          row('image', 'Memory loop.png', 'Photo archive · Cover options'),
          notice('This adds a copy to Field guide.'),
          actions(
            quiet('Cancel', 'images'),
            primary('Approve copy', '!approved', 'check'),
          ),
        ),
        { back: 'images' },
      ),
    'image-preview': () =>
      overlay(
        'Memory loop.png',
        stack(
          art('memory', 'Rose and ivory pixel loop', 'preview-art'),
          row('image', '164 × 164 px', 'Transparent PNG · Photo archive'),
          actions(
            quiet('Back', 'images', 'left'),
            primary('Save PNG', '!image', 'download'),
          ),
        ),
        { back: 'images', type: 'large' },
      ),
    results: () =>
      overlay(
        'Results',
        stack(
          list(
            ['list', 'Production tracker', '3 tasks · Editable', '', 'tracker'],
            ['chart', 'Printer comparison', 'CSV · 2 rows', '', 'artifact'],
            ['doc', 'Project summary', 'Ready to review', '', 'project-report'],
            ['image', 'Cover options', '3 images', '', 'images'],
          ),
          link('Open all files', 'files', 'folder'),
        ),
        { type: 'right' },
      ),
    tracker: () =>
      page(
        'Production tracker',
        'Field guide · Updated 9:42 am',
        trackerTable() +
          actions(
            link('Edit a task', 'edit-result', 'pencil'),
            quiet('All results', 'results'),
          ),
      ),
    'edit-result': () =>
      overlay(
        'Edit task',
        stack(
          field('Task', 'Print 200 copies'),
          cols(
            field('Owner', 'Lumen'),
            select('Status', ['In review', 'Ready', 'Done']),
          ),
          field('Due', 'Friday, 3 pm', 'calendar'),
          actions(quiet('Cancel', 'tracker'), primary('Save task', 'tracker')),
        ),
        { back: 'tracker' },
      ),
  });
})();
