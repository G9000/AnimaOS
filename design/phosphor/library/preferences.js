(() => {
  const {
    add,
    art,
    b,
    primary,
    quiet,
    link,
    ib,
    actions,
    cols,
    intro,
    p,
    note,
    mono,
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
    segments,
    filter,
    table,
    disclosure,
    shell,
    page,
    user,
    reply,
    composer,
    overlay,
    destinations,
    settings,
    save,
  } = phPatterns;

  const inspector = (name, body, back) =>
    overlay(name, body, { type: 'right', back });
  const paired = (name, body) =>
    settings(
      'profile',
      name,
      body,
      'Preview only · No recording or audio playback.',
    );
  const sound = () =>
    `<div class="ph-sound">${art('voice', 'Still waveform of the recording')}<canvas hidden aria-hidden="true"></canvas></div>`;
  const soundDemo = () =>
    box(
      sound() +
        actions(
          ib('Play voice wave', '!wave', 'play', 'wave-play'),
          mono('0:00 / 0:18'),
          note('Waveform only'),
        ),
    );
  const taskUser = () => select('Agent', ['Scout', 'anima', 'Builder'], 'user');
  const testPanel = (name, body) =>
    settings('skills', name, body, 'Saved examples · Print comparison');
  const projectPane = (name, body) =>
    page(name, 'Field guide · Studio', body, 'Field guide');
  const nameRow = (agent, role) => row('user', agent, role);
  const linkSettings = () =>
    list(
      ...destinations.flatMap(([section, links]) =>
        links.map(([id, title, icon]) => [icon, title, section, '', id]),
      ),
    );
  const dueTable = () =>
    table(
      ['Printer', 'Stock', 'Total'],
      [
        ['Lumen', '120 gsm', 'RM 840'],
        ['Paperfold', '140 gsm', 'RM 960'],
      ],
      'Two print quotes',
    );
  const splitPane = () =>
    shell(
      `<div class="ph-panes">
 <div>${user('Open the two quotes side by side.') + reply('Here is the comparison. Lumen costs RM 120 less.', link('Show source', 'citation', 'doc')) + composer()}</div>
 <div class="ph-handle"><input type="range" min="32" max="62" value="44" aria-label="Resize chat and preview"></div>
 <div>${actions(tag('Saved result', 'chart'), ib('Reload preview', '!refresh', 'again'), ib('Close preview', 'conversation', 'close')) + intro('Printer comparison', '200 copies · Friday delivery') + dueTable() + actions(link('Save CSV', '!file', 'download'), quiet('Edit tracker', 'tracker', 'pencil'))}</div></div>`,
      'Field guide',
    );
  add({
    'project-members': () =>
      projectPane(
        'Project members',
        box(
          row(
            '@presence',
            'anima',
            'Working as this agent',
            status('Active', 'accent'),
          ),
        ) +
          section(
            'Member agents',
            check('anima · Main agent', true),
            check('Scout · Research helper', true),
            check('Builder · Coding helper'),
          ) +
          notice('Members can use sources shared with this project.') +
          actions(
            quiet('Cancel', 'project'),
            primary('Save members', '!saved', 'check'),
          ),
      ),
    'knowledge-results': () =>
      projectPane(
        'Knowledge search',
        filter('Find a passage', 'delivery') +
          section(
            'Matching passages',
            list(
              [
                'doc',
                'Lumen.pdf · Page 2',
                'Delivery to Studio reception is included in the quoted total.',
                '',
                'citation',
              ],
              [
                'doc',
                'Paperfold.pdf · Page 1',
                'Delivery is RM 40 within the city.',
                '',
                'pdf',
              ],
            ),
          ) +
          actions(
            link('All sources', 'knowledge', 'book'),
            quiet('Add source', 'source-types', 'plus'),
          ),
      ),
    'source-types': () =>
      inspector(
        'Choose what to share',
        list(
          [
            'doc',
            'Workspace file',
            'Select one or more files.',
            '',
            'source-picker',
          ],
          [
            'folder',
            'Local folder',
            'Grant read-only access.',
            '',
            'folder-grant',
          ],
          [
            'plug',
            'Connected source',
            'Choose specific account content.',
            '',
            'connected-source',
          ],
          [
            'chat',
            'Selected messages',
            'Review conversation text.',
            '',
            'chat-scope',
          ],
          ['chart', 'Saved result', 'Use a report or a table.', '', 'results'],
          ['workflow', 'Workflow', 'Link existing work.', '', 'workflows'],
          [
            'book',
            'Workflow template',
            'Reuse a defined sequence.',
            '',
            'templates',
          ],
        ),
        'knowledge',
      ),
    artifact: splitPane,
    'saved-output': () =>
      inspector(
        'Saved tool result',
        row('doc', 'Print inventory', 'Read-only output · Page 1 of 2') +
          pre(
            'Field guide / Print\n  guide-v3.pdf     2.4 MB\n  print-brief.docx 82 KB\n  comparison.csv   1 KB',
          ) +
          note('The message shows only the first portion of this result.') +
          actions(
            b('Next page', '!output-next', 'right'),
            quiet('Save excerpt', '!save-excerpt', 'download'),
          ),
        'work-details',
      ),
    'edit-conflict': () =>
      inspector(
        'Unsaved edits',
        notice(
          'The tracker changed while you were editing. Your draft is still here.',
          'warn',
        ) +
          section(
            'Saved version',
            box(row('calendar', 'Delivery · Friday', 'Latest revision · Maya')),
          ) +
          field('Your draft', 'Delivery · Thursday afternoon', 'pencil') +
          actions(
            b('Reload saved version', 'tracker', 'again'),
            quiet('Keep editing', 'edit-result', 'pencil'),
          ),
        'tracker',
      ),
    'image-versions': () =>
      overlay(
        'Saved image versions',
        `<div data-version-preview>${art('memory', 'Version 2 · Rose memory loop', 'preview-art')}${intro('Memory loop · Version 2', 'Use rose and ivory on a black canvas.')}</div>` +
          actions(
            b('Previous', '!version-prev', 'left'),
            mono('2 / 2'),
            b('Next', '', 'right').replace(
              'disabled',
              'data-act="version-next" disabled',
            ),
          ) +
          disclosure(
            'Source prompt',
            p(
              'Prepare a pixel motif for the photo archive. Keep the edges crisp.',
            ),
          ) +
          actions(
            quiet('Back', 'images'),
            primary('Review version', 'image-review', 'eye'),
          ),
        { type: 'large', back: 'images' },
      ),
    'review-expired': () =>
      inspector(
        'Document changes',
        row('doc', 'Print brief.docx', 'Review based on version 2') +
          notice(
            'This review has expired. Version 3 contains newer edits.',
            'warn',
          ) +
          disclosure(
            'Previous proposal',
            p('Replace the original delivery date with Friday.'),
            true,
          ) +
          actions(
            b('Apply changes', ''),
            primary('Refresh review', 'edit-document', 'again'),
          ),
        'document',
      ),
    recording: () =>
      overlay(
        'Recorded audio',
        status('Recording stopped', 'good') +
          soundDemo() +
          note('18 seconds · Sample voice note. The microphone is off.') +
          actions(
            quiet('Discard', 'conversation'),
            b('Transcribe', 'transcribe', 'doc'),
            primary('Add recording', '!attach-audio', 'attach'),
          ),
        { back: 'add-menu' },
      ),
    transcribe: () =>
      inspector(
        'Transcribe audio',
        select(
          'Uploaded audio',
          ['Studio meeting.wav', 'Voice note.wav'],
          'mic',
        ) +
          row(
            'computer-small',
            'On-device transcription',
            'Sample audio · 18 seconds',
            status('Ready', 'good'),
          ) +
          textarea(
            'Transcript preview',
            'Ask Lumen whether they can include a recycled paper sample.',
          ) +
          note('Edit the preview before moving it into the composer.') +
          actions(
            quiet('Cancel', 'add-menu'),
            primary('Use text', '!insert-transcript', 'check'),
          ),
        'add-menu',
      ),
    speech: () =>
      inspector(
        'Read a reply',
        select(
          'Assistant reply',
          ['Quote comparison · 9:42 am', 'Project update · Yesterday'],
          'chat',
        ) +
          select('Voice', ['Local voice', 'System voice'], 'speaker') +
          box(
            p(
              'Both printers can deliver by Friday. Lumen saves RM 120 including delivery.',
            ),
          ) +
          soundDemo() +
          actions(
            link('Voice settings', 'voice-settings', 'sliders'),
            quiet('Done', 'conversation'),
          ),
        'conversation',
      ),
    'voice-sample': () =>
      paired(
        'Local voice preview',
        row(
          'computer-small',
          'On-device voice',
          'Sample model',
          status('Ready', 'good'),
        ) +
          soundDemo() +
          select(
            'Input device',
            ['System default', 'Studio microphone'],
            'mic',
          ) +
          actions(
            b('Check local model', '!check-service', 'pulse'),
            link('Review sample recording', 'recording', 'mic'),
          ),
      ),
    avatar: () =>
      settings(
        'profile',
        'Agent image',
        art('presence', 'Current agent image', 'preview-art') +
          section(
            'Available designs',
            segments('Avatar image', ['Presence', 'Memory', 'Layered pages']),
          ) +
          note(
            'The agent image is separate from the Anima wordmark. Use PNG, JPEG or WebP up to 5 MB.',
          ) +
          actions(
            quiet('Remove image', '!remove-avatar', 'trash'),
            primary('Save image', '!saved', 'check'),
          ),
      ),
    'settings-search': () =>
      overlay('Search settings', filter('Find a section') + linkSettings(), {
        type: 'command',
        back: 'profile',
        base: settings('profile', 'Profile', field('Name', 'anima')),
      }),
    'memory-links': () =>
      settings(
        'memory',
        'Where this memory was used',
        box(
          p('Use Malaysian ringgit for cost comparisons.') +
            actions(tag('Print notes'), tag('Preference')),
        ) +
          section(
            'Relationships',
            list(
              ['folder', 'Field guide', 'Related project', '', 'project'],
              ['user', 'Maya', 'Studio designer', '', 'memory-entities'],
            ),
          ) +
          section(
            'Used in',
            list(
              [
                'chat',
                'Compare printer quotes',
                'Today · 9:42 am',
                '',
                'conversation',
              ],
              [
                'chart',
                'Project report',
                'Friday · 4:00 pm',
                '',
                'project-report',
              ],
            ),
          ) +
          link('Edit memory', 'memory-edit', 'pencil'),
      ),
    'memory-health': () =>
      settings(
        'memory',
        'Memory search status',
        section(
          'Local checks',
          list(
            [
              'search',
              'Text search',
              '3 sample matches',
              status('Ready', 'good'),
            ],
            [
              'drive',
              'Saved index',
              'Last checked today at 9:38 am',
              status('Ready', 'good'),
            ],
            [
              'pulse',
              'Additional checks',
              'No local fixtures reported.',
              status('Idle'),
            ],
          ),
        ) +
          actions(
            b('Check again', '!check-service', 'again'),
            link('Search memories', 'memory', 'memory'),
          ),
      ),
    'desktop-alerts': () =>
      settings(
        'notifications',
        'Desktop notifications',
        toggle(
          'Notify me when I am elsewhere',
          'Show a short message when the app is in the background.',
          true,
        ) +
          section(
            'Preview',
            box(
              row(
                'bell',
                'A decision is waiting',
                'Field guide · Review the reply to Lumen',
              ) + link('Show test alert', 'reminder-toast', 'right'),
            ),
          ) +
          notice('System notification permissions stay unchanged.') +
          save(),
      ),
    'agent-tasks': () =>
      page(
        'Scout’s tasks',
        'Research helper · Field guide',
        section(
          'Add a task',
          field('New agent task', 'Confirm delivery charges', 'list'),
          actions(
            b('Add task', '!add-task', 'plus'),
            quiet('Run history', 'agent-runs', 'history'),
          ),
        ) +
          section(
            'Task list',
            list(
              [
                'clock',
                'Check paper weight',
                'Research request',
                status('Pending', 'warn'),
              ],
              [
                'search',
                'Compare quotes',
                '2 sources',
                status('In progress', 'accent'),
                'helpers',
              ],
              [
                'check',
                'Read project rules',
                'Today · 9:20 am',
                status('Done', 'good'),
              ],
            ),
          ),
      ),
    'agent-runs': () =>
      page(
        'Agent runs',
        'Scout · Studio',
        taskUser() +
          toggle(
            'Require approval before each attempt',
            'Wait for review before starting a new run.',
            true,
          ) +
          section(
            'Recent attempts',
            list(
              [
                'search',
                'Compare quotes',
                '9:42 am · 2 sources',
                status('Running', 'accent'),
                'helpers',
              ],
              [
                'check',
                'Check display copy',
                'Yesterday · 1 document',
                status('Done', 'good'),
                'helpers-done',
              ],
              [
                'alert',
                'Post Friday report',
                '18 Dec · Delivery failed',
                status('Review', 'warn'),
                'attempt',
              ],
            ),
          ) +
          actions(
            link('Task list', 'agent-tasks', 'list'),
            quiet('Assign work', 'assignment', 'plus'),
          ),
      ),
    'skill-test': () =>
      testPanel(
        'Compare answers',
        select('Saved example', [
          'Two print quotes',
          'One missing delivery fee',
        ]) +
          box(
            label('Prompt sent to both versions') +
              p('Which supplier has the lower total for 200 copies?'),
          ) +
          section('Version 1', p('Lumen Press has the lowest unit price.')) +
          section(
            'Draft 2',
            p(
              'Lumen costs RM 840 delivered, RM 120 below Paperfold. Both can deliver on Friday.',
            ),
          ) +
          actions(
            link('Compare instructions', 'skill-diff', 'doc'),
            quiet('Review checks', 'regression', 'pulse'),
          ),
      ),
    'test-baseline': () =>
      testPanel(
        'Task comparison',
        cols(
          select('Baseline', ['Saved skill · v1', 'Previous release']),
          select('Candidate', ['Draft 2', 'Current skill']),
        ) +
          table(
            ['Measure', 'Baseline', 'Candidate'],
            [
              ['Cases passed', '6 / 10', '8 / 10'],
              ['Delivery included', '4 / 10', '9 / 10'],
              ['Correct currency', '10 / 10', '10 / 10'],
            ],
            'Illustrative saved task results',
          ) +
          note('Example scores from a sample suite. No models were run.') +
          actions(
            link('Inspect a failed case', 'regression', 'pulse'),
            quiet('Compare answers', 'skill-test', 'doc'),
          ),
      ),
    'always-allow': () =>
      settings(
        'permissions',
        'Saved rules',
        section(
          'Allowed requests',
          list([
            'eye',
            'Read file',
            'Field guide / Quotes',
            b('Remove', '!remove-rule', '', 'danger'),
          ]),
        ) +
          section(
            'New rule',
            select('Tool', ['Read file', 'Write file'], 'tool'),
            select('Match by', ['Exact file', 'Folder']),
            field('Match value', 'Field guide/print/guide.pdf', 'doc'),
          ) +
          notice('Requests outside this rule still require review.') +
          actions(
            quiet('Cancel', 'permissions'),
            primary('Add rule', '!saved', 'check'),
          ),
      ),
  });
})();
