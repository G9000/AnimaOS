(() => {
  const {
    add,
    b,
    primary,
    quiet,
    link,
    actions,
    cols,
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
    filter,
    metric,
    progress,
    steps,
    bars,
    table,
    disclosure,
    page,
    chat,
    seed,
    settings,
    save,
  } = phPatterns;

  const services = (name, body, sub = '') =>
    settings('connections', name, body, sub);
  const manage = (name, body) =>
    settings('work', name, body, 'Studio · All agents');
  const automate = (name, body) =>
    settings('automations', name, body, 'Friday print report · Field guide');
  const device = (name, body) =>
    settings('runtime', name, body, 'Local desktop · Sample device');
  const updateVersion = 'v0.4.0-preview.12';
  const updateNotice = (summary, controls, hidden = false) =>
    `<div class="ph-update" ${hidden ? 'hidden' : ''}>${summary}${controls}</div>`;
  const sampleActions = (back, action, dest) =>
    actions(quiet('Cancel', back), primary(action, dest, 'check'));
  const studio = () =>
    row('user', 'Studio', 'alex@example.com', status('Connected', 'good'));
  const costs = () =>
    table(
      ['Agent', 'Calls', 'Tokens', 'USD'],
      [
        ['anima', '146', '88,200', '2.24'],
        ['Scout', '54', '29,800', '0.86'],
      ],
      'Sample spend by agent',
    );
  const week = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    cents = [35, 70, 40, 95, 50, 15, 5];
  const accountRuleFields = () =>
    select('Account', ['Studio · Email', 'Studio · Drive'], 'user') +
    select(
      'Workflow',
      ['Friday print report', 'Summarize incoming quotes'],
      'workflow',
    ) +
    field('Subject contains', 'Field guide') +
    field('Collection', 'Studio / Quotes', 'folder');
  add({
    'helper-routes': () =>
      settings(
        'models',
        'Helper routes',
        cols(
          field('Max helpers', '2', 'agents', 'number'),
          field('Concurrent tasks', '1', 'list', 'number'),
        ) +
          section(
            'Research route',
            field('Role', 'research'),
            select('Model', ['Local · Everyday', 'Same as main agent']),
            select('Fallback', ['Local · Fast', 'None']),
          ) +
          list([
            'code',
            'Coding route',
            'Local code model · Ask before using a connected model.',
            '',
            'coder',
          ]) +
          save('Save routes'),
        'Limit how helpers share the available models.',
      ),
    'service-inbox': () =>
      services(
        'Recent inbox',
        studio() +
          section(
            'Messages',
            list(
              [
                'mail',
                'Revised print quote',
                'Lumen · Today, 9:40 am',
                '',
                'mail-review',
              ],
              [
                'mail',
                'Delivery window',
                'Paperfold · Yesterday',
                '',
                'quote-changed',
              ],
            ),
          ) +
          section(
            'New local draft',
            field('To', 'quotes@lumen.example', 'user', 'email'),
            textarea(
              'Message',
              'Thank you for confirming the quote. Please include a sample.',
              2,
            ),
          ) +
          note('This draft stays local until reviewed.') +
          actions(
            quiet('Reply rules', 'mail-replies', 'sliders'),
            primary('Save local draft', '!saved', 'check'),
          ),
      ),
    'mail-replies': () =>
      services(
        'Reply rules',
        studio() +
          toggle('Reply automatically', 'Only for the selected senders.') +
          section(
            'Allowed senders',
            check('quotes@lumen.example'),
            check('press@paperfold.example'),
          ) +
          textarea(
            'Draft guidance',
            'Confirm that the quote arrived. Ask before accepting a price.',
            3,
          ) +
          notice('Automatic replies are off in this example.', 'info') +
          save('Save rules'),
      ),
    'delivery-review': () =>
      services(
        'Uncertain delivery',
        notice('The channel closed before confirming delivery.', 'warn') +
          box(
            row('channel', 'Studio · #print-room', 'Queued today at 9:45 am') +
              p('Please check the revised cover proof.'),
          ) +
          section(
            'Before trying again',
            p(
              'Check whether the message is already visible. Sending it again could create a duplicate.',
            ),
          ) +
          actions(
            quiet('Review channel', 'discord', 'channel'),
            primary('Resolve in preview', '!resolved', 'check'),
          ),
      ),
    'service-setup': () =>
      services(
        'Provider configuration',
        select('Service', ['Google Drive', 'Microsoft files'], 'plug') +
          steps([
            ['Choose the provider account', 'Studio', 'done'],
            [
              'Check the consent settings',
              'Authorize only the requested files.',
              'active',
            ],
            ['Connect the account', 'Review the requested access.'],
          ]) +
          disclosure(
            'Connection details',
            p(
              'Use the provider configuration for the selected account. This example keeps all provider information local.',
            ),
          ) +
          actions(
            quiet('Back', 'connections', 'left'),
            primary('Review access', 'oauth', 'right'),
          ),
      ),
    'mcp-local': () =>
      settings(
        'tools',
        'Local tool server',
        field('Name', 'Studio archive', 'plug') +
          select('Transport', ['Local process', 'Streamable HTTP']) +
          field('Program', 'studio-archive', 'terminal') +
          textarea('Arguments · One per line', '--workspace\nStudio', 2) +
          check('Pass one empty argument') +
          notice('This guide never starts a local process.') +
          actions(
            quiet('Network server', 'mcp', 'globe'),
            primary('Check settings', '!check-service', 'pulse'),
          ),
      ),
    'account-workflow': () =>
      services(
        'Account workflow',
        accountRuleFields() +
          toggle('Enabled', 'Match incoming items against this rule.') +
          disclosure(
            'Example match',
            p(
              'Revised quote · Field guide. Anima would add the matching item to the selected report.',
            ),
          ) +
          save('Save rule'),
        'Choose a workflow and filter which account items can trigger it.',
      ),
    assignment: () =>
      manage(
        'New assignment',
        select('Assign to', ['Scout', 'Builder', 'anima'], 'agents') +
          select('Goal', ['Publish the Field guide', 'No goal'], 'focus') +
          field('Task', 'Check the printer quotes') +
          textarea(
            'Expected result',
            'Compare delivery charges and mark any missing fees.',
            3,
          ) +
          check('Review the result before applying changes', true) +
          sampleActions('queue', 'Queue assignment', 'queue'),
      ),
    queue: () =>
      manage(
        'Operations queue',
        cols(
          select('Agent', ['All agents', 'Scout', 'Builder']),
          select('Status', ['All work', 'Pending', 'Running', 'Finished']),
        ) +
          filter('Search assignments') +
          list(
            [
              'clock',
              'Check the printer quotes',
              'Scout · Field guide',
              status('Pending', 'warn'),
              'agent-tasks',
            ],
            [
              'terminal',
              'Update the print page',
              'Builder · Website',
              status('Running', 'accent'),
              'coding-session',
            ],
            [
              'check',
              'Prepare the print brief',
              'Scout · Field guide',
              status('Finished', 'good'),
              'helpers-done',
            ],
          ) +
          actions(
            primary('New assignment', 'assignment', 'plus'),
            quiet('See goals', 'goals', 'focus'),
          ),
      ),
    'new-goal': () =>
      manage(
        'Create goal',
        field('Goal', 'Publish the Field guide', 'focus') +
          textarea(
            'What counts as done?',
            'The studio receives 200 approved copies and the final print brief.',
            3,
          ) +
          select('Link existing work', [
            'Friday print report',
            'Quote comparison',
            'No existing work',
          ]) +
          field('Target date', '2026-12-18', 'calendar', 'date') +
          sampleActions('goals', 'Review goal', 'goals'),
      ),
    'event-trigger': () =>
      automate(
        'Event trigger',
        select('Run when', ['An event arrives', 'On a schedule'], 'bolt') +
          field('Event name', 'files.changed') +
          field('Folder', 'Field guide / Print', 'folder') +
          section(
            'Active hours',
            cols(
              field('From', '09:00', 'clock', 'time'),
              field('Until', '18:00', 'clock', 'time'),
            ),
            note('Monday to Friday · Asia/Kuala_Lumpur'),
          ) +
          disclosure(
            'Advanced schedule',
            field('Cron expression', '0 9 * * 1-5') +
              note('Illustrative weekday schedule for a recurring trigger.'),
          ) +
          sampleActions('automation-edit', 'Save trigger', '!saved'),
      ),
    'schedule-review': () =>
      automate(
        'Schedule preview',
        box(
          row('calendar', 'Every Friday at 4:00 pm', 'Kuala Lumpur · UTC+8') +
            row('chat', 'Post to Field guide', 'Summary and open decisions'),
        ) +
          section(
            'Next runs',
            table(
              ['Date', 'Local time'],
              [
                ['25 Dec 2026', '4:00 pm'],
                ['1 Jan 2027', '4:00 pm'],
                ['8 Jan 2027', '4:00 pm'],
              ],
              'Next three scheduled runs',
            ),
          ) +
          actions(
            quiet('Edit schedule', 'automation-edit', 'pencil'),
            primary('Preview confirmation', 'automation-chat', 'right'),
          ),
      ),
    'automation-actions': () =>
      automate(
        'Manage automation',
        row(
          'calendar',
          'Every Friday',
          '4:00 pm · Kuala Lumpur',
          status('Active', 'good'),
        ) +
          actions(
            b('Pause', '!pause-job', 'pause'),
            quiet('Run now', '!trial-run', 'play'),
          ) +
          list(
            [
              'pencil',
              'Edit automation',
              'Schedule, task and destination',
              '',
              'automation-edit',
            ],
            [
              'history',
              'Run history',
              'Delivery and failures',
              '',
              'automation-history',
            ],
            ['alert', 'Review delivery', '1 interrupted run', '', 'attempt'],
          ) +
          disclosure(
            'Delete automation',
            p(
              'Removing the schedule stops future runs. Previous reports stay in the chat.',
            ) +
              actions(
                quiet('Keep', 'automations'),
                b('Confirm deletion', '!remove-job', 'trash', 'danger'),
              ),
          ),
      ),
    'weekly-detail': () =>
      page(
        'Weekly activity',
        '14–20 Dec · Field guide',
        cols(
          metric('Tasks finished', '12'),
          metric('Model spend', 'USD 3.10'),
        ) +
          section(
            'Spending by day · US cents',
            bars(week, cents, 'Sample daily costs in US cents'),
            disclosure(
              'Daily values',
              table(
                ['Day', 'US cents'],
                week.map((d, i) => [d, cents[i]]),
                'Sample weekly costs',
              ),
            ),
          ) +
          section(
            'What changed',
            list(
              [
                'check',
                'Compared two printers',
                'RM 120 difference',
                '',
                'results',
              ],
              [
                'alert',
                'Delivery to Studio failed',
                'Account sign-in expired.',
                '',
                'attempt',
              ],
            ),
          ) +
          section(
            'What anima kept',
            p('Use Malaysian ringgit when comparing quotes.'),
            link('Review memory', 'memory-edit', 'memory'),
          ) +
          actions(
            link('Full usage', 'budget', 'chart'),
            quiet('Back to chat', 'weekly', 'left'),
          ),
      ),
    desktop: () =>
      device(
        'Anima app',
        section(
          'Installation',
          row(
            'computer-small',
            'Desktop supervisor',
            'Version · Local preview',
            status('Running', 'good'),
          ),
          row('folder', 'Workspace', 'D:/Anima/Studio'),
          row('drive', 'Data folder', 'D:/Anima/Data'),
        ) +
          toggle('Start at login', 'Launch the app when you sign in.', true) +
          actions(
            b('Check for updates', 'update-ready', 'again'),
            quiet('Restart', 'restart', 'return'),
            quiet('Stop', '!stop-check', 'stop'),
          ) +
          note(
            'The sample controls cannot start, stop or update the installed app.',
          ),
      ),
    'update-ready': () =>
      '<aside aria-label="Anima update" aria-live="polite">' +
      updateNotice(
        row(
          'download',
          `Anima ${updateVersion} is ready`,
          'Active tasks will finish before the restart.',
        ),
        actions(
          primary('Restart to update', '!advance-update'),
          b('Remind me later', '!remind-update'),
        ),
      ) +
      updateNotice(
        row('clock', 'Waiting for active tasks to finish before updating…'),
        disclosure(
          'View tasks',
          row('agents', 'Scout · Comparing quotes', 'Field guide') +
            b('Finish sample task', '!advance-update'),
        ),
        true,
      ) +
      updateNotice(
        row(
          'check',
          `Anima ${updateVersion} is running.`,
          'Save any changes before reloading.',
        ),
        actions(
          b('Reload console', '!reload-update'),
          quiet('Dismiss', '!dismiss-update'),
        ),
        true,
      ) +
      '</aside>' +
      chat(seed),
    restart: () =>
      device(
        'Restart Anima?',
        notice('One active task could be interrupted.', 'warn') +
          box(
            row(
              'agents',
              'Scout · Comparing quotes',
              'Field guide',
              status('Running', 'accent'),
            ),
          ) +
          note('Wait for the task to finish or review it before restarting.') +
          actions(
            quiet('Cancel', 'desktop'),
            b('Inspect task', 'helpers', 'list'),
            primary('Simulate restart', 'boot', 'again'),
          ),
      ),
    budget: () =>
      settings(
        'usage',
        'Usage & limits',
        select('Period', ['14–20 Dec', 'This month', 'Today'], 'calendar') +
          cols(
            metric('Total tokens', '118,000'),
            metric('Model spend', 'USD 3.10'),
          ) +
          costs() +
          section(
            'Monthly limit',
            field('Limit (USD)', '20', 'chart', 'number'),
            progress('Month to date · USD 8.40', 42),
          ) +
          actions(
            quiet('Export CSV', '!file', 'download'),
            primary('Save limit', '!saved', 'check'),
          ),
        'Illustrative usage and account limits across agents.',
      ),
    'session-warning': () =>
      chat(seed, {
        extra: notice(
          'Owner access could not be confirmed for this tab.',
          'warn',
          link('Dismiss', '!dismiss-note', 'close'),
        ),
        tail: link('Review owner access', 'access-gate', 'secure'),
      }),
  });
})();
