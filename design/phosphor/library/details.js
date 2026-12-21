(() => {
  const {
    add,
    b,
    primary,
    quiet,
    link,
    actions,
    title,
    intro,
    p,
    note,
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
    toggle,
    radios,
    filter,
    progress,
    steps,
    table,
    disclosure,
    brand,
    empty,
    shell,
    turn,
    user,
    reply,
    chat,
    overlay,
    destinations,
    settings,
    save,
  } = phPatterns;

  const threadTitle = 'Compare printer quotes';
  const drawer = (name, body, back = 'conversation') =>
    overlay(name, body, { type: 'right', back });
  const popup = (name, body, back = 'conversation') =>
    overlay(name, body, { type: 'popover', back });
  const confirm = (name, body, back = 'conversation') =>
    overlay(name, body, { back });
  const cancel = (back, action, dest, icon = 'check') =>
    actions(quiet('Cancel', back), primary(action, dest, icon));
  const caseFile = () =>
    list(
      ['doc', 'Lumen.pdf', 'Page 2 · Delivery included', '', 'citation'],
      ['doc', 'Paperfold.pdf', 'Page 1 · RM 40 delivery', '', 'pdf'],
    );
  const active = () => status('Working', 'accent');
  const localConnection = () =>
    notice('Illustrative only. This page never connects to an account.');
  const collaborator = () =>
    row('user', 'Maya', 'Read only · Field guide', status('Active', 'good'));
  const inviteInput = (label, value, secret = false) =>
    field(
      label,
      value,
      secret ? 'key-small' : 'user',
      secret ? 'password' : 'text',
    ).replace('<input ', '<input readonly ');
  add({
    'message-actions': () =>
      popup(
        'Message actions',
        list(
          ['memory', 'Save to memory', '', '', 'memory-save'],
          ['speaker', 'Read aloud', '', '', 'speech'],
          ['workflow', 'Branch from this reply', '', '', 'branch'],
          ['share', 'Share conversation', '', '', 'share'],
          ['download', 'Export chat', '', '', 'export'],
          ['more', 'Conversation options', '', '', 'session-actions'],
        ),
      ),
    'side-question': () =>
      chat(
        user('Prepare a draft for Lumen.') +
          reply(
            'I’m checking the delivery terms.',
            progress('Comparing quotes', 65),
          ) +
          box(
            label('Side question') +
              p('Which stock did Maya prefer?') +
              row(
                'chat',
                '120 gsm recycled paper.',
                'From the saved conversation at 9:42 am',
              ) +
              note(
                'The main task is still running. This answer used a copy of the conversation.',
              ) +
              link('Back to the task', 'thinking', 'left'),
          ),
        { status: active(), state: 'working' },
      ),
    context: () =>
      drawer(
        'What anima kept',
        intro('Print comparison', 'From 18 earlier messages · 9:38 am') +
          box(
            p(
              'You chose the rose cover and a budget of RM 1,000. Friday delivery is essential.',
            ),
          ) +
          progress('Estimated context · 4,800 of 8,000 tokens', 60) +
          section('Project sources', caseFile()) +
          actions(
            link('Read original messages', 'history', 'history'),
            quiet('Project context', 'chat-scope'),
          ),
        'compacted',
      ),
    'tool-readiness': () =>
      drawer(
        'Tools for this chat',
        filter('Find a tool or service') +
          list(
            [
              'doc',
              'Read files',
              'Field guide · 2 PDFs',
              status('Ready', 'good'),
            ],
            [
              'mail',
              'Mail',
              'Studio · Ask before sending',
              status('Review', 'warn'),
            ],
            [
              'globe',
              'Browse',
              'Unavailable offline',
              status('Offline', 'bad'),
            ],
          ) +
          actions(
            b('Recheck', '!recheck', 'again'),
            link('Tool settings', 'tools', 'tool'),
          ),
        'mode',
      ),
    'look-change': () =>
      chat(
        user('Make the type a little larger.') +
          reply('I increased the chat text size.') +
          notice(
            'Look changed · Text size 16 → 18 px',
            'info',
            link('Undo', '!undo-look', 'undo'),
          ),
        { tail: link('Appearance', 'appearance', 'palette') },
      ),
    'calendar-action': () =>
      chat(
        user('Add a reminder to review the proofs on Friday.') +
          reply(
            'Here’s the proposed time.',
            box(
              row(
                'calendar',
                'Review the proofs',
                'Friday, 18 December · 3:00–3:30 pm',
              ) +
                row('clock', 'Kuala Lumpur', 'UTC+8 · Studio calendar') +
                actions(
                  quiet('Change time', 'reminder', 'pencil'),
                  primary('Approve event', '!approved', 'check'),
                ),
            ),
          ),
        { status: status('Review', 'warn') },
      ),
    steer: () =>
      chat(
        user('Compare the quotes.') +
          reply('I’ve opened both files.', progress('Reading the terms', 42)) +
          box(
            textarea('Follow-up', 'Check the paper stock too.', 2) +
              note(
                'Steer adds this to the work in progress. Queue waits for the next reply.',
              ) +
              actions(
                b('Queue', 'queued', 'clock'),
                primary('Steer', 'thinking', 'focus'),
              ),
          ),
        { state: 'working', status: active() },
      ),
    nudge: () =>
      chat(
        user('Let’s come back to this later.') +
          turn(
            'anima',
            box(
              label('Later today') +
                p(
                  'Lumen needs the paper choice by 3:00 pm. Would you like to finish the draft?',
                ) +
                actions(
                  quiet('Dismiss', '!dismiss-card'),
                  primary('Review draft', 'mail-review', 'mail'),
                ),
            ),
            '2:30 pm',
          ),
      ),
    'session-actions': () =>
      popup(
        'Conversation options',
        intro(threadTitle, 'Field guide · 4 messages') +
          list(
            ['pencil', 'Rename', '', '', 'rename'],
            ['folder', 'Move to project', '', '', 'move'],
            ['workflow', 'Branch or revise', '', '', 'branch'],
            ['download', 'Export', '', '', 'export'],
            ['share', 'Viewer access', '', '', 'share'],
          ) +
          b('Delete conversation', 'delete-chat', 'trash', 'danger'),
        'recent',
      ),
    rename: () =>
      confirm(
        'Rename conversation',
        field('Conversation title', threadTitle, 'chat') +
          cancel('session-actions', 'Save title', '!saved'),
        'session-actions',
      ),
    'delete-chat': () =>
      confirm(
        'Delete conversation?',
        intro(
          threadTitle,
          'The selected chat and its messages would be removed.',
        ) +
          note('This demonstration changes only the current example.') +
          actions(
            quiet('Keep conversation', 'session-actions'),
            b('Delete sample', 'deleted', 'trash', 'danger'),
          ),
        'session-actions',
      ),
    deleted: () =>
      shell(
        empty(
          'trash',
          'This conversation was deleted',
          'Your other conversations are still available.',
          actions(
            primary('Return to main chat', 'chat', 'left'),
            quiet('History', 'recent', 'history'),
          ),
        ),
      ),
    branch: () =>
      drawer(
        'Branch or revise',
        intro(threadTitle, 'Keep the original conversation available.') +
          select(
            'Branch through',
            [
              'Latest reply · All messages',
              'Your message · 9:41 am',
              'Earlier reply · 9:40 am',
            ],
            'history',
          ) +
          field('New chat title', 'Compare printer quotes · Alternative') +
          actions(primary('Branch chat', 'history', 'workflow')) +
          rule() +
          intro(
            'Revise the latest exchange',
            'Retry restores the previous draft for review. Actions already taken are unaffected.',
          ) +
          actions(
            quiet('Undo exchange', '!preview-undo', 'undo'),
            b('Restore draft', 'attachments', 'again'),
          ),
        'session-actions',
      ),
    'import-picker': () =>
      drawer(
        'Import a conversation',
        select('Source', ['Codex', 'Claude Code'], 'terminal') +
          filter('Find a local conversation') +
          list(
            ['chat', 'Studio notes', '12 messages · Today', '', 'import'],
            ['chat', 'Type and cover', '8 messages · Yesterday', '', 'import'],
            ['chat', 'Printer comparison', '4 messages · 15 Dec', '', 'import'],
          ) +
          note('Only sample conversations appear in this guide.'),
        'recent',
      ),
    viewers: () =>
      drawer(
        'Conversation viewers',
        intro(
          threadTitle,
          'Viewer access applies to current and future text.',
        ) +
          box(
            collaborator() +
              actions(
                quiet('Preview transcript', 'shared', 'eye'),
                b('Revoke', '!revoke', 'off', 'danger'),
              ),
          ) +
          row('user', 'Alex', 'Previous viewer', status('Access ended')) +
          link('Add a viewer', 'share', 'plus'),
        'share',
      ),
    'viewer-entry': () =>
      `<div class="ph-appbar">${brand()}${tag('Viewer access', 'eye')}</div><div class="ph-page">${title('Open conversation', 'Use the viewer details that were shared separately from the link.') + inviteInput('Sample viewer ID', 'Maya') + inviteInput('Sample viewer secret', 'preview-only', true) + localConnection() + actions(quiet('Back', 'share', 'left'), primary('Preview transcript', 'shared', 'right'))}</div>`,
    'plan-edit': () =>
      chat(
        user('Compare both quotes.') +
          reply(
            'Here’s the revised plan.',
            box(
              steps([
                ['Compare the price for 200 copies', 'Include delivery.'],
                ['Prepare the reply', 'Ask for the paper sample.'],
              ]) +
                textarea(
                  'What should change?',
                  'Add a separate line for delivery fees.',
                  2,
                ) +
                actions(
                  quiet('Back', 'plan', 'left'),
                  primary('Send changes', '!plan-update', 'check'),
                ),
            ),
          ),
        { state: 'plan' },
      ),
    'access-rule': () =>
      drawer(
        'Longer access',
        intro(
          'Write one file',
          'An approval can apply once or to a specific matching request.',
        ) +
          select('Tool', ['Write file', 'Read file'], 'tool') +
          select('Match by', ['Exact path', 'Folder']) +
          field('Match value', 'Field guide/print/guide.pdf', 'doc') +
          select('Duration', [
            'This request only',
            'Until the end of this chat',
          ]) +
          textarea('Note (optional)', 'Only for the final proof.', 2) +
          cancel('approval', 'Review rule', 'always-allow', 'right'),
        'approval',
      ),
    'coding-session': () =>
      chat(
        user('Prepare the print page.') +
          reply(
            'Builder is checking the website.',
            box(
              row(
                'terminal',
                'Builder · Field guide / Site',
                'Coding session · Local project',
                status('Waiting', 'warn'),
              ) +
                steps([
                  ['Read the project rules', 'AGENTS.md', 'done'],
                  ['Check the proposed change', 'Approval required', 'active'],
                  ['Return the patch', ''],
                ]) +
                pre('bun run check') +
                actions(
                  quiet('Review files', 'helper-files'),
                  primary('Review command', 'coding-ask', 'right'),
                ),
            ),
          ),
      ),
    websites: () =>
      settings(
        'permissions',
        'Websites & sign-in',
        section(
          'Allowed for this agent',
          list(
            ['globe', 'lumen.example', 'Public pages · Read only'],
            ['user', 'accounts.example.com', 'Studio · Sign-in required'],
          ),
        ) +
          field('Website to add', 'https://print.example.com', 'globe', 'url') +
          toggle(
            'Require approval before sign-in',
            'Review the selected website and account.',
            true,
          ) +
          save('Save websites'),
        'Manage which destinations the browser can open.',
      ),
    'browser-policy': () =>
      drawer(
        'Browser task',
        box(
          row('globe', 'lumen.example', 'Checking delivery terms', active()),
        ) +
          radios(
            'Policy for the next message',
            [
              ['off', 'Do not browse', 'Use saved sources only.'],
              ['eye', 'Read allowed sites', 'Review before submitting a form.'],
              ['secure', 'Ask every time', 'Approve each visit.'],
            ],
            1,
          ) +
          link('Websites & sign-in', 'websites', 'globe') +
          cancel('browser', 'Use policy', '!saved'),
        'browser',
      ),
    'quote-changed': () =>
      chat(
        user('Can you send the quote email?') +
          reply(
            'The attached quote changed after review. I withdrew the draft.',
            notice(
              'Nothing was sent. Review the updated source first.',
              'warn',
            ) +
              section(
                'Source versions',
                table(
                  ['Source', 'Reviewed', 'Current'],
                  [
                    ['Lumen.pdf', 'v2', 'v3'],
                    ['Paperfold.pdf', 'v1', 'v1'],
                  ],
                ),
              ) +
              actions(
                quiet('View source', 'citation'),
                primary('Prepare new review', 'mail-review', 'again'),
              ),
          ),
      ),
    'result-evidence': () =>
      drawer(
        'Evidence review',
        intro(
          'Print order · Revision 3',
          'Source versions and checks for this run.',
        ) +
          list(
            [
              'check',
              'Price within budget',
              'RM 840 of RM 1,000',
              status('Verified', 'good'),
            ],
            [
              'alert',
              'Paper sample included',
              'Terms still need confirmation.',
              status('Open', 'warn'),
            ],
          ) +
          disclosure('Source documents', caseFile(), true) +
          toggle(
            'Require my acceptance',
            'Keep this result pending until I review it.',
            true,
          ) +
          actions(
            b('Request another check', 'opinion', 'again'),
            quiet('Back', 'outcome', 'left'),
          ),
        'outcome',
      ),
  });
})();
