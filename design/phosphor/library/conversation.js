(() => {
  const {
    add,
    b,
    primary,
    quiet,
    link,
    actions,
    stack,
    title,
    intro,
    p,
    note,
    pre,
    label,
    section,
    box,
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
    filter,
    progress,
    steps,
    table,
    disclosure,
    brand,
    page,
    chips,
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
    chat,
    seed,
    overlay,
    toast,
  } = phPatterns;

  const prompt = user(
    'Which printer should we use for 200 copies of the field guide?',
    chips(['Lumen.pdf', 'Paperfold.pdf']),
  );
  const quotes = table(
    ['Printer', 'Delivery', 'Total'],
    [
      ['Lumen Press', 'Friday', 'RM 840'],
      ['Paperfold', 'Friday', 'RM 960'],
    ],
    'Quotes for 200 copies',
  );
  const response = reply(
    'I’d pick <strong>Lumen Press</strong>. Both can deliver by Friday, and Lumen saves <strong>RM 120</strong> including delivery.',
    quotes +
      result(
        'mail',
        'Reply to Lumen',
        'Draft, not sent',
        'mail-review',
        'Review',
      ),
  );
  const run = user('Check both quotes and put the best one in my draft.');
  const working = reply(
    'Both printers can deliver on Friday.',
    section(
      '',
      steps([
        ['Read both quotes', '2 files', 'done'],
        ['Comparing delivery costs', 'Lumen Press and Paperfold', 'active'],
        ['Prepare a reply', 'You’ll review it before sending'],
      ]),
    ) + link('Work details', 'work-details', 'list'),
  );
  const queue = box(
    label('Queued') +
      p('Please ask about recycled paper too.') +
      actions(
        quiet('Edit draft', '!edit-queue', 'pencil'),
        quiet('Steer', 'steer', 'focus'),
        quiet('Remove', '!remove', 'close'),
      ),
  );
  const lumenLetter = () =>
    letter(
      '<strong>Field guide, 200 copies</strong>',
      'Hello,',
      'Please confirm 200 copies at RM 840 including Friday delivery. Can you include a recycled paper sample?',
      'Alex',
    );
  const arrived = () =>
    p(
      'Lumen confirmed Friday delivery and can add a recycled paper sample for free. I put the delivery in your calendar.',
    ) +
    result('doc', 'Order form.pdf', 'From Lumen Press, 1 page', 'letter') +
    result('calendar', 'Delivery from Lumen Press', 'Friday, 3:00 to 3:30 pm');
  const yesterday = () =>
    fold(
      'Which printer should we use for 200 copies of the field guide?',
      'I’d pick Lumen Press. Both can deliver by Friday, and Lumen saves RM 120 including delivery.',
      quotes,
    ) +
    fold(
      'email Lumen and ask for a recycled paper sample too',
      'Sent. I’ll tell you here when they reply.',
      result(
        'mail',
        'Field guide, 200 copies',
        'Sent to quotes@lumen.example',
        'mail-open',
      ),
    );
  const morning = () =>
    chat(
      earlier(
        'Friday 18 December',
        '2 things',
        fold(
          'What did we decide about the cover?',
          'You chose the rose cover and a run of 200 copies.',
        ) +
          fold(
            'remind me to confirm the paper stock at three',
            'I’ll remind you today at 3:00 pm.',
          ),
      ) +
        day('Yesterday') +
        yesterday() +
        day('Today') +
        away(arrived()),
    );
  // An opened result sits beside the chat and closes back to the same place.
  const beside = (content, name, back, body) =>
    phPatterns.header() +
    `<div class="ph-panes beside">
 <div><div class="ph-transcript">${content}</div>${phPatterns.composer()}</div>
 <div class="ph-handle"><input type="range" min="32" max="62" value="50" aria-label="Resize chat and document"></div>
 <div><div class="ph-window-head"><h3>${name}</h3>${phPatterns.ib('Close', back, 'close')}</div>${body}</div></div>`;
  const orderForm = () =>
    beside(
      day('Today') + away(arrived()),
      'Order form.pdf',
      'morning',
      letter(
        '<strong>Lumen Press · Order 1184</strong>',
        'Field guide, A5, 32 pages, rose cover',
        '200 copies at RM 3.95',
      ) +
        table(
          ['Item', 'Total'],
          [
            ['Printing', 'RM 790'],
            ['Delivery on Friday', 'RM 50'],
            ['Recycled paper sample', 'Free'],
            ['Total', 'RM 840'],
          ],
          'Order total',
        ) +
        actions(link('Save a copy', '!file', 'download')),
    );
  const sentMail = () =>
    user('email Lumen and ask for a recycled paper sample too') +
    reply(
      'Sent. I’ll tell you here when they reply.',
      result(
        'mail',
        'Field guide, 200 copies',
        'Sent to quotes@lumen.example at 9:44 am',
        'mail-open',
      ),
    );
  const current = () =>
    actions(
      link('Go to Field guide', 'project', 'folder'),
      quiet('New chat', 'chat', 'plus'),
    );
  const paused = (step) => status(step, 'warn');
  const keyHint = (k) => `<kbd>${k}</kbd>`;
  const items = () =>
    list(
      [
        'chat',
        'Compare printer quotes',
        'Field guide · 9:42 am',
        '',
        'conversation',
      ],
      [
        'chat',
        'Update the cover copy',
        'Field guide · Yesterday',
        '',
        'document',
      ],
      ['chat', 'Plan a studio visit', 'Studio notes · Monday', '', 'history'],
      ['folder', 'Field guide', 'Project · 4 sources', '', 'project'],
    );
  const inboxTabs = (id) =>
    tabs(id, [
      ['Needs you · 3', 'inbox'],
      ['Done today', 'done'],
    ]);
  const planRows = (inProgress) =>
    steps([
      ['Read the quotes', '2 attached PDFs', inProgress ? 'done' : ''],
      [
        'Compare total prices',
        'Include delivery and tax',
        inProgress ? 'active' : '',
      ],
      ['Draft a reply', 'Stop before sending'],
    ]);
  const sent = () =>
    chat(
      user('Save the comparison in the project.') +
        reply(
          'Saved the comparison to the Field guide folder.',
          result(
            'doc',
            'Printer comparison.csv',
            'Field guide, 2 rows',
            'file-preview',
          ) + actions(quiet('Undo', 'undo', 'undo')),
        ),
    );
  const openTools = () =>
    list(
      ['search', 'Find a conversation', '', keyHint('Ctrl K'), 'search'],
      ['folder', 'Open a project', '', keyHint('P'), 'projects'],
      ['inbox', 'Review requests', '', keyHint('R'), 'inbox'],
      ['settings', 'Settings', '', keyHint('Ctrl ,'), 'profile'],
    );
  const recap = () =>
    reply('The latest saved quote is from Lumen Press.', chips(['Lumen.pdf']));
  const workflow = `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="88" viewBox="0 0 420 88" role="img" aria-label="Draft to review to print" style="display:block;width:100%;height:auto">
    <rect width="420" height="88" fill="#000"/>
    <path d="M124 44h28m-7-6 7 6-7 6m123-6h28m-7-6 7 6-7 6" fill="none" stroke="#ef67b1" stroke-width="2"/>
    ${['Draft', 'Review', 'Print'].map((text, i) => `<g transform="translate(${8 + i * 144},21)"><rect width="116" height="46" fill="#17171a" stroke="#a4a3ad"/><text x="58" y="29" text-anchor="middle" fill="#f4f3ef" font-size="18" font-family="sans-serif">${text}</text></g>`).join('')}
  </svg>`;
  const rich = () =>
    chat(
      user(
        'Show the print specs, export settings and steps for the field guide.',
      ) +
        reply(
          'Export a <strong>press-ready PDF</strong>. For a 3 mm bleed on each side, the full width is <math><mn>148</mn><mo>+</mo><mn>2</mn><mo>×</mo><mn>3</mn><mo>=</mo><mn>154</mn><mtext> mm</mtext></math>.',
          `<ul><li>A5 portrait, 32 pages</li><li>Embed all fonts</li></ul>` +
            `<pre><code>{
  <span style="color:var(--ph-petal)">"file"</span>: <span style="color:var(--ph-success)">"guide-v3.pdf"</span>,
  <span style="color:var(--ph-petal)">"bleedMm"</span>: <span style="color:var(--ph-warning)">3</span>
}</code></pre>` +
            section(
              'Print workflow',
              workflow,
              actions(quiet('Expand diagram', 'diagram', 'expand')),
              disclosure(
                'Show source',
                pre('flowchart LR\n  A[Draft] --> B[Review] --> C[Print]'),
              ),
            ) +
            actions(
              link('Source · page 4', 'pdf', 'doc'),
              quiet('Save to memory', 'memory-save', 'memory'),
            ),
        ),
    );
  add({
    conversation: () => chat(prompt + response),
    morning,
    letter: orderForm,
    'mail-sent': () => chat(sentMail()),
    'mail-open': () =>
      beside(
        sentMail(),
        'Sent email',
        'mail-sent',
        note('To quotes@lumen.example · 9:44 am') + lumenLetter(),
      ),
    chat: () =>
      chat('', {
        extra: `<div class="ph-greeting">${title('What should we work on?')}</div>`,
        tail: actions(
          quiet('Add a file', 'add-menu', 'plus'),
          quiet('Open a project', 'projects', 'folder'),
        ),
      }),
    today: () =>
      page(
        'Today',
        'Monday, 21 December',
        section(
          'Waiting for you',
          list(
            [
              'mail',
              'Review the reply to Lumen',
              'Quote for 200 copies',
              paused('Review'),
              'mail-review',
            ],
            ['clock', 'Send the final artwork', 'Today at 3:00 pm', '', 'due'],
          ),
        ) +
          section('Continue working', items()) +
          current(),
      ),
    history: () =>
      chat(
        user('What did we decide on Friday?') +
          reply(
            'We chose a two-color cover and a run of 200 copies.',
            link('See project notes', 'citation', 'book'),
          ) +
          user('How much is left in the budget?') +
          reply(
            'At RM 840 for printing, you have <strong>RM 160 left</strong> from the RM 1,000 budget.',
          ),
      ),
    rich,
    diagram: () =>
      overlay(
        'Print workflow',
        `<div data-diagram tabindex="0" role="region" aria-label="Diagram preview" style="overflow:auto">${workflow}</div>` +
          segments('Diagram zoom', ['Fit', '150%', '200%', '300%']) +
          actions(quiet('Save PNG', '!diagram-png', 'download')),
        { back: 'rich', base: rich(), type: 'large' },
      ),
    thinking: () =>
      chat(prompt + working, {
        state: 'working',
        status: status('Working', 'accent'),
      }),
    queued: () =>
      chat(prompt + working, {
        state: 'working',
        extra: queue,
        status: status('Working', 'accent'),
      }),
    question: () =>
      chat(
        user('Prepare the final artwork for Friday.') +
          reply('The pages are ready. I need one choice from you first.'),
        {
          status: paused('Waiting for your answer'),
          ask: asking(
            'Which cover do you want to use?',
            '',
            radios('Cover', [
              ['image', 'Rose edition', 'Matches the sample proof'],
              ['image', 'Black edition', 'Single-color print'],
            ]),
            primary('Use this cover', 'executing'),
            quiet('Skip', 'conversation'),
          ),
        },
      ),
    offline: () =>
      chat(seed, {
        draft: 'Ask Lumen for the paper options.',
        extra: notice(
          'Offline. Your draft has not been sent.',
          'offline',
          link('Reconnect', 'conversation'),
        ),
        state: 'offline',
        status: paused('Offline'),
      }),
    'model-error': () =>
      chat(
        run +
          notice(
            'The local model stopped responding. Your draft is still here.',
            'bad',
          ) +
          actions(
            b('Choose model', 'mode', 'chip'),
            primary('Try again', 'thinking', 'again'),
          ),
        { draft: 'Compare the two quotes.' },
      ),
    compacted: () =>
      chat(
        disclosure(
          'Earlier messages · 18 summarized',
          p(
            'You approved the cover, set a limit of RM 1,000 and attached both quotes.',
          ) + link('Open original messages', 'history'),
        ) +
          user('Remind me which printer was cheaper.') +
          recap(),
      ),
    resume: () =>
      chat(
        run +
          notice('Restored after restart. No email was sent.', 'info') +
          reply(
            'I finished the comparison and saved the draft.',
            actions(
              link('Review saved work', 'recovery', 'list'),
              b('Continue', 'mail-review'),
            ),
          ),
      ),
    group: () =>
      chat(
        said('Maya', p('Can everyone check the delivery date?'), '9:38 am') +
          said('You', p('@anima, can you confirm?'), '9:40 am') +
          said(
            'Anima',
            p('Both quotes include Friday delivery to the studio.') +
              actions(link('View shared files', 'files', 'folder')),
          ),
        { context: 'Studio team on Telegram' },
      ),
    quiet: () =>
      chat(
        user('Save the current quote in Field guide.') +
          reply('Saved.', link('See receipt', 'receipt', 'check')),
        {
          tail: note('Quiet updates · Only decisions and results appear here.'),
        },
      ),
    plain: () =>
      chat(
        user('Which quote is lower?') +
          reply('Lumen Press is RM 120 lower. Both quotes include delivery.'),
      ),
    recent: () =>
      overlay(
        'History',
        stack(
          filter('Search chats'),
          actions(
            link('New chat', 'chat', 'plus'),
            quiet('Projects', 'projects', 'folder'),
          ),
          label('Recent conversations'),
          items(),
          actions(
            quiet('Import conversation', 'import-picker', 'upload'),
            link('Conversation options', 'session-actions', 'more'),
          ),
        ),
        { type: 'left' },
      ),
    search: () =>
      overlay(
        'Search conversations',
        stack(
          filter('Search chats or projects'),
          segments('Search scope', ['All', 'Chats', 'Projects']),
          items(),
        ),
        { type: 'command' },
      ),
    commands: () =>
      overlay(
        'Commands',
        stack(
          filter('Find a command'),
          openTools(),
          note('Use the arrow keys to move and Enter to open.'),
        ),
        { type: 'command' },
      ),
    'add-menu': () =>
      overlay(
        'Add to message',
        list(
          ['attach', 'Upload a file', 'PDF, text or image', '', 'attachments'],
          ['folder', 'Project files', 'Field guide', '', 'source-picker'],
          [
            'plug',
            'Connected sources',
            'Drive and Microsoft files',
            '',
            'connected-source',
          ],
          ['mic', 'Record audio', '', '', 'recording'],
          ['speaker', 'Transcribe audio', '', '', 'transcribe'],
          ['sliders', 'Mode and model', 'Ask · Local model', '', 'mode'],
          ['book', 'Sources for this chat', 'Field guide', '', 'chat-scope'],
        ),
        { type: 'popover' },
      ),
    mode: () =>
      overlay(
        'Mode & model',
        stack(
          segments('Mode', ['Ask', 'Plan', 'Do']),
          select(
            'Model',
            ['Local model', 'Cloud model', 'Choose another…'],
            'chip',
          ),
          select('Thinking', ['Balanced', 'Quick', 'Extended']),
          toggle(
            'Show working steps',
            'Keep the reasoning summary in the thread.',
            true,
          ),
          actions(
            quiet('More models', 'models'),
            primary('Use for this chat', 'chat'),
          ),
        ),
        { type: 'popover' },
      ),
    slash: () =>
      overlay(
        'Slash commands',
        stack(
          filter('Filter commands'),
          list(
            ['chip', '/model', 'Choose a model', '', 'mode'],
            ['list', '/plan', 'Review steps before acting', '', 'plan'],
            [
              'agents',
              '/agent',
              'Switch the responding agent',
              '',
              'agent-menu',
            ],
            ['memory', '/memory', 'Show saved context', '', 'memory'],
          ),
        ),
        { type: 'popover', base: chat(seed, { draft: '/' }) },
      ),
    'agent-menu': () =>
      overlay(
        'Anima',
        stack(
          list(
            ['plus', 'New chat', '', '', 'chat'],
            ['history', 'Earlier chats', '', '', 'recent'],
            ['folder', 'Projects', '', '', 'projects'],
            ['inbox', 'Needs you', '', status('3 waiting', 'warn'), 'inbox'],
            ['settings', 'Settings', '', '', 'profile'],
          ),
          section(
            'Agents',
            list(
              [
                '@presence',
                'Anima',
                'You’re talking to Anima',
                '',
                'conversation',
              ],
              ['@iris', 'Scout', 'Research', '', 'helper-profile'],
              ['@layers', 'Studio', 'Code', '', 'first-helper'],
              ['plus', 'Create agent', '', '', 'create-agent'],
            ),
          ),
        ),
        { type: 'menu' },
      ),
    import: () =>
      overlay(
        'Import conversation',
        stack(
          box(
            row(
              'doc',
              'Studio notes.json',
              '12 messages · 2 files',
              status('Ready', 'good'),
            ),
          ),
          field('Conversation name', 'Studio notes'),
          select('Project', ['Field guide', 'Studio notes', 'No project']),
          check('Include attached files', true),
          actions(
            quiet('Cancel', 'recent'),
            primary('Import copy', 'history', 'upload'),
          ),
        ),
        { back: 'recent' },
      ),
    share: () =>
      overlay(
        'Share conversation',
        stack(
          intro(
            'Compare printer quotes',
            'Give one named viewer read-only access to this chat.',
          ),
          field('Viewer name', 'Maya', 'user'),
          notice(
            'The viewer can read user and assistant text, including future messages, until access ends.',
            'warn',
          ),
          note(
            'Send the link and the viewer details separately. This example does not issue credentials.',
          ),
          actions(
            quiet('Manage viewers', 'viewers', 'agents'),
            primary('Preview access', 'viewer-entry', 'right'),
          ),
          link('Export a copy instead', 'export', 'download'),
        ),
      ),
    shared: () =>
      `<div class="ph-appbar">${brand()}${tag('Read only', 'eye')}<div class="ph-app-actions">${quiet('Sign out', 'viewer-entry')}</div></div><div class="ph-page">${label('Viewing as Maya') + title('Compare printer quotes') + user('Which printer should we use for 200 copies?') + reply('Lumen saves RM 120 including delivery.', quotes) + note('Only user and assistant text is visible here. No private attachments or tool output.') + actions(quiet('Refresh', '!refresh', 'again'), link('View access', 'viewers', 'user'))}</div>`,
    export: () =>
      overlay(
        'Export chat',
        stack(
          radios('Format', [
            ['doc', 'Markdown', 'For reading and editing'],
            ['code', 'JSON', 'For importing into another workspace'],
          ]),
          check('Include tool details'),
          primary('Save sample', '!export-chat', 'download'),
        ),
      ),
    move: () =>
      overlay(
        'Move to project',
        stack(
          p('Move “Compare printer quotes” and use the new project’s context.'),
          radios('Destination', [
            ['@pages', 'Studio notes', '3 reference files'],
            ['@iris', 'Photo archive', '12 images'],
          ]),
          actions(
            quiet('Cancel', 'conversation'),
            primary('Move conversation', 'project', 'folder'),
          ),
        ),
      ),
    inbox: () =>
      page(
        'Needs you',
        'Three decisions are waiting.',
        inboxTabs('inbox') +
          list(
            [
              'mail',
              'Send a reply to Lumen?',
              'Field guide · 9:42 am',
              paused('Review'),
              'mail-review',
            ],
            [
              'image',
              'Which cover should we use?',
              'Studio · 9:20 am',
              paused('Answer'),
              'question',
            ],
            [
              'terminal',
              'Allow a command?',
              'Studio · 9:02 am',
              paused('Review'),
              'coding-ask',
            ],
          ),
      ),
    done: () =>
      page(
        'Needs you',
        'Resolved requests stay linked to their original conversation.',
        inboxTabs('done') +
          list(
            [
              'check',
              'Saved the final comparison',
              '9:40 am',
              status('Done', 'good'),
              'receipt',
            ],
            [
              'check',
              'Approved the cover',
              '8:52 am',
              status('Done', 'good'),
              'outcome',
            ],
          ),
      ),
    plan: () =>
      chat(run + reply('Here’s the plan. I’ll stop at the draft.'), {
        state: 'plan',
        status: paused('Waiting for your OK'),
        ask: asking(
          'Start this plan?',
          '',
          planRows(false),
          primary('Start', 'executing'),
          quiet('Edit plan', 'plan-edit'),
        ),
      }),
    executing: () =>
      chat(
        run +
          reply(
            'Both quotes are ready to compare.',
            box(
              progress('Step 2 of 3', 50) +
                planRows(true) +
                link('View details', 'work-details'),
            ),
          ),
        { state: 'working', status: status('Working', 'accent') },
      ),
    approval: () =>
      chat(
        user('Put the final copy in our print folder.') +
          reply('There’s already a guide.pdf in that folder.'),
        {
          status: paused('Waiting for your OK'),
          ask: asking(
            'Replace guide.pdf?',
            'Field guide / print, 2.4 MB, saved on Friday',
            disclosure(
              'Full request',
              pre('Replace guide.pdf with guide-v3.pdf'),
            ),
            primary('Replace', 'receipt'),
            quiet('Don’t replace', '!decline'),
            quiet('Always allow…', 'access-rule'),
          ),
        },
      ),
    'mail-review': () =>
      chat(
        user('email Lumen and ask for a recycled paper sample too') +
          reply('The email is ready. I found their address in the quote.'),
        {
          status: paused('Waiting for your OK'),
          ask: asking(
            'Send this email?',
            'To quotes@lumen.example',
            lumenLetter(),
            primary('Send email', 'mail-sent'),
            quiet('Don’t send', 'conversation'),
          ),
        },
      ),
    receipt: sent,
    undo: () =>
      toast(
        'Change reversed',
        'The previous comparison is back in the project.',
        link('View files', 'files'),
        chat(
          user('Undo the latest change.') +
            reply('I restored the previous version of the comparison.'),
        ),
      ),
    'work-details': () =>
      overlay(
        'Work details',
        stack(
          status('2 steps complete', 'good'),
          steps([
            ['Read documents', 'Lumen.pdf and Paperfold.pdf', 'done'],
            ['Compare prices', 'RM 120 difference', 'done'],
            ['Draft response', 'Awaiting your review', 'active'],
          ]),
          disclosure('Tool result · 2 sources', quotes, true),
          primary('Review draft', 'mail-review'),
        ),
        { type: 'right', back: 'thinking' },
      ),
    browser: () =>
      chat(
        user('Check the printer’s delivery terms.') +
          reply(
            'Reading the public delivery page.',
            box(
              row(
                'globe',
                'lumen.example / delivery',
                'Read only · No forms submitted',
              ) +
                progress('Reading page', 65) +
                actions(
                  quiet('Site access', 'websites'),
                  b('Stop browsing', 'recovery', 'stop'),
                ),
            ),
          ),
        { state: 'working' },
      ),
    'app-action': () =>
      chat(
        user('Find the most recent PDF in Drive.') +
          reply(
            'I found one matching document.',
            box(
              row('plug', 'Google Drive', 'Studio account · Read only') +
                row(
                  'doc',
                  'guide-v3.pdf',
                  'Updated today · 2.4 MB',
                  '',
                  'pdf',
                ) +
                link('Review account access', 'accounts'),
            ),
          ),
      ),
    'coding-ask': () =>
      chat(
        user('Check the print build.') +
          reply('Studio can check it with one command.'),
        {
          status: paused('Waiting for your OK'),
          ask: asking(
            'Let Studio run this?',
            'In the Field guide folder only. It reads files and writes a report.',
            pre('bun run check'),
            primary('Run it', 'coding-session'),
            quiet('Don’t run', '!decline'),
          ),
        },
      ),
    recovery: () =>
      page(
        'Recover this run',
        'The connection closed while preparing a reply.',
        steps([
          ['Quotes compared', 'Result saved', 'done'],
          ['Draft prepared', 'Recovered from local history', 'done'],
          ['Send reply', 'No sent receipt found', 'failed'],
        ]) +
          disclosure(
            'Review evidence',
            pre('09:42  Draft saved\\n09:43  Connection closed').replace(
              '\\\\n',
              '\\n',
            ),
            true,
          ) +
          actions(
            quiet('Keep paused', 'work'),
            primary('Review draft', 'mail-review'),
          ),
      ),
    outcome: () =>
      page(
        'Check the result',
        'Preparing the field guide for print',
        list(
          [
            'check',
            'Both quotes compared',
            '2 files read',
            status('Verified', 'good'),
            'file-preview',
          ],
          [
            'check',
            'Within RM 1,000',
            'RM 160 remaining',
            status('Verified', 'good'),
            'tracker',
          ],
          [
            'clock',
            'Printer confirmation',
            'Waiting for a reply',
            paused('Pending'),
            'mail-review',
          ],
        ) +
          actions(
            link('Review task', 'learning'),
            primary('Ask for a second opinion', 'opinion'),
          ),
      ),
    opinion: () =>
      chat(
        recap() +
          said(
            'Second opinion',
            box(
              row('chip', 'Review model', 'Independent check') +
                p(
                  'I also favor Lumen. Confirm the paper stock first because the quotes specify different finishes.',
                ) +
                link('See comparison', 'conversation'),
            ),
            '9:44 am',
          ),
      ),
  });
})();
