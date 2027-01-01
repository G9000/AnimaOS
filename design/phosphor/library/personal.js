(() => {
  const {
    add,
    seed,
    art,
    b,
    primary,
    quiet,
    link,
    ib,
    actions,
    stack,
    cols,
    intro,
    p,
    note,
    label,
    section,
    box,
    status,
    notice,
    row,
    list,
    field,
    select,
    textarea,
    toggle,
    radios,
    tabs,
    segments,
    slider,
    filter,
    progress,
    disclosure,
    empty,
    shell,
    user,
    reply,
    chat,
    overlay,
    destinations,
    settings,
    save,
  } = phPatterns;

  const memoryTabs = (id) =>
    tabs(id, [
      ['Saved', 'memory'],
      ['Facts', 'memory-facts'],
      ['People', 'memory-entities'],
      ['Core', 'core-memory'],
    ]);
  const memoryList = () =>
    list(
      [
        'memory',
        'Use Malaysian ringgit for cost comparisons.',
        'Print notes · 15 Dec',
        '',
        'memory-edit',
      ],
      [
        'memory',
        'Keep Friday afternoons free for design work.',
        'Planning · 16 Dec',
        '',
        'memory-edit',
      ],
      [
        'memory',
        'Ask before sending a message.',
        'Mail setup · 12 Dec',
        '',
        'memory-edit',
      ],
    );
  const memoryHeader = () =>
    `<div class="ph-memory-art">${art('memory', 'Saved memory loop')}${actions(link('Add memory', 'memory-save', 'plus'), quiet('Export', 'memory-export', 'download'))}</div>`;
  const withMemory = (id, body) =>
    settings(
      'memory',
      'Memory',
      memoryTabs(id) + body,
      'Review what anima remembers about you.',
    );
  const script = 'Ask Lumen whether they can include a recycled paper sample.';
  const voiceWave = () =>
    `<div class="ph-sound">${art('voice', 'Still voice wave')}<canvas aria-hidden="true" hidden></canvas></div>`;
  // Talking happens in the message box, with the chat still in view.
  const listen = (mode) =>
    chat(seed, {
      state: mode === 'voice' ? 'listening' : 'speaking',
      status: status(
        mode === 'voice' ? 'Listening' : 'Reading aloud',
        'accent',
      ),
      draft:
        mode === 'voice' ? script : 'Lumen saves RM 120 including delivery.',
    });
  const previewVoice = () => b('Preview', '!voice-preview', 'play');
  const installedVoice = (engine, model, voices) =>
    select(engine + ' voice', voices) +
    row('', model, 'Installed · Works offline', previewVoice());
  function playback() {
    const engines = {
      'Ming · Local': installedVoice('Ming', 'Ming 3.0 · 0.5B', [
        'Emma · American English',
        'James · American English',
        'George · British English',
        'Charlotte · British English',
      ]),
      'Kokoro · Local':
        row(
          '',
          'Kokoro-82M',
          'Download four English voices once. Replies stay on your AnimaOS computer.',
          b('Download 95 MB', '!install-voice', 'download'),
        ) +
        `<div class="ph-stack" hidden>${installedVoice('Kokoro', 'Kokoro-82M', [
          'Heart · American English',
          'Michael · American English',
          'Emma · British English',
          'George · British English',
        ])}</div>`,
      Browser: row(
        'speaker',
        'This computer’s own',
        'Some browser voices use an online service',
        previewVoice(),
      ),
    };
    return box(
      `<div data-voice-engine>${select('Read aloud with', Object.keys(engines), 'speaker')}</div>`,
      ...Object.values(engines).map(
        (body, i) =>
          `<div class="ph-stack" data-voice-panel ${i ? 'hidden' : ''}>${body}</div>`,
      ),
      voiceWave(),
      note('Silent preview. No files will be downloaded.'),
      toggle('Read replies aloud', 'Only when you spoke first'),
    );
  }
  const self = (name, role, image = 'presence') =>
    `<div class="ph-identity">${art(image, '', 'emblem')}${intro(name, role)}</div>`;
  const prefs = () =>
    settings(
      'profile',
      'Profile',
      self('anima', 'Main agent · Studio') +
        cols(field('Assistant name', 'anima'), field('Your name', 'Alex')) +
        list(
          ['image', 'Agent image', 'Change or remove the image', '', 'avatar'],
          ['smile', 'Personality', 'Balanced · Everyday tone', '', 'balanced'],
          [
            'book',
            'Workspace instructions',
            '2 active files',
            '',
            'workspace-context',
          ],
          [
            'memory',
            'Shared publications',
            'Review outside sources',
            '',
            'garden',
          ],
        ) +
        save(),
    );
  add({
    'live-call': () =>
      `<div class="ph-voice ph-live">
        <div class="ph-live-head">${phPatterns.brand()} Live <time>00:12</time>${quiet('Show chat', 'conversation', 'chat')}</div>
        ${art('presence', '', 'ph-live-orb')}
        <div class="ph-live-share" hidden>${intro('Friday’s delivery', 'Lumen Press · 500 copies · RM 840')}</div>
        <h3>Listening</h3>
        ${note('Preview only. The microphone, camera and screen capture are off.')}
        ${actions(
          b('Mute', '!live-mic', 'mic'),
          b('Camera', '!live-camera', 'eye'),
          b('Share screen', '!live-screen', 'computer'),
          b('End Talk', 'conversation', 'hang-up', 'danger'),
        )}
      </div>`,
    voice: () => listen('voice'),
    speaking: () => listen('speaking'),
    'voice-approval': () =>
      chat(user(script) + reply('I heard you. Here’s the email.'), {
        status: status('Waiting for your OK', 'warn'),
        ask: phPatterns.asking(
          'Send this email?',
          'To quotes@lumen.example',
          phPatterns.letter(
            'Could you include a recycled paper sample with the field guide order?',
          ),
          primary('Send email', 'mail-sent'),
          quiet('Don’t send', 'conversation'),
        ),
      }),
    'voice-blocked': () =>
      chat(seed, {
        extra: notice(
          'Microphone unavailable. Check access or continue typing.',
          'warn',
          link('Voice settings', 'voice-settings'),
        ),
        draft: 'Please check the paper stock.',
      }),
    'voice-settings': () =>
      settings(
        'profile',
        'Voice',
        playback() +
          select(
            'Microphone',
            ['System default', 'External microphone'],
            'mic',
          ) +
          disclosure(
            'More voice options',
            stack(
              select('Turn speech into text', [
                'Prefer this computer',
                'Only this computer',
                'In the browser',
              ]),
              select('Spoken language', ['Automatic', 'English']),
            ),
          ) +
          link('Local voice sample', 'voice-sample', 'mic'),
        'For all agents',
      ),
    transcript: () =>
      overlay(
        'Transcript notes',
        stack(
          row('mic', 'Studio meeting', '3 minutes · Local transcript'),
          disclosure(
            'Transcript',
            p('Alex · We need 200 copies by Friday.') +
              p('Maya · Please ask for a sample first.'),
            true,
          ),
          textarea(
            'Meeting notes',
            'Request a recycled paper sample. Confirm Friday delivery.',
          ),
          actions(
            quiet('Cancel', 'conversation'),
            primary('Save notes', '!saved'),
          ),
        ),
        { type: 'right' },
      ),
    orb: () =>
      settings(
        'appearance',
        'Presence style',
        art('presence', 'The original pink dithered orb', 'preview-art') +
          segments('Presence size', ['Small', 'Medium', 'Large'], 1) +
          slider('Energy', 32) +
          toggle(
            'Keep the orb still',
            'Use the same still artwork when motion is reduced.',
            true,
          ) +
          note('The framed portrait appears only in onboarding.') +
          save(),
        'Preview the presence indicator outside the conversation.',
      ),
    profile: prefs,
    appearance: () =>
      settings(
        'appearance',
        'Appearance',
        section(
          'Theme',
          row(
            'moon',
            'True black',
            'Canvas · #000000',
            status('Active', 'accent'),
          ) +
            row(
              'palette',
              'Accent',
              'Anima pink',
              `<span class="ph-accent-proof"></span>`,
            ),
        ) +
          section(
            'Reading',
            segments('Reading density', ['Comfortable', 'Compact']) +
              slider('Text size', 50),
          ) +
          section(
            'Rich replies',
            toggle('Render math', 'Display LaTeX as equations.', true),
            toggle('Preview diagrams', 'Draw Mermaid charts locally.', true),
            toggle('Wrap long code lines', 'Fit code to the chat width.'),
            toggle('Show line numbers', 'Keep numbers out of copies.'),
            link('Preview a rich reply', 'rich', 'right'),
          ) +
          list([
            '@presence',
            'Presence style',
            'Still orb · Medium',
            '',
            'orb',
          ]) +
          toggle('Reduce motion', 'Keep previews still until played.', true) +
          toggle(
            'Show work',
            'Show activity summaries during a response.',
            true,
          ) +
          save(),
        'Control how Anima looks on this device.',
      ),
    notifications: () =>
      settings(
        'notifications',
        'Notifications',
        section(
          'Notify me about',
          toggle(
            'Approvals and questions',
            'When work needs an answer.',
            true,
          ) +
            toggle(
              'Finished tasks',
              'When a background task completes.',
              true,
            ) +
            toggle('Weekly reports', 'When a report is ready.'),
        ) +
          section(
            'Quiet hours',
            toggle(
              'Pause other notifications',
              'Allow only time-sensitive requests.',
              true,
            ) +
              cols(
                field('From', '22:00', '', 'time'),
                field('Until', '08:00', '', 'time'),
              ),
          ) +
          actions(
            link('Preview a reminder', 'reminder-toast', 'bell'),
            quiet('Desktop alerts', 'desktop-alerts', 'computer-small'),
            primary('Save', '!saved'),
          ),
        'Choose what appears when you’re away.',
      ),
    memory: () =>
      withMemory(
        'memory',
        memoryHeader() +
          filter('Search saved memories') +
          cols(
            select('Type', [
              'All types',
              'Preference',
              'Project',
              'Instruction',
            ]),
            select('Sort', ['Newest first', 'Oldest first']),
          ) +
          memoryList() +
          actions(
            link('Search options', 'memory-search', 'search'),
            quiet('Search status', 'memory-health', 'pulse'),
          ),
      ),
    'memory-search': () =>
      withMemory(
        'memory',
        filter('Search saved memories', 'train tickets') +
          segments('Memory type', ['All', 'Facts', 'Preferences']) +
          empty(
            'search',
            'No saved matches',
            'Try a shorter phrase or remove the current filters.',
            link('Clear search', 'memory'),
          ),
      ),
    'memory-facts': () =>
      withMemory(
        'memory-facts',
        list(
          [
            'check',
            'Home time zone',
            'Asia/Kuala_Lumpur',
            status('Confirmed', 'good'),
            'memory-edit',
          ],
          [
            'check',
            'Preferred currency',
            'MYR · From print notes',
            status('Confirmed', 'good'),
            'memory-edit',
          ],
          [
            'info',
            'Preferred print finish',
            'Matte · 2 mentions',
            status('Review', 'warn'),
            'memory-edit',
          ],
        ) + link('Add fact', 'memory-save', 'plus'),
      ),
    'memory-entities': () =>
      withMemory(
        'memory-entities',
        filter('Find a person or project') +
          list(
            ['user', 'Maya', 'Studio · Designer', '3 facts', 'memory-edit'],
            ['folder', 'Field guide', 'Project · Print', '7 facts', 'project'],
            [
              'plug',
              'Lumen Press',
              'Vendor · Printing',
              '2 facts',
              'memory-edit',
            ],
          ),
      ),
    'core-memory': () =>
      withMemory(
        'core-memory',
        progress('1,280 of 2,048 tokens', 63) +
          note('Core notes are always available to the assistant.') +
          textarea(
            'Always include',
            'Use MYR for quotes. Confirm a recipient and the finished draft before sending a message.',
            4,
          ) +
          actions(
            link('Workspace context', 'workspace-context'),
            primary('Save core notes', '!saved'),
          ),
      ),
    'memory-edit': () =>
      overlay(
        'Edit memory',
        stack(
          textarea(
            'Remembered text',
            'Use Malaysian ringgit for cost comparisons.',
            3,
          ),
          select('Type', ['Preference', 'Project', 'Instruction']),
          disclosure(
            'Source · Print notes',
            p('Saved on 15 December from the Field guide project.') +
              link('Where this was used', 'memory-links', 'link'),
          ),
          actions(
            b('Forget', '!confirm-forget', 'trash', 'danger'),
            primary('Save changes', '!saved'),
          ),
        ),
        {
          type: 'right',
          base: withMemory('memory', memoryList()),
          back: 'memory',
        },
      ),
    'memory-save': () =>
      overlay(
        'Save to memory',
        stack(
          textarea('Memory', 'Ask before sending a message to a new supplier.'),
          select('Save to', ['Local memory', 'Field guide']),
          toggle(
            'Include in core notes',
            'Use this even in new conversations.',
          ),
          actions(
            quiet('Cancel', 'conversation'),
            primary('Save memory', '!saved', 'memory'),
          ),
        ),
      ),
    'memory-export': () =>
      overlay(
        'Export memories',
        stack(
          radios('Include', [
            ['memory', 'Saved memories', 'Preferences and facts'],
            ['folder', 'Current project', 'Only Field guide sources'],
          ]),
          select('Format', ['JSON', 'Markdown']),
          note('This example uses sample memories only.'),
          primary('Download sample', '!export-memory', 'download'),
        ),
        { base: withMemory('memory', memoryList()), back: 'memory' },
      ),
    'workspace-context': () =>
      settings(
        'profile',
        'Workspace context',
        list(
          [
            'doc',
            'SOUL.md',
            'Style and personality',
            status('Active', 'good'),
            'soul',
          ],
          [
            'doc',
            'AGENTS.md',
            'Workspace instructions',
            status('Active', 'good'),
            'document',
          ],
        ) +
          disclosure(
            'Current instructions',
            p(
              'Review edits before replacing a file. Put exported proofs in the Print folder.',
            ),
            true,
          ) +
          link('Review permissions', 'permissions', 'secure'),
        'Instructions used for conversations in Studio.',
      ),
    garden: () =>
      settings(
        'profile',
        'Shared publications',
        notice('Review approved shared context before using it.') +
          list(
            [
              'memory',
              'Studio print preferences',
              'M.O.T.H.E.R · Yesterday',
              status('Linked', 'good'),
              'memory-edit',
            ],
            [
              'memory',
              'Project glossary',
              'M.O.T.H.E.R · Today',
              status('Review', 'warn'),
              'memory-link',
            ],
          ) +
          link('Choose a memory source', 'memory-link', 'plug'),
        'Shared memory connected to this agent.',
      ),
  });
  const styleOptions = [
    [
      'quiet-mode',
      'Quiet',
      'I’ll save the quote and let you know when it’s ready.',
    ],
    [
      'balanced',
      'Balanced',
      'I’ll compare the final prices, then bring you the draft to review.',
    ],
    [
      'driven',
      'Driven',
      'I’ll check the total, flag missing terms and prepare a reply for review.',
    ],
  ];
  const styleExample = (id) =>
    settings(
      'profile',
      'Working style',
      tabs(
        id,
        styleOptions.map(([key, name]) => [name, key]),
      ) +
        box(
          label('Example reply') +
            p(styleOptions.find(([key]) => key === id)[2]),
        ) +
        note(
          'Style changes how often anima updates you. Permissions stay the same.',
        ) +
        list(
          [
            'sliders',
            'Advanced personality',
            'Tone and initiative',
            '',
            'personality',
          ],
          ['doc', 'Edit SOUL.md', 'Custom instructions', '', 'soul'],
        ) +
        save('Use this style'),
    );
  const access = (name, description, fields) =>
    settings(
      'permissions',
      name,
      box(row('folder', 'D:/Anima/Studio', 'Current workspace')) +
        fields +
        save(),
      description,
    );
  add({
    ...Object.fromEntries(
      styleOptions.map(([key]) => [key, () => styleExample(key)]),
    ),
    personality: () =>
      settings(
        'profile',
        'Advanced personality',
        select('Tone', ['Everyday', 'Direct', 'Formal'], 'smile') +
          slider('Initiative', 52) +
          slider('Response detail', 42) +
          toggle(
            'Explain decisions',
            'Add a short explanation when the plan changes.',
            true,
          ) +
          link('Edit SOUL.md', 'soul', 'pencil') +
          save(),
        'Fine-tune how anima communicates.',
      ),
    soul: () =>
      settings(
        'profile',
        'SOUL.md',
        textarea(
          'Personality instructions',
          'Speak plainly.\n\nAsk one clear question when you need a decision. Keep replies short and include the source for each quote.',
          7,
        ) +
          notice(
            'Saving replaces the current personality instructions.',
            'warn',
          ) +
          actions(
            quiet('Discard', 'profile'),
            primary('Save preview', '!saved', 'check'),
          ),
        'Custom instructions for this agent.',
      ),
    permissions: () =>
      settings(
        'permissions',
        'Permissions',
        section(
          'Workspace access',
          list(
            ['eye', 'Read files', 'Inside Studio', '', 'read-access'],
            [
              'pencil',
              'Edit files',
              'Ask before changing files',
              '',
              'edit-access',
            ],
            [
              'terminal',
              'Run commands',
              'Review each request',
              '',
              'run-access',
            ],
          ),
        ) +
          section(
            'Other access',
            list(
              ['globe', 'Web search', 'Approved sites only', '', 'web-access'],
              [
                'computer',
                'Browser control',
                'Ask before interacting',
                '',
                'browser-access',
              ],
              ['code', 'Coding apps', 'Project only', '', 'coding-access'],
              ['sliders', 'Autonomy', 'Supervised', '', 'autonomy'],
              [
                'list',
                'Saved rules',
                'Review specific permissions',
                '',
                'always-allow',
              ],
            ),
          ),
        'Choose when anima should ask for permission.',
      ),
    'read-access': () =>
      access(
        'Look only',
        'Review files without allowing changes.',
        notice('No edits or commands are allowed in this mode.') +
          toggle(
            'Read project documents',
            'Only within the selected folder.',
            true,
          ) +
          toggle('Include subfolders', 'Keep other folders private.'),
      ),
    'edit-access': () =>
      access(
        'Edit files',
        'Choose when to review a file change.',
        radios('Edits', [
          ['secure', 'Ask before changing', 'Review the proposed change first'],
          ['pencil', 'Allow new files', 'Keep overwrites behind approval'],
          ['eye', 'Read only', 'Prevent all changes'],
        ]),
      ),
    'run-access': () =>
      access(
        'Run commands',
        'Command access is separate from file editing.',
        radios(
          'Commands',
          [
            ['off', 'Disabled', 'No commands in this workspace'],
            [
              'terminal',
              'Ask every time',
              'Show the command and working folder',
            ],
          ],
          1,
        ) + link('Preview approval', 'coding-ask', 'secure'),
      ),
    'browser-access': () =>
      access(
        'Browser control',
        'Sites can be read without allowing submissions.',
        toggle('Read approved pages', 'View page contents.', true) +
          toggle(
            'Allow interaction',
            'Ask before filling forms or submitting.',
          ) +
          link('Review sites', 'web-access', 'globe'),
      ),
    'web-access': () =>
      access(
        'Sites & web search',
        'Define the scope of connected research.',
        toggle('Allow web search', 'Search public sources.', true) +
          field('Allowed site', 'lumen.example', 'globe') +
          toggle(
            'Ask about new sites',
            'Review destinations outside this list.',
            true,
          ),
      ),
    'coding-access': () =>
      access(
        'Coding apps',
        'Authorize a coding helper for a specific project.',
        list(
          [
            'terminal',
            'Local CLI',
            'Studio only',
            status('Connected', 'good'),
            'coder',
          ],
          ['key-small', 'Provider key', 'Sample connection', '', 'model-keys'],
        ) +
          toggle(
            'Review before running commands',
            'Apply even to a connected helper.',
            true,
          ),
      ),
    autonomy: () =>
      settings(
        'permissions',
        'Autonomy',
        radios('Work mode', [
          ['secure', 'Supervised', 'Review actions before changes'],
          ['clock', 'Scheduled', 'Run previously approved routines'],
        ]) +
          section(
            'Always ask',
            toggle('Send messages', 'Review recipients and content.', true) +
              toggle(
                'Replace existing files',
                'Check changes before overwriting.',
                true,
              ),
          ) +
          save(),
        'Set boundaries for unattended work.',
      ),
  });
})();
