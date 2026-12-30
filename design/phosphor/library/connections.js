(() => {
  const {
    add,
    icon,
    b,
    primary,
    quiet,
    link,
    ib,
    actions,
    cols,
    intro,
    note,
    section,
    box,
    status,
    notice,
    row,
    list,
    field,
    select,
    check,
    toggle,
    radios,
    tabs,
    overlay,
    settings,
    save,
  } = phPatterns;

  const modelSettings = (name, body, sub = '') =>
    settings('models', name, body, sub);
  const connected = (name, body, sub = '') =>
    settings('connections', name, body, sub);
  const toolSettings = (name, body, sub = '') =>
    settings('tools', name, body, sub);
  const acct = () =>
    row('user', 'Studio', 'alex@example.com', status('Connected', 'good'));
  const serviceTabs = (id) =>
    tabs(id, [
      ['Services', 'connections'],
      ['Accounts', 'accounts'],
      ['Search', 'search-sources'],
    ]);
  const modelList = ['Local · Everyday', 'Local · Fast', 'Connected model'];
  const modelRow = (n, name, note, flag) =>
    row('chip', n + '. ' + name, note, flag, 'model-picker');
  const accountHeader = () => box(acct());
  add({
    models: () =>
      modelSettings(
        'Model',
        section(
          'Main model',
          select(
            'Use for this agent',
            ['Studio · Everyday', 'Studio · Fast'],
            'chip',
          ),
          actions(
            quiet('Browse models', 'model-picker', 'search'),
            link('Refresh models', '!refresh', 'again'),
          ),
        ) +
          section(
            'Provider status and usage',
            box(
              row(
                'plug',
                'Studio',
                '128,000-token context window',
                status('Connected', 'good'),
              ),
              note('In Anima · 12,480 tokens today · 9,600 in · 2,880 out'),
              note('5-hour window · 32% used · Resets at 3:00 pm'),
              actions(b('Test reply', '!check-service', 'pulse')),
            ),
          ) +
          section(
            'Routing',
            list(
              [
                'workflow',
                'Fallback models',
                'Local · Fast if the main model is busy.',
                '',
                'fallbacks',
              ],
              [
                'agents',
                'Delegation',
                'Side model and helper defaults.',
                '',
                'delegation',
              ],
            ),
          ) +
          section(
            'Providers',
            list(
              [
                'key-small',
                'Provider keys',
                '1 saved sample key',
                '',
                'model-keys',
              ],
              [
                'sliders',
                'Advanced',
                'Context size and connection options',
                '',
                'model-advanced',
              ],
            ),
          ) +
          save(),
        'Choose the model that answers your messages.',
      ),
    'model-keys': () =>
      modelSettings(
        'Provider keys',
        select(
          'Provider',
          ['OpenAI', 'Anthropic', 'Compatible endpoint'],
          'plug',
        ) +
          `<div class="ph-secret"><span>${icon('key-small')} Saved sample key</span><div><input class="ph-control" type="password" value="preview-only-0123" readonly aria-label="Saved sample key">${ib('Show sample key', '!reveal', 'eye')}</div></div>` +
          note('This key is fictional. No credentials are collected here.') +
          actions(
            b('Test key', '!check-service', 'pulse'),
            quiet('Change provider', 'providers', 'again'),
          ) +
          section(
            'Other options',
            list(
              [
                'user',
                'Use account sign-in',
                'Sign in through the provider.',
                '',
                'account-wait',
              ],
              [
                'computer-small',
                'Run locally',
                'Use a model on this device.',
                '',
                'local-found',
              ],
            ),
          ),
      ),
    fallbacks: () =>
      modelSettings(
        'Fallback models',
        list(
          modelRow(
            '1',
            'Local · Everyday',
            'Main model',
            status('Primary', 'accent'),
          ),
          modelRow(
            '2',
            'Local · Fast',
            'First fallback',
            status('Ready', 'good'),
          ),
        ) +
          actions(link('Add fallback', 'model-picker', 'plus')) +
          section(
            'Switch when',
            check('The main model is unavailable', true),
            check('The request times out', true),
            check('A provider limit is reached'),
          ) +
          notice('The fallback receives the context of the current request.') +
          save(),
        'Models are tried in the order shown.',
      ),
    delegation: () =>
      modelSettings(
        'Delegation',
        select(
          'Use for helper requests',
          ['Same as main agent', ...modelList],
          'agents',
        ) +
          section(
            'Side model',
            toggle(
              'Use a separate model',
              'Summaries, titles and background tasks.',
              true,
            ),
            select('Background model', ['Local · Fast', 'Same as main agent']),
          ) +
          toggle(
            'Ask before using a connected model',
            'Review when content would leave this computer.',
            true,
          ) +
          link('Helper routes', 'helper-routes', 'workflow') +
          save(),
        'Set the model for work outside the main conversation.',
      ),
    connections: () =>
      connected(
        'Connections',
        serviceTabs('connections') +
          section(
            'Connected',
            list(
              [
                'drive',
                'Google Drive',
                'Studio · 2 folders',
                status('Ready', 'good'),
                'google',
              ],
              [
                'mail',
                'Email',
                'Studio · Incoming and outgoing',
                status('Review', 'warn'),
                'email',
              ],
            ),
          ) +
          section(
            'Available',
            list(
              [
                'folder',
                'Microsoft files',
                'OneDrive and SharePoint',
                '',
                'microsoft',
              ],
              ['send', 'Telegram', 'Pair a private chat', '', 'telegram'],
              [
                'channel',
                'Discord',
                'Choose servers and channels',
                '',
                'discord',
              ],
            ),
          ) +
          link('Manage tool servers', 'tools', 'plug'),
        'Choose which services this agent can use.',
      ),
    accounts: () =>
      connected(
        'Connected accounts',
        serviceTabs('accounts') +
          accountHeader() +
          section(
            'Access for Studio',
            list(
              [
                'drive',
                'Drive',
                'Read selected folders',
                status('Ready', 'good'),
                'google',
              ],
              [
                'mail',
                'Mail',
                'Draft with approval',
                status('Reconnect', 'warn'),
                'email',
              ],
            ),
          ) +
          actions(
            b('Account rules', 'account-rule', 'secure'),
            quiet('Workflows', 'account-workflow', 'workflow'),
            quiet('Add account', 'oauth', 'plus'),
          ),
      ),
    'account-rule': () =>
      connected(
        'Account rule',
        accountHeader() +
          radios(
            'Email access',
            [
              ['eye', 'Read messages', 'Search and summarize mail.'],
              ['pencil', 'Prepare drafts', 'Review the reply before sending.'],
              ['send', 'Ask before sending', 'Approve each outgoing message.'],
            ],
            1,
          ) +
          toggle(
            'Include attachments',
            'Read files attached to selected messages.',
          ) +
          save('Save rule'),
        'Choose what this agent can do with Studio mail.',
      ),
    'search-sources': () =>
      connected(
        'Search sources',
        serviceTabs('search-sources') +
          section(
            'Include in connected search',
            toggle('Google Drive', 'Studio · 2 folders', true),
            toggle('Email', 'Studio · Inbox only'),
            toggle('Microsoft files', 'Design · Project library'),
          ) +
          notice('Search is limited to the folders and accounts you allow.') +
          save(),
        'Control which places Anima searches for an answer.',
      ),
    email: () =>
      connected(
        'Email',
        field('Email address', 'alex@example.com', 'mail', 'email') +
          section(
            'Incoming mail',
            cols(
              field('IMAP host', 'imap.example.com'),
              field('Port', '993', '', 'number'),
            ),
          ) +
          section(
            'Outgoing mail',
            cols(
              field('SMTP host', 'smtp.example.com'),
              field('Port', '465', '', 'number'),
            ),
          ) +
          check('Use an encrypted connection', true) +
          notice('The outgoing account needs a new sign-in.', 'warn') +
          actions(
            quiet('Recent inbox', 'service-inbox', 'mail'),
            b('Test settings', '!check-service', 'pulse'),
            primary('Review sign-in', 'oauth', 'right'),
          ),
        'Studio account · Sample settings only.',
      ),
    oauth: () =>
      overlay(
        'Connect Studio',
        row('user', 'alex@example.com', 'Example account') +
          section(
            'Requested access',
            list(
              ['eye', 'Read selected files', 'Search the folders you select.'],
              ['pencil', 'Prepare drafts', 'Review messages before sending.'],
            ),
          ) +
          notice('This preview stays on the device. No provider will open.') +
          actions(
            quiet('Cancel', 'connections'),
            primary('Preview connected account', 'accounts', 'right'),
          ),
        { back: 'connections' },
      ),
    google: () =>
      connected(
        'Google Drive',
        accountHeader() +
          section(
            'Selected folders',
            check('Field guide / Quotes', true),
            check('Field guide / Artwork', true),
            check('Studio / Archive'),
          ) +
          box(
            row(
              'again',
              'Last sync',
              'Today, 9:38 am · 18 files',
              status('Ready', 'good'),
            ),
          ) +
          actions(
            b('Sync now', '!sync', 'again'),
            quiet('Browse files', 'connected-source', 'folder'),
          ) +
          save('Save selection'),
        'Limit search to selected folders in Studio.',
      ),
    microsoft: () =>
      connected(
        'Microsoft files',
        row('user', 'Design', 'design@example.com', status('Set up', 'warn')) +
          select('Location', ['SharePoint', 'OneDrive'], 'drive') +
          section(
            'Available libraries',
            check('Field guide · Shared documents', true),
            check('Studio · Production'),
            check('Personal files'),
          ) +
          notice('Review account permissions before loading these libraries.') +
          actions(primary('Review access', 'oauth', 'right')),
        'Connect files from OneDrive or SharePoint.',
      ),
    telegram: () =>
      connected(
        'Telegram',
        section(
          'Private chat',
          box(
            row(
              'send',
              'Pair a device',
              'Example code · 614 205',
              status('Waiting', 'warn'),
            ),
          ),
          note(
            'Open your private chat and confirm the pairing code. This sample code is inactive.',
          ),
        ) +
          actions(b('Preview pairing', '!pair', 'link')) +
          section(
            'Allowed chats',
            toggle(
              'Alex · Private chat',
              'Only this conversation can reach anima.',
              true,
            ),
            toggle('Studio · Group chat', 'Require a direct mention.'),
          ) +
          save(),
        'Review each chat before allowing access.',
      ),
    discord: () =>
      connected(
        'Discord',
        select('Server', ['Studio', 'Field guide'], 'channel') +
          section(
            'Allowed channels',
            check('#print-room', true),
            check('#design', true),
            check('#announcements'),
          ) +
          toggle(
            'Require a mention',
            'Respond when someone addresses anima.',
            true,
          ) +
          toggle(
            'Allow direct messages',
            'Limit conversations to paired members.',
          ) +
          actions(
            quiet('Review account', 'accounts', 'user'),
            quiet('Queue', 'delivery-review', 'list'),
            primary('Save channels', '!saved', 'check'),
          ),
        'Only selected channels can send work to this agent.',
      ),
    tools: () =>
      toolSettings(
        'Tools',
        section(
          'Built in',
          toggle('Read files', 'Use the workspace and allowed folders.', true),
          toggle('Web search', 'Look up public pages.', true),
          toggle('Run commands', 'Ask before each command.'),
        ) +
          section(
            'MCP servers',
            list([
              'plug',
              'Studio library',
              '3 tools · Account expired',
              status('Reconnect', 'warn'),
              'mcp-account',
            ]),
            link('Connect server', 'mcp', 'plus'),
          ) +
          section(
            'Community',
            list([
              'book',
              'Print toolkit',
              '3 tools · Review before adding',
              '',
              'bundle',
            ]),
          ),
        'Choose the tools available to this agent.',
      ),
    mcp: () =>
      toolSettings(
        'Connect MCP server',
        field('Server name', 'Studio library', 'plug') +
          select('Transport', ['Streamable HTTP', 'Local process']) +
          field(
            'Server URL',
            'https://studio.example.com/mcp',
            'globe',
            'url',
          ) +
          select('Authorization', ['Sign in with account', 'None'], 'lock') +
          note(
            'The example endpoint is inert. A check only changes this preview.',
          ) +
          actions(
            quiet('Local process', 'mcp-local', 'terminal'),
            b('Test connection', '!check-service', 'pulse'),
            primary('Review account', 'mcp-account', 'right'),
          ),
        'Add an external source of tools.',
      ),
    'mcp-account': () =>
      toolSettings(
        'Studio library',
        notice('Authorization expired. Reconnect to use these tools.', 'warn') +
          row('user', 'alex@example.com', 'Studio account') +
          section(
            'Granted tools',
            list(
              ['search', 'Search catalog', 'Read only'],
              ['doc', 'Get document', 'Read only'],
              ['pencil', 'Draft note', 'Ask for approval'],
            ),
          ) +
          actions(
            quiet('Edit server', 'mcp', 'pencil'),
            primary('Reconnect', 'oauth', 'again'),
          ),
      ),
    bundle: () =>
      overlay(
        'Review print toolkit',
        intro('Print toolkit', 'Community bundle · 3 tools') +
          list(
            ['doc', 'Read print specs', 'Reads selected files.'],
            ['chart', 'Compare prices', 'Calculates quotes locally.'],
            ['mail', 'Prepare an email', 'Creates a draft for review.'],
          ) +
          notice(
            'Adding this bundle makes these tools available to anima. Account rules still apply.',
            'warn',
          ) +
          actions(
            quiet('Cancel', 'tools'),
            primary('Add in preview', '!approved', 'check'),
          ),
        { back: 'tools' },
      ),
  });
})();
