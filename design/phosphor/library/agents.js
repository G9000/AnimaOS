(() => {
  const {
    add,
    b,
    primary,
    quiet,
    link,
    actions,
    cols,
    intro,
    p,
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
    check,
    toggle,
    radios,
    tabs,
    progress,
    steps,
    table,
    disclosure,
    page,
    chips,
    turn,
    user,
    reply,
    chat,
    overlay,
    settings,
    save,
  } = phPatterns;

  const skillPage = (name, body, subtitle = '') =>
    settings('skills', name, body, subtitle);
  const skillTabs = (id) =>
    tabs(id, [
      ['Skills', 'skills'],
      ['Learning', 'learning'],
      ['Checks', 'regression'],
    ]);
  const outline = (checked = false) =>
    steps([
      ['Read both quotes', 'Quantity and stock', 'done'],
      [
        'Check landed cost',
        'Unit price, taxes and delivery',
        checked ? 'done' : 'active',
      ],
      ['Return the comparison', 'One line per printer', checked ? 'done' : ''],
    ]);
  const helperNotes = () =>
    list(
      ['doc', 'SOUL.md', 'Tone and response style', '', 'soul'],
      [
        'doc',
        'AGENTS.md',
        'Rules for the Studio workspace',
        '',
        'workspace-context',
      ],
      ['folder', 'Sources', '2 attached quotes · Read only', '', 'project'],
    );
  const checkResult = () =>
    table(
      ['Check', 'Expected', 'Actual'],
      [
        ['Currency', 'RM', 'RM'],
        ['Lumen total', 'RM 840', 'RM 840'],
        ['Paperfold delivery', 'Included', status('Missing', 'bad')],
      ],
      'Print quote test case',
    );
  add({
    agents: () =>
      page(
        'Agents',
        'Choose who works with you in Studio.',
        section(
          'Main agent',
          list([
            '@presence',
            'anima',
            'Routes work to helpers and reviews the results.',
            status('Active', 'accent'),
            'profile',
          ]),
        ) +
          section(
            'Helpers',
            list(
              [
                'search',
                'Scout',
                'Compares sources and checks quotes.',
                '',
                'helper-profile',
              ],
              [
                'code',
                'Builder',
                'Works on the Field guide website.',
                '',
                'coder',
              ],
            ),
          ) +
          actions(
            primary('Create agent', 'create-agent', 'plus'),
            quiet('Review active work', 'helpers', 'list'),
          ),
      ),
    'create-agent': () =>
      overlay(
        'Create agent',
        field('Name', 'Scout', 'user') +
          textarea(
            'What should Scout do?',
            'Compare printing quotes. Cite each source and flag costs that are missing.',
          ) +
          select('Workspace', ['Studio', 'Personal'], 'folder') +
          radios('File access', [
            ['eye', 'Read only', 'Use selected sources.'],
            ['pencil', 'Ask before changes', 'Review edits before applying.'],
          ]) +
          actions(
            quiet('Cancel', 'agents'),
            primary('Create helper', 'first-helper', 'check'),
          ),
        { base: page('Agents', 'Studio', ''), back: 'agents' },
      ),
    coder: () =>
      settings(
        'profile',
        'Builder',
        box(row('code', 'Coding helper', 'Field guide · Website')) +
          select(
            'Coding model',
            ['Local code model', 'Same as main agent'],
            'chip',
          ) +
          list(
            [
              'folder',
              'Website',
              'Studio / Field guide / Site',
              '',
              'helper-files',
            ],
            ['terminal', 'Run commands', 'Ask each time', '', 'run-access'],
          ) +
          toggle(
            'Create a draft patch',
            'Send edits back to anima for review.',
            true,
          ) +
          save(),
        'Changes stay inside the selected project.',
        'Builder',
      ),
    'first-helper': () =>
      chat(
        turn(
          'Scout',
          intro(
            'I’ll check the print quotes.',
            'I can read the two PDFs in Field guide. You’ll review the comparison before anyone is contacted.',
          ) + actions(link('Review my access', 'helper-profile', 'secure')),
          '9:38 am',
        ),
        {
          draft: 'Which quote includes delivery?',
          status: status('Scout', 'accent'),
        },
      ),
    'helper-profile': () =>
      settings(
        'profile',
        'Scout',
        cols(
          field('Helper name', 'Scout'),
          select('Model', ['Same as main agent', 'Local model']),
        ) +
          textarea(
            'Role',
            'Compare sources, cite the page and flag assumptions.',
          ) +
          list(
            [
              'folder',
              'Agent files',
              '2 instructions · 2 sources',
              '',
              'helper-files',
            ],
            ['secure', 'Access', 'Read only', '', 'read-access'],
            ['chat', 'Open chat', 'Ask Scout a question', '', 'first-helper'],
          ) +
          save(),
        'Research helper · Studio',
        'Scout',
      ),
    'helper-switch': () =>
      overlay(
        'Settings for',
        list(
          [
            '@presence',
            'anima',
            'Main agent',
            status('Current', 'accent'),
            'profile',
          ],
          ['search', 'Scout', 'Research helper', '', 'helper-profile'],
          ['code', 'Builder', 'Coding helper', '', 'coder'],
        ) + link('Manage agents', 'agents', 'agents'),
        {
          type: 'popover',
          back: 'profile',
          base: settings('profile', 'Profile', field('Name', 'anima')),
        },
      ),
    'helper-files': () =>
      settings(
        'files',
        'Agent files',
        helperNotes() +
          notice(
            'Scout can read the attached sources. Changes need your review.',
          ) +
          actions(
            b('Choose sources', 'knowledge', 'folder'),
            quiet('Back to Scout', 'helper-profile', 'left'),
          ),
        'Files available to this helper in Studio.',
        'Scout',
      ),
    helpers: () =>
      chat(
        user('Check both quotes and update the print page.') +
          reply(
            'I split the work between Scout and Builder.',
            box(
              row(
                'search',
                'Scout',
                'Comparing the quotes',
                status('Working', 'accent'),
              ) +
                progress('Source review', 65) +
                row(
                  'code',
                  'Builder',
                  'Waiting for the final total',
                  status('Queued'),
                ) +
                actions(
                  link('View exchange', 'exchange', 'agents'),
                  quiet('Stop work', 'recovery', 'stop'),
                ),
            ),
          ),
        { state: 'working', status: status('2 helpers', 'accent') },
      ),
    exchange: () =>
      overlay(
        'Helper exchange',
        section(
          'anima → Scout',
          p('Check the total for 200 copies. Include delivery.'),
        ) +
          section(
            'Scout → anima',
            p(
              'Lumen is RM 840 delivered. Paperfold adds RM 40 delivery to its RM 920 quote.',
            ),
            chips(['Lumen.pdf · p. 2', 'Paperfold.pdf · p. 1'], 'citation'),
          ) +
          section(
            'anima → Builder',
            p('Use RM 840 for the print estimate. Prepare a draft.'),
          ) +
          actions(
            quiet('Back to work', 'helpers', 'left'),
            primary('See results', 'helpers-done', 'right'),
          ),
        { type: 'right', back: 'helpers' },
      ),
    'helpers-done': () =>
      chat(
        user('How did the checks go?') +
          reply(
            'Both helpers are done. The new estimate is ready to review.',
            list(
              [
                'check',
                'Scout · Quote comparison',
                'Lumen saves RM 120.',
                '',
                'results',
              ],
              [
                'check',
                'Builder · Print page',
                'One proposed change.',
                '',
                'coding-ask',
              ],
            ) + actions(link('View exchange', 'exchange', 'agents')),
          ),
      ),
    skills: () =>
      skillPage(
        'Skills',
        skillTabs('skills') +
          section(
            'Enabled',
            toggle('Read a quote', 'Extract prices and delivery terms.', true),
            toggle('Summarize a PDF', 'Include page references.', true),
          ) +
          section(
            'Ready for review',
            list([
              'idea',
              'Compare print quotes',
              'Draft from the Field guide chat',
              '',
              'skill-draft',
            ]),
          ) +
          section(
            'Available',
            toggle(
              'Prepare a print brief',
              'Create a brief from a selected project.',
            ),
          ) +
          actions(b('Create skill', 'draft-form', 'plus')),
        'Reusable instructions for anima.',
      ),
    'skill-draft': () =>
      skillPage(
        'Compare print quotes',
        status('Draft · Needs review', 'warn') +
          outline() +
          disclosure(
            'Source and scope',
            p(
              'Derived from the Field guide chat. Only read PDFs attached to the task.',
            ),
          ) +
          actions(
            quiet('View instructions', 'skill-editor', 'doc'),
            primary('Approve in preview', '!approved', 'check'),
          ),
        'Check the steps before enabling this skill.',
      ),
    'skill-editor': () =>
      skillPage(
        'Edit skill',
        field('Name', 'Compare print quotes') +
          textarea(
            'Instructions',
            'Read each attached quote. Compare totals for the same quantity and currency. Include delivery. Cite the price and terms.',
            5,
          ) +
          section(
            'Supporting files',
            list(
              [
                'doc',
                'quote-fields.md',
                '4 required fields',
                '',
                'file-preview',
              ],
              ['doc', 'print-test.pdf', 'Example quote · 2 pages', '', 'pdf'],
            ),
          ) +
          actions(
            quiet('Compare versions', 'skill-diff'),
            primary('Save draft', '!saved', 'check'),
          ),
      ),
    'skill-diff': () =>
      skillPage(
        'Compare versions',
        row('idea', 'Compare print quotes', 'Version 1 → Draft 2') +
          section(
            'Current',
            box(p('Return the lowest unit price and the printer name.')),
          ) +
          section(
            'Proposed',
            box(
              p(
                'Compare the total including delivery and tax. Cite the exact page for each charge.',
              ),
            ),
          ) +
          notice(
            'One check needs attention.',
            'warn',
            link('Review', 'regression'),
          ) +
          actions(
            quiet('Back', 'skill-editor', 'left'),
            primary('Keep draft', '!saved'),
          ),
      ),
    learning: () =>
      skillPage(
        'Learning review',
        skillTabs('learning') +
          intro(
            'Include delivery in every quote',
            'From the Field guide project · 17 Dec',
          ) +
          box(
            label('What changed') +
              p(
                'The lowest unit price came with a separate delivery fee. Including it changed the recommendation.',
              ),
          ) +
          list(
            [
              'doc',
              'Review evidence',
              'Paperfold · Delivery terms',
              '',
              'citation',
            ],
            [
              'idea',
              'Proposed skill',
              'Compare print quotes',
              '',
              'skill-draft',
            ],
          ) +
          actions(
            quiet('Skip', 'skills'),
            primary('Create draft', 'draft-form', 'plus'),
          ),
      ),
    'draft-form': () =>
      skillPage(
        'Create a skill',
        field('Skill name', 'Compare print quotes') +
          textarea(
            'When to use it',
            'When comparing two or more print quotes for the same job.',
            2,
          ) +
          textarea(
            'Steps',
            'Check quantity and currency. Add taxes and delivery. Explain missing charges.',
            3,
          ) +
          check('Use this chat as a test case', true) +
          actions(
            quiet('Cancel', 'skills'),
            primary('Review draft', 'skill-draft', 'right'),
          ),
      ),
    regression: () =>
      skillPage(
        'Task checks',
        skillTabs('regression') +
          intro('Compare print quotes', 'Latest run · 2 of 3 checks passed') +
          checkResult() +
          notice(
            'Paperfold delivery was omitted. Read page 1 before comparing totals.',
            'bad',
          ) +
          disclosure(
            'Expected result',
            p('Lumen RM 840. Paperfold RM 960. Lumen saves RM 120.'),
          ) +
          actions(
            quiet('Edit skill', 'skill-editor', 'pencil'),
            primary('Run check again', '!rerun', 'again'),
          ),
      ),
  });
})();
