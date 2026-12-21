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
    note,
    mono,
    status,
    notice,
    row,
    list,
    field,
    select,
    toggle,
    radios,
    slider,
    filter,
    progress,
    steps,
    disclosure,
    page,
    setup,
    nav,
  } = phPatterns;

  const rootFolder = () =>
    select(
      'Workspace folder',
      ['D:/Anima/Studio', 'D:/Projects/Field guide', 'Choose another folder…'],
      'folder',
    );
  const modelSelect = () =>
    select(
      'Model',
      [
        'Balanced · everyday use',
        'Quick · short drafts',
        'Detailed · long documents',
      ],
      'chip',
    );
  const localModel = () =>
    select(
      'Model',
      ['Ollama · Gemma 3 12B', 'Ollama · Qwen 3 8B', 'Choose another…'],
      'computer-small',
    );
  const stage = (h, s, html) => setup(h, s, html, 'model', 'Step 2 of 2');
  const unavailable = (head, reason, action, labelText, back = 'open') =>
    setup(
      head,
      reason,
      rootFolder() +
        notice('D:/Anima/Studio', 'warn') +
        nav(back, action, labelText),
      'workspace',
    );
  const entry = (head, body, actionsHtml) =>
    setup(head, body, actionsHtml, 'workspace');
  const keyFlow = (state) => {
    const checkNow = state === 'key-check',
      success = state === 'key-ready',
      failed = state === 'key-rejected';
    const result = checkNow
      ? notice('Checking the sample key…', 'pending')
      : success
        ? notice('Key accepted. Choose a model.', 'good') + modelSelect()
        : failed
          ? notice('The sample was rejected. Choose a different key.', 'bad')
          : note('This preview uses a sample. No real key is needed.');
    return stage(
      'Connect a provider',
      'Choose a provider and check the sample key.',
      select('Provider', ['Anthropic', 'OpenAI', 'Other provider'], 'chip') +
        `<div class="ph-secret"><span>${icon('key-small')} Sample key</span><div><input class="ph-control" readonly aria-label="Sample API key" type="password" value="preview-only-0123">${ib('Show sample key', '!reveal', 'eye')}</div></div>` +
        result +
        actions(
          quiet('Back', 'model', 'left'),
          primary(
            checkNow
              ? 'Checking…'
              : success
                ? 'Create workspace'
                : failed
                  ? 'Use another key'
                  : 'Check key',
            checkNow
              ? null
              : success
                ? 'creating'
                : failed
                  ? 'key'
                  : 'key-check',
            checkNow ? 'clock' : 'right',
          ),
        ) +
        (checkNow
          ? link('Show result', 'key-ready')
          : !success && !failed
            ? link('Preview rejected key', 'key-rejected')
            : ''),
    );
  };
  const folders = () =>
    list(
      [
        'folder',
        'Field guide',
        'D:/Projects/Field guide',
        status('Ready', 'good'),
        'open',
      ],
      [
        'folder',
        'Studio',
        'D:/Anima/Studio',
        status('2 assistants'),
        'choose-assistant',
      ],
    );
  add({
    welcome: () =>
      setup(
        'Welcome',
        'I’m at your command.',
        list(
          [
            'spark',
            'Set up Anima',
            'Pick a folder and model.',
            '',
            'workspace',
          ],
          ['folder', 'Open workspace', 'Use your saved settings.', '', 'open'],
        ),
        'welcome',
      ),
    workspace: () =>
      setup(
        'Where should I work?',
        'Choose a folder for this workspace.',
        rootFolder() +
          select(
            'File access',
            ['Ask before changing files', 'Look only', 'Edit files'],
            'pencil',
          ) +
          select(
            'Web access',
            ['Ask each time', 'Allow search', 'Off'],
            'globe',
          ) +
          nav('welcome', 'model', 'Choose model'),
        'workspace',
        'Step 1 of 2',
      ),
    model: () =>
      stage(
        'Choose a model',
        'Select how Anima should connect.',
        list(
          [
            'computer',
            'Run locally',
            'Use a model on this computer.',
            '',
            'local-found',
          ],
          [
            'user',
            'Use my ChatGPT plan',
            'Connect an account.',
            '',
            'account-wait',
          ],
          ['key', 'Use an API key', 'Choose a provider.', '', 'key'],
        ) +
          actions(
            quiet('Back', 'workspace', 'left'),
            link('All providers', 'providers', 'plus'),
          ),
      ),
    open: () =>
      setup(
        'Open a workspace',
        'Select the folder you set up before.',
        rootFolder() +
          list(
            [
              'check',
              'Studio',
              'Local model · Gemma 3 12B',
              status('Ready', 'good'),
            ],
            ['user', 'Assistant', 'anima', '', 'choose-assistant'],
          ) +
          nav('welcome', 'history', 'Resume workspace'),
        'workspace',
      ),
    'open-missing': () =>
      unavailable(
        'Folder unavailable',
        'Anima cannot read this folder. Choose one you can access.',
        'workspace-switch',
        'Choose folder',
      ),
    'open-other': () =>
      entry(
        'No workspace found',
        'This folder has no saved setup.',
        rootFolder() +
          actions(
            quiet('Choose another', 'workspace-switch'),
            primary('Set up here', 'workspace'),
          ),
      ),
    reconnect: () =>
      setup(
        'Reconnect your model',
        'Your workspace and history will stay in place.',
        localModel() +
          notice('The saved model is offline.', 'offline') +
          nav('open', 'history', 'Reconnect'),
        'model',
      ),
    'workspace-failed': () =>
      unavailable(
        'Couldn’t create workspace',
        'Anima could not save the setup. Your choices are still here.',
        'creating',
        'Try again',
        'workspace',
      ),
    creating: () =>
      stage(
        'Creating workspace',
        'Studio · Local model',
        steps([
          ['Check folder', 'D:/Anima/Studio', 'done'],
          ['Connect model', 'Gemma 3 12B', 'done'],
          ['Save settings', 'Local preferences', 'active'],
        ]) +
          progress('Setup', 80) +
          link('View first chat', 'chat', 'right'),
      ),
    personal: () =>
      page(
        'Make it yours',
        'These preferences are optional. Change them anytime in Settings.',
        cols(
          field('Your name', 'Alex', 'user'),
          field('Assistant name', 'anima', 'spark'),
        ) +
          cols(
            select('Working style', ['Balanced', 'Quiet', 'Driven'], 'sliders'),
            select('Tone', ['Everyday', 'Direct', 'Detailed'], 'mic'),
          ) +
          cols(
            select('Input', ['Type only', 'Voice and text'], 'pencil'),
            select(
              'Memory',
              ['Local memory', 'Off', 'Ask each time'],
              'memory',
            ),
          ) +
          actions(
            quiet('Cancel', 'chat'),
            primary('Save preferences', 'chat', 'check'),
          ),
      ),
    'voice-check': () =>
      entry(
        'Try voice input',
        'Preview the controls without using a microphone.',
        art('voice', 'Rose voice waveform', 'wave') +
          notice('Ready to preview.', 'good') +
          actions(
            quiet('Skip for now', 'chat'),
            primary('Preview voice', 'voice', 'mic'),
          ),
      ),
    'memory-link': () =>
      entry(
        'Choose memory',
        'Decide where your preferences live.',
        radios('Memory source', [
          ['memory', 'Local memory', 'Keep preferences in this workspace'],
          ['plug', 'M.O.T.H.E.R', 'Use owner-approved shared context'],
          ['off', 'Off', 'Leave memory disabled'],
        ]) + nav('personal', 'chat', 'Save choice'),
      ),
    'access-gate': () =>
      entry(
        'Open the owner console',
        'This device needs owner approval to continue.',
        notice('No real credentials are requested in the preview.') +
          actions(
            quiet('Go back', 'welcome'),
            primary('Preview approved access', 'today', 'secure'),
          ),
      ),
    'workspace-switch': () =>
      entry(
        'Change workspace',
        'Your current conversation stays in Studio.',
        folders() + nav('open', 'workspace', 'Choose another'),
      ),
    occupied: () =>
      entry(
        'Already set up',
        'This folder already has a workspace. Its settings will stay intact.',
        rootFolder() +
          list(['check', 'Studio', 'Saved assistant · anima']) +
          nav('workspace', 'open', 'Open instead'),
      ),
    'account-cancel': () =>
      stage(
        'Sign-in canceled',
        'No account was linked.',
        notice('The browser window was closed.', 'warn') +
          nav('model', 'account-wait', 'Try again'),
      ),
    'folder-changed': () =>
      unavailable(
        'Check the folder again',
        'The folder changed during setup. Review it before continuing.',
        'workspace',
        'Review folder',
        'model',
      ),
    'approval-failed': () =>
      entry(
        'Review permissions',
        'Your model connected, but the approval preference did not save.',
        notice('File changes remain paused.', 'warn') +
          select(
            'Before editing',
            ['Ask every time', 'Keep read-only'],
            'secure',
          ) +
          nav('workspace', 'creating', 'Save again'),
      ),
    'choose-assistant': () =>
      entry(
        'Choose an assistant',
        'Studio has two saved assistants.',
        radios('Continue with', [
          ['@presence', 'anima', 'Last used today'],
          ['@iris', 'Scout', 'Research helper'],
        ]) + nav('open', 'history', 'Resume'),
      ),
    'resume-failed': () =>
      unavailable(
        'Couldn’t resume',
        'The saved thread did not open. Its contents are unchanged.',
        'history',
        'Retry',
      ),
    key: () => keyFlow('key'),
    'key-check': () => keyFlow('key-check'),
    'key-ready': () => keyFlow('key-ready'),
    'key-rejected': () => keyFlow('key-rejected'),
    'account-wait': () =>
      stage(
        'Connect your account',
        'Sign in with the account you want to use.',
        row('user', 'Waiting for browser…', 'Local demonstration only') +
          actions(
            quiet('Cancel', 'account-cancel'),
            primary('Preview sign-in', 'account-ready', 'external'),
          ),
      ),
    'account-ready': () =>
      stage(
        'Account connected',
        'Choose a model for this workspace.',
        notice('Connected to the Studio account.', 'good') +
          modelSelect() +
          nav('model', 'creating', 'Create workspace'),
      ),
    'local-found': () =>
      stage(
        'Run locally',
        'Use a model already installed on your computer.',
        notice('Local server found.', 'good') +
          localModel() +
          disclosure(
            'Server address',
            mono('localhost · 11434') + link('Change host', 'local-host'),
          ) +
          nav('model', 'creating', 'Create workspace'),
      ),
    'local-empty': () =>
      stage(
        'No local model found',
        'Start a local model server, then check again.',
        notice('No service found at the selected address.', 'offline') +
          link('Change host', 'local-host') +
          nav('model', 'local-found', 'Check again'),
      ),
    providers: () =>
      stage(
        'All providers',
        'Choose a connection method.',
        filter('Find a provider') +
          list(
            ['user', 'ChatGPT', 'Sign in with an account', '', 'account-wait'],
            ['key', 'Anthropic', 'Use a key', '', 'key'],
            ['computer', 'Ollama', 'Run on this computer', '', 'local-found'],
            [
              'plug',
              'OpenAI-compatible',
              'Enter a custom endpoint',
              '',
              'compatible',
            ],
          ) +
          quiet('Back', 'model', 'left'),
      ),
    compatible: () =>
      stage(
        'Custom provider',
        'Choose an OpenAI-compatible connection.',
        field('Endpoint', 'https://models.example/v1', 'globe') +
          field('Model ID', 'studio-model', 'chip') +
          notice('A sample key is ready.', 'good') +
          nav('providers', 'key-check', 'Test connection'),
      ),
    'model-picker': () =>
      stage(
        'Pick a model',
        'Choose the tradeoff that suits this workspace.',
        radios(
          'Response type',
          [
            ['bolt', 'Quick', 'Short tasks and simple edits'],
            ['chip', 'Balanced', 'Everyday writing and research'],
            ['book', 'Detailed', 'Complex or longer documents'],
          ],
          1,
        ) + nav('model', 'model-advanced', 'Continue'),
      ),
    'model-advanced': () =>
      stage(
        'Model options',
        'Balanced · Local server',
        disclosure(
          'Advanced settings',
          stack(
            select('Context window', ['32k tokens', '16k tokens', '8k tokens']),
            slider('Variation', 40),
            toggle(
              'Use custom endpoint',
              'Replace the detected local address.',
            ),
          ),
          true,
        ) + nav('model-picker', 'creating', 'Create workspace'),
      ),
    'local-host': () =>
      stage(
        'Local model server',
        'Use a server on your computer or local network.',
        select('Runtime', ['Ollama', 'vLLM', 'llama.cpp'], 'computer-small') +
          field('Server address', 'http://localhost:11434', 'globe') +
          nav('local-empty', 'local-found', 'Check server'),
      ),
  });
})();
