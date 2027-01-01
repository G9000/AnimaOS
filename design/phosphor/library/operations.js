(() => {
  const {
    bars,
    add,
    art,
    b,
    primary,
    quiet,
    link,
    actions,
    cols,
    intro,
    p,
    note,
    label,
    section,
    box,
    rule,
    status,
    notice,
    row,
    list,
    field,
    select,
    textarea,
    toggle,
    tabs,
    segments,
    filter,
    metric,
    progress,
    steps,
    table,
    disclosure,
    brand,
    empty,
    loader,
    shell,
    page,
    chips,
    user,
    reply,
    chat,
    overlay,
    toast,
    settings,
  } = phPatterns;

  const workTabs = (id) =>
    tabs(id, [
      ['Overview', 'work'],
      ['Goals', 'goals'],
      ['Workflows', 'workflows'],
    ]);
  const jobs = (id, name, body, sub = '') =>
    settings('work', name, workTabs(id) + body, sub);
  const schedule = (name, body, sub = '') =>
    settings('automations', name, body, sub);
  const taskRow = () =>
    row(
      'calendar',
      'Friday print report',
      'Fridays at 4:00 pm · Kuala Lumpur',
      status('On', 'good'),
      'automation-edit',
    );
  const reminderCard = () =>
    box(
      row('bell', 'Confirm the paper stock', 'Today · 3:00 pm') +
        actions(
          primary('Mark done', '!done', 'check'),
          b('Snooze 10 min', '!snooze', 'snooze'),
          quiet('History', 'reminder-history'),
        ),
    );
  const updates = () =>
    list(
      ['check', 'Quote comparison', '2 printers · 200 copies', '', 'results'],
      ['check', 'Print brief', 'Draft text ready', '', 'document'],
      ['alert', 'Confirm paper stock', 'Review by 3:00 pm', '', 'due'],
    );
  const jobSteps = () =>
    steps([
      ['Collect project activity', 'Field guide · 5 days', 'done'],
      ['Summarize changes', '2 completed tasks', 'done'],
      ['Post to Studio', 'Account access expired', 'failed'],
    ]);

  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const volumes = [21, 36, 29, 48, 37, 12, 17];
  const eventRows = [
    ['09:42:18', 'Mail', status('Sign-in expired', 'bad')],
    ['09:42:16', 'Tools', status('Retry scheduled', 'warn')],
    ['09:41:03', 'Model', status('Run complete', 'good')],
    ['09:40:54', 'Workspace', status('Opened', 'good')],
  ];
  add({
    work: () =>
      jobs(
        'work',
        'Work',
        section(
          'In progress',
          list(
            [
              'agents',
              'Print estimate',
              'Scout and Builder',
              status('Running', 'accent'),
              'helpers',
            ],
            [
              'focus',
              'Publish the Field guide',
              '2 of 4 milestones complete',
              '',
              'goals',
            ],
          ),
        ) +
          section(
            'Needs attention',
            list([
              'alert',
              'Post Friday report',
              'Reconnect the Studio account.',
              '',
              'attempt',
            ]),
          ) +
          section('Recent results', updates()) +
          link('Operations queue', 'queue', 'list'),
        'Activity across Studio.',
      ),
    goals: () =>
      jobs(
        'goals',
        'Goals',
        intro('Publish the Field guide', 'Target · Friday, 18 December') +
          progress('2 of 4 milestones', 50) +
          steps([
            ['Collect quotes', 'Lumen and Paperfold', 'done'],
            ['Choose a printer', 'Lumen Press · RM 840', 'done'],
            ['Confirm stock', 'Waiting for review', 'active'],
            ['Send to print', 'After approval', ''],
          ]) +
          actions(
            b('Review draft', 'mail-review', 'mail'),
            quiet('Open project', 'project', 'folder'),
            link('Create goal', 'new-goal', 'plus'),
          ),
      ),
    workflows: () =>
      jobs(
        'workflows',
        'Workflows',
        section(
          'Studio',
          list(
            [
              'workflow',
              'Friday print report',
              'Latest attempt · 4:00 pm',
              status('Failed', 'bad'),
              'attempt',
            ],
            [
              'workflow',
              'Prepare the print brief',
              'Yesterday · 3 tasks',
              status('Complete', 'good'),
              'project-report',
            ],
          ),
        ) +
          section(
            'Start another',
            actions(
              primary('Browse templates', 'templates', 'plus'),
              quiet('See schedules', 'automations', 'calendar'),
            ),
          ),
      ),
    templates: () =>
      overlay(
        'Workflow templates',
        list(
          [
            'workflow',
            'Weekly project report',
            'Collect activity and summarize decisions.',
            status('Selected', 'accent'),
          ],
          [
            'book',
            'Compare print quotes',
            'Review costs and delivery terms.',
            '',
            'skill-draft',
          ],
        ) +
          section(
            'Report steps',
            steps([
              ['Collect project activity', 'Read the last 7 days.'],
              ['Prepare a summary', 'Include changes and decisions.'],
              ['Share the report', 'Choose where it goes.'],
            ]),
          ) +
          actions(
            quiet('Back', 'workflows', 'left'),
            primary('Use template', 'automation-edit', 'right'),
          ),
        { type: 'right', back: 'workflows' },
      ),
    attempt: () =>
      settings(
        'work',
        'Attempt details',
        row(
          'workflow',
          'Friday print report',
          '18 Dec · 4:00 pm',
          status('Failed', 'bad'),
        ) +
          disclosure(
            'Inputs',
            p('Project · Field guide. Destination · Studio channel.'),
            true,
          ) +
          jobSteps() +
          notice(
            'Your summary is saved. Reconnect the account before trying delivery again.',
            'warn',
          ) +
          actions(
            quiet('Read summary', 'weekly'),
            primary('Reconnect', 'accounts', 'again'),
          ),
      ),
    automations: () =>
      schedule(
        'Automations',
        section(
          'Scheduled',
          list(taskRow(), [
            'bell',
            'Confirm paper stock',
            'Today · 3:00 pm',
            '',
            'reminder',
          ]),
        ) +
          section(
            'Paused',
            list([
              'pause',
              'Daily proof check',
              'Weekdays · 9:00 am',
              '',
              'automation-edit',
            ]),
          ) +
          section(
            'Needs attention',
            list([
              'alert',
              'Post to Studio',
              'One failed delivery',
              '',
              'attempt',
            ]),
          ) +
          actions(
            primary('New automation', 'automation-edit', 'plus'),
            quiet('Run history', 'automation-history', 'history'),
            link('Manage', 'automation-actions', 'sliders'),
          ),
        'Review recurring work and one-time reminders.',
      ),
    'automation-edit': () =>
      schedule(
        'Edit automation',
        field('Name', 'Friday print report') +
          textarea(
            'Task',
            'Summarize project activity, decisions and next steps.',
            2,
          ) +
          cols(
            select('Repeat', ['Every Friday', 'Weekdays', 'Once'], 'calendar'),
            field('Time', '16:00', 'clock', 'time'),
          ) +
          select('Time zone', ['Asia/Kuala_Lumpur', 'UTC']) +
          select(
            'Deliver to',
            ['Field guide chat', 'Studio channel', 'Review inbox'],
            'chat',
          ) +
          toggle('Active', 'Next run · Friday at 4:00 pm', true) +
          actions(
            quiet('Cancel', 'automations'),
            quiet('Event trigger', 'event-trigger', 'bolt'),
            primary('Preview schedule', 'schedule-review', 'right'),
          ),
      ),
    'automation-history': () =>
      schedule(
        'Run history',
        row('calendar', 'Friday print report', 'Asia/Kuala_Lumpur') +
          table(
            ['Run', 'Summary', 'Delivery'],
            [
              ['18 Dec · 16:00', 'Ready', status('Failed', 'bad')],
              ['11 Dec · 16:00', 'Ready', status('Posted', 'good')],
              ['4 Dec · 16:00', 'Ready', status('Posted', 'good')],
            ],
            'Recent delivery history',
          ) +
          actions(
            link('Inspect failed delivery', 'attempt', 'alert'),
            quiet('Edit schedule', 'automation-edit', 'pencil'),
          ),
      ),
    'automation-chat': () =>
      chat(
        user('Every Friday, send me a wrap-up of the print project.') +
          reply(
            'I’ll post the report here on Fridays at 4:00 pm, Kuala Lumpur time.',
            box(
              taskRow() +
                actions(
                  link('Edit schedule', 'automation-edit', 'pencil'),
                  quiet('See all', 'automations'),
                ),
            ),
          ),
      ),
    reminder: () =>
      chat(
        user('Remind me to confirm the paper stock at three.') +
          reply(
            'Today at 3:00 pm, Kuala Lumpur time.',
            box(
              field('Reminder', 'Confirm the paper stock') +
                cols(
                  field('Date', '2026-12-18', 'calendar', 'date'),
                  field('Time', '15:00', 'clock', 'time'),
                ) +
                actions(
                  quiet('Cancel', 'conversation'),
                  primary('Set reminder', '!remind', 'bell'),
                ),
            ),
          ),
      ),
    due: () =>
      chat(
        phPatterns.away(reminderCard(), '3:00 pm', 'Reminder') +
          reply(
            'Lumen offered 120 gsm uncoated paper. Would you like to review the reply?',
            actions(link('Review draft', 'mail-review', 'mail')),
          ),
      ),
    'reminder-toast': () =>
      toast(
        'Confirm the paper stock',
        'Field guide · Due now',
        actions(link('Open reminder', 'due'), quiet('Snooze', '!snooze')),
      ),
    'reminder-history': () =>
      overlay(
        'Reminder history',
        intro('Confirm the paper stock', 'Field guide · 18 Dec') +
          steps([
            ['Created at 9:45 am', 'From a chat with anima', 'done'],
            ['Delivered at 3:00 pm', 'Chat and notification', 'done'],
            ['Snoozed for 10 minutes', '3:01 pm', 'done'],
            ['Completed at 3:11 pm', 'Marked done in chat', 'done'],
          ]) +
          actions(link('View original reminder', 'reminder', 'history')),
        { type: 'right', back: 'automations' },
      ),
    weekly: () =>
      chat(
        phPatterns.away(
          intro(
            'Field guide · Weekly report',
            '14–18 December · Friday, 4:00 pm',
          ) +
            cols(
              metric('Completed', '2 tasks'),
              metric('Awaiting review', '1 decision'),
            ) +
            updates() +
            p(
              'Next week, send the final files after the paper stock is confirmed.',
            ) +
            actions(
              link('Open project', 'project', 'folder'),
              quiet('Weekly activity', 'weekly-detail', 'chart'),
              quiet('Edit schedule', 'automation-edit', 'calendar'),
            ),
          '4:00 pm',
          'Every Friday',
        ),
      ),
    'report-toast': () =>
      toast(
        'Your weekly report is ready',
        'Field guide · 2 tasks done, 1 decision open',
        actions(link('Read report', 'weekly', 'right')),
        page(
          'Projects',
          'Studio',
          list(['folder', 'Field guide', '4 project files', '', 'project']),
        ),
      ),
    runtime: () =>
      settings(
        'runtime',
        'Runtime',
        section(
          'Local services',
          list(
            [
              'computer-small',
              'Rust daemon',
              'Owns the Studio workspace',
              status('Running', 'good'),
            ],
            [
              'chip',
              'Local model',
              'Everyday · Ready for requests',
              status('Ready', 'good'),
            ],
            [
              'clock',
              'Scheduler',
              '1 active schedule',
              status('Running', 'good'),
            ],
          ),
        ) +
          section(
            'Workspace',
            row('folder', 'Studio', 'D:/Anima/Studio'),
            list([
              'computer-small',
              'Desktop app',
              'Version, updates and restart',
              '',
              'desktop',
            ]),
            actions(
              quiet('Switch workspace', 'workspace-switch', 'again'),
              link('Check services', 'diagnostics', 'pulse'),
            ),
          ),
        'Local process and service status.',
      ),
    usage: () =>
      settings(
        'usage',
        'Usage',
        intro('200 requests', '14–20 Dec · All agents') +
          bars(days, volumes, 'Requests by day, 14–20 December') +
          note('Peak activity · Thursday, 48 requests') +
          disclosure(
            'Daily usage table',
            table(
              ['Day', 'Requests'],
              days.map((d, i) => [d, volumes[i]]),
              'Daily requests',
            ),
          ) +
          section(
            'By agent',
            progress('anima · 146', 73),
            progress('Scout · 54', 27),
          ) +
          link('Spend and monthly limit', 'budget', 'chart'),
        'Sample totals for the last seven days.',
      ),
    diagnostics: () =>
      settings(
        'diagnostics',
        'Diagnostics',
        notice('One service needs attention.', 'warn') +
          list(
            [
              'computer-small',
              'Local runtime',
              'Responding',
              status('Passed', 'good'),
            ],
            [
              'drive',
              'Workspace',
              'Read and write available',
              status('Passed', 'good'),
            ],
            ['mail', 'Email', 'Sign-in expired', status('Failed', 'bad')],
          ) +
          section(
            'Restore email',
            p('Sign in to the Studio account and run the check again.'),
            actions(
              primary('Review account', 'accounts', 'user'),
              quiet('Run again', '!recheck', 'again'),
            ),
          ) +
          link('View logs', 'logs', 'logs'),
        'Review the latest device and account checks.',
      ),
    logs: () =>
      settings(
        'logs',
        'Logs',
        segments('Severity', ['All', 'Warnings', 'Errors']) +
          filter('Filter local events') +
          table(['Time', 'Source', 'Event'], eventRows, 'Runtime events') +
          actions(
            b('Copy visible events', '!copy-table', 'copy'),
            quiet('Diagnostics', 'diagnostics', 'pulse'),
          ),
        'Recent workspace events in local time.',
      ),
    boot: () =>
      shell(
        `<div class="ph-page">${status('Opening Studio…', 'accent')}${loader(3)}${rule()}${loader(4)}${actions(link('Preview loaded chat', 'conversation', 'right'))}</div>`,
      ),
    unavailable: () =>
      shell(
        empty(
          'off',
          'Connection lost',
          'Studio is still selected. Your draft will be here when the workspace reconnects.',
          actions(
            primary('Retry', 'resume', 'again'),
            quiet('View details', 'diagnostics', 'pulse'),
          ),
        ),
      ),
    empty: () =>
      page(
        'Search results',
        'Field guide',
        filter('Find a message', 'archival invoice') +
          empty(
            'search',
            'No matching messages',
            'Try a different word or clear the search.',
            b('Clear search', 'search', 'again'),
          ),
      ),
    landing: () =>
      `<div class="ph-brand-header">${brand()}${quiet('View a demo', 'demo', 'play')}</div><div class="ph-landing"><div>${label('AnimaOS')}<h2>Meet your local assistant.</h2>${p('Bring your files, conversations and ongoing projects together in one workspace.')}${actions(primary('Get started', 'welcome', 'right'))}</div>${art('hello', 'Original framed onboarding detail', 'ph-poster')}</div>`,
    demo: () =>
      `<div class="ph-brand-header">${brand()}${quiet('Get started', 'welcome', 'right')}</div><div class="ph-demo">${intro('Two quotes. One clear choice.')}${user('Which printer can deliver 200 copies by Friday?', chips(['Lumen.pdf', 'Paperfold.pdf']))}${reply('Both can deliver by Friday. Lumen Press is RM 840 including delivery. That saves RM 120.', actions(link('Compare the quotes', 'results', 'chart')))}</div>`,
    banner: () =>
      `<div class="ph-banner"><div>${brand()}${p('A local assistant for your workspace.')}</div>${art('voice', 'Pixel voice waveform')}</div>`,
  });
})();
