// Group, navigation glyph, and the example ID, label and guidance for each state.
const phScreenGroups = [
  [
    'Onboarding',
    'spark',
    [
      [
        'welcome',
        'Welcome',
        'Offer only new setup and reopening a saved workspace. Keep the original framed eyes.',
      ],
      [
        'workspace',
        'Choose a workspace',
        'Keep folder and access choices together. The order and defaults are illustrative.',
      ],
      [
        'model',
        'Choose a model',
        'Pick a local model, an account or a provider key.',
      ],
      [
        'open',
        'Open workspace',
        'Show the saved model and assistant before resuming.',
      ],
      [
        'open-missing',
        'Folder unavailable',
        'Keep the original path visible and let the user select another folder.',
      ],
      [
        'open-other',
        'No saved setup',
        'Explain why the selected folder cannot resume a workspace.',
      ],
      [
        'reconnect',
        'Reconnect',
        'Restore the existing model connection without replacing the workspace.',
      ],
      [
        'workspace-failed',
        'Could not save',
        'Keep every choice when a folder cannot be written.',
      ],
      [
        'creating',
        'Creating workspace',
        'Distinguish completed checks from the current step.',
      ],
      [
        'personal',
        'Personalize later',
        'Offer names, personality and local memory as optional preferences after setup.',
      ],
      [
        'voice-check',
        'Voice check',
        'Test input and output as an optional step, with a way to continue silently.',
      ],
      [
        'memory-link',
        'Shared memory',
        'Make local and shared memory scopes explicit before linking.',
      ],
      [
        'access-gate',
        'Owner access',
        'Explain why the console needs owner access without asking for real credentials in this preview.',
      ],
      [
        'workspace-switch',
        'Change folder',
        'Compare the current workspace and the selected destination before confirming.',
      ],
      [
        'occupied',
        'Already set up',
        'Use the existing workspace rather than overwriting its settings.',
      ],
      [
        'account-cancel',
        'Sign-in canceled',
        'Keep the account option available for another attempt.',
      ],
      [
        'folder-changed',
        'Folder changed',
        'Check the folder again if its contents changed while setting up.',
      ],
      [
        'approval-failed',
        'Permission not saved',
        'Show what succeeded and ask again before any changes.',
      ],
      [
        'choose-assistant',
        'Several assistants',
        'Let the owner choose an existing assistant in the same folder.',
      ],
      [
        'resume-failed',
        'Could not resume',
        'Keep the original chat intact and offer to retry.',
      ],
    ],
  ],
  [
    'Model setup',
    'chip',
    [
      [
        'key',
        'Enter a sample key',
        'Make provider, visibility and validation clear. Use only the built-in sample.',
      ],
      [
        'key-check',
        'Checking a key',
        'Preserve the masked value and prevent duplicate checks.',
      ],
      [
        'key-ready',
        'Key accepted',
        'Confirm the provider and allow a specific model choice.',
      ],
      [
        'key-rejected',
        'Key rejected',
        'Give a nearby recovery action without echoing a credential.',
      ],
      [
        'account-wait',
        'Browser sign-in',
        'Show the waiting state and a way to cancel or try again.',
      ],
      [
        'account-ready',
        'Account connected',
        'Show the account and selected model after authorization.',
      ],
      [
        'local-found',
        'Local model found',
        'Show the server and detected models separately.',
      ],
      [
        'local-empty',
        'No local model',
        'Explain how to recover when no service is running.',
      ],
      [
        'providers',
        'All providers',
        'Expand the provider list while keeping the selected option visible.',
      ],
      [
        'compatible',
        'Custom provider',
        'Show a custom endpoint, model ID and a masked key as one connection.',
      ],
      [
        'model-picker',
        'Model comparison',
        'Give each model a short tradeoff in plain language.',
      ],
      [
        'model-advanced',
        'Advanced model options',
        'Keep host and sampling settings behind a disclosure.',
      ],
      [
        'local-host',
        'Custom local server',
        'Support local and network model endpoints with a connection check.',
      ],
    ],
  ],
  [
    'Conversation',
    'chat',
    [
      [
        'conversation',
        'Compare quotes',
        'Your question is the heading and the answer is softer. Results sit on lines you can open.',
      ],
      [
        'morning',
        'Coming back',
        'Earlier days and finished questions fold to one line. Only work Anima did on its own carries the orb.',
      ],
      [
        'letter',
        'Open a result',
        'Open a file beside the chat and close it without losing your place.',
      ],
      [
        'chat',
        'First chat',
        'Give the empty composer one clear starting point. The portrait stays in onboarding.',
      ],
      [
        'today',
        'Today',
        'Show what needs attention first, then a short list of recent work.',
      ],
      [
        'history',
        'Resume a chat',
        'Restore the previous exchange and its project context without repeating setup.',
      ],
      [
        'rich',
        'Rich answer',
        'Read an equation, highlighted code and a diagram with its original source.',
      ],
      [
        'diagram',
        'Expanded diagram',
        'Zoom in on the print workflow, fit it to the window or save the sample as a PNG.',
      ],
      [
        'thinking',
        'Working',
        'Name the current step, preserve Stop and let the user queue a follow-up.',
      ],
      [
        'queued',
        'Follow-up queued',
        'Show a waiting draft separately from accepted messages.',
      ],
      [
        'question',
        'Waiting for an answer',
        'Keep a clarification at the tail of the transcript with one clear way to answer.',
      ],
      [
        'offline',
        'Offline draft',
        'Keep unsent text and attachment names visible while the connection recovers.',
      ],
      [
        'model-error',
        'Model unavailable',
        'Keep the draft and provide a model change or retry.',
      ],
      [
        'compacted',
        'Earlier messages',
        'Show a summary boundary and let the reader see what was kept.',
      ],
      [
        'resume',
        'After a restart',
        'Separate what already finished from what can safely resume.',
      ],
      [
        'group',
        'Group conversation',
        'Name the channel and sender so the destination is clear.',
      ],
      [
        'quiet',
        'Quiet conversation',
        'Reduce activity indicators while keeping important changes visible.',
      ],
      [
        'plain',
        'Plain conversation',
        'Use a text-only header and keep the reading area free of decoration.',
      ],
      [
        'message-actions',
        'Message actions',
        'Open controls for one message without leaving the thread.',
      ],
      [
        'side-question',
        'Side question',
        'Keep a question about the current snapshot separate from the running task.',
      ],
      [
        'context',
        'Conversation context',
        'Attach the summary to its source messages and expose the context estimate.',
      ],
      [
        'tool-readiness',
        'Chat tool availability',
        'Explain why a tool is available, restricted or temporarily unknown.',
      ],
      [
        'look-change',
        'Look changed',
        'Offer a single way to undo a change made from chat.',
      ],
      [
        'calendar-action',
        'Calendar event',
        'Show the proposed date, time zone and account before creating an event.',
      ],
      [
        'steer',
        'Guide a running task',
        'Distinguish steering the current response from queuing the next message.',
      ],
      [
        'nudge',
        'Later suggestion',
        'Make a follow-up optional and easy to dismiss.',
      ],
    ],
  ],
  [
    'Menus & sharing',
    'history',
    [
      [
        'recent',
        'Recent chats',
        'Search previous chats, switch projects or return to the current thread.',
      ],
      [
        'search',
        'Search conversations',
        'Search across titles, snippets and the selected project.',
      ],
      [
        'commands',
        'Command menu',
        'Group destinations and actions with keyboard hints and a filter.',
      ],
      [
        'add-menu',
        'Add menu',
        'Group files, project references and voice under the composer’s plus button.',
      ],
      [
        'mode',
        'Mode & model',
        'Keep the response mode, model and thinking level in the composer menu.',
      ],
      [
        'slash',
        'Slash commands',
        'Filter available commands without losing the current message.',
      ],
      [
        'agent-menu',
        'Anima menu',
        'Reach chats, projects, waiting requests, settings and other agents from one place.',
      ],
      [
        'import',
        'Import conversation',
        'Preview the source and title before bringing a thread into the workspace.',
      ],
      [
        'share',
        'Share conversation',
        'State who can read the conversation and whether future messages are included.',
      ],
      [
        'shared',
        'Shared conversation',
        'Identify the viewer and keep the transcript read-only without private workspace navigation.',
      ],
      [
        'export',
        'Export chat',
        'Pick a file format and choose whether to include tool details.',
      ],
      [
        'move',
        'Move to project',
        'Choose a new home for a thread and preview its context change.',
      ],
      [
        'session-actions',
        'Conversation options',
        'Keep rename, move, export and deletion together with the selected chat.',
      ],
      [
        'rename',
        'Rename conversation',
        'Show the current title in an editable field.',
      ],
      [
        'delete-chat',
        'Delete conversation',
        'Name the affected conversation and offer a safe way back.',
      ],
      [
        'deleted',
        'Conversation removed',
        'Provide a return to the main chat after a saved session disappears.',
      ],
      [
        'branch',
        'Branch or revise',
        'Explain which messages a new branch includes and what retry restores.',
      ],
      [
        'import-picker',
        'Import history',
        'Select a local conversation source before reviewing the import.',
      ],
      [
        'viewers',
        'Manage viewers',
        'Name each viewer and show whether their access is still active.',
      ],
      [
        'viewer-entry',
        'Viewer sign-in',
        'Separate the share link from viewer access. Use inert samples only.',
      ],
    ],
  ],
  [
    'Review & recovery',
    'secure',
    [
      [
        'inbox',
        'Needs you',
        'Bring open decisions together. Leave completed requests in a second view.',
      ],
      [
        'done',
        'Done today',
        'Show the outcome, time and original thread for each resolved item.',
      ],
      [
        'plan',
        'Plan before acting',
        'Separate proposed steps from actions already taken.',
      ],
      [
        'executing',
        'Working through a plan',
        'Differentiate finished, running and upcoming steps.',
      ],
      [
        'approval',
        'One-time approval',
        'Show the full request, scope and alternatives before a decision.',
      ],
      [
        'mail-review',
        'Review a draft',
        'Show the whole email inside the message box. Send it, leave it, or say what to change.',
      ],
      [
        'mail-sent',
        'Email sent',
        'Replace the request with one line that opens what was sent.',
      ],
      [
        'mail-open',
        'Read the sent email',
        'Show exactly what went out, with the chat still in view.',
      ],
      [
        'receipt',
        'Receipt & undo',
        'Show what changed and provide a reversible action when available.',
      ],
      [
        'undo',
        'Change reversed',
        'Tie confirmation to the affected item and preserve the history.',
      ],
      [
        'work-details',
        'Work details',
        'Disclose individual tool steps and their results on demand.',
      ],
      [
        'browser',
        'Browser task',
        'Keep the destination and available stop controls visible.',
      ],
      [
        'app-action',
        'Connected app',
        'Show which account and service a proposed action uses.',
      ],
      [
        'coding-ask',
        'Coding approval',
        'Show the working folder and exact proposed change before allowing it.',
      ],
      [
        'recovery',
        'Recover a run',
        'Review evidence and completed actions before choosing a recovery step.',
      ],
      [
        'outcome',
        'Check the outcome',
        'Pair the result with evidence, open checks and a next action.',
      ],
      [
        'opinion',
        'Second opinion',
        'Keep a second model’s recommendation separate from the original answer.',
      ],
      [
        'plan-edit',
        'Revise the plan',
        'Edit a single part of the proposal before work starts.',
      ],
      [
        'access-rule',
        'Longer access',
        'Show the tool, match criterion and duration before granting repeat access.',
      ],
      [
        'coding-session',
        'Coding session',
        'Keep the coding plan, progress and pending command visible together.',
      ],
      [
        'websites',
        'Websites & sign-in',
        'Keep allowed sites and the identity used for sign-in explicit.',
      ],
      [
        'browser-policy',
        'Browser policy',
        'Show browser limits before the next message starts work.',
      ],
      [
        'quote-changed',
        'Outdated quote',
        'Withdraw a draft when a source no longer matches the reviewed quote.',
      ],
      [
        'result-evidence',
        'Evidence review',
        'Check what changed and which acceptance criteria are still open.',
      ],
    ],
  ],
  [
    'Projects & sources',
    'folder',
    [
      [
        'projects',
        'Projects',
        'Use the original emblems to distinguish projects. Preserve the last activity and search.',
      ],
      [
        'new-project',
        'Create a project',
        'Name the project and choose its workspace before adding sources.',
      ],
      [
        'project',
        'Project home',
        'Keep conversations, knowledge and linked files under the same project.',
      ],
      [
        'project-empty',
        'Empty project',
        'Provide one starting action and a way to add context.',
      ],
      [
        'knowledge',
        'Knowledge sources',
        'Show sources, sync status and whether each is available in chat.',
      ],
      [
        'source-picker',
        'Choose a source',
        'Select documents and folders and review the count before adding.',
      ],
      [
        'connected-source',
        'Cloud sources',
        'Filter connected files by account and review access before adding.',
      ],
      [
        'folder-grant',
        'Folder grant',
        'Show the exact folder, permissions and limits for a project.',
      ],
      [
        'citation',
        'Source citation',
        'Link a quoted passage to its file and page.',
      ],
      [
        'chat-scope',
        'Chat context',
        'Choose which sources this chat can use without changing the project.',
      ],
      [
        'project-report',
        'Project report',
        'Combine the latest decision, supporting files and unresolved items.',
      ],
      [
        'project-members',
        'Project members',
        'Review who can work in a project and which agent is active.',
      ],
      [
        'knowledge-results',
        'Search knowledge',
        'Show matching passages, source locations and citations.',
      ],
      [
        'source-types',
        'Choose source type',
        'Explain what will be shared before selecting a file, chat or workflow.',
      ],
    ],
  ],
  [
    'Files & results',
    'doc',
    [
      [
        'files',
        'Workspace files',
        'Make the active folder, file types and allowed actions clear.',
      ],
      [
        'attachments',
        'Message attachments',
        'Separate attached files from the draft. Allow individual removal.',
      ],
      [
        'file-progress',
        'Upload progress',
        'Show completed, active and failed items independently.',
      ],
      [
        'file-rule',
        'File access denied',
        'Explain why a file is blocked and provide an allowed next step.',
      ],
      [
        'file-preview',
        'Artifact preview',
        'Display the file name, provenance, preview and download action together.',
      ],
      [
        'pdf',
        'PDF page',
        'Retain the selected page while moving between the citation and the source.',
      ],
      [
        'document',
        'Office document',
        'Show document structure and identify the version being previewed.',
      ],
      [
        'edit-document',
        'Review an edit',
        'Compare current and proposed wording before applying a change.',
      ],
      [
        'images',
        'Image gallery',
        'Keep generated images together with their source task and review status.',
      ],
      [
        'image-review',
        'Image approval',
        'Show the selected output and the requested destination.',
      ],
      [
        'image-preview',
        'Image detail',
        'Show the full asset and its dimensions before saving.',
      ],
      [
        'results',
        'Chat results',
        'Keep reusable results separate from transient chat activity.',
      ],
      [
        'tracker',
        'Tracker',
        'Make editable status and ownership clear in a compact table.',
      ],
      [
        'edit-result',
        'Edit a result',
        'Edit a single result in context with explicit save and cancel actions.',
      ],
      [
        'artifact',
        'Split preview',
        'Inspect a saved result beside the chat. Stack the panels at phone width.',
      ],
      [
        'saved-output',
        'Full tool result',
        'Open longer tool output independently from a shortened message.',
      ],
      [
        'edit-conflict',
        'Unsaved edits',
        'Keep local edits visible when the saved version changes.',
      ],
      [
        'image-versions',
        'Image versions',
        'Review the prompt and step between saved versions of an image.',
      ],
      [
        'review-expired',
        'Expired review',
        'Prevent applying an obsolete document edit and offer a fresh review.',
      ],
    ],
  ],
  [
    'Voice & presence',
    'mic',
    [
      [
        'live-call',
        'Anima Live',
        'Try the in-call controls with a sample camera or screen. The microphone, camera and screen capture stay off.',
      ],
      [
        'voice',
        'Listening',
        'Talk inside the message box with the chat in view. Dots move only while Anima listens.',
      ],
      [
        'speaking',
        'Speaking',
        'Keep the spoken text readable and expose pause and stop.',
      ],
      [
        'voice-approval',
        'Spoken request',
        'Repeat the transcribed action and request confirmation before proceeding.',
      ],
      [
        'voice-blocked',
        'Microphone unavailable',
        'Keep typing available and distinguish missing access from missing hardware.',
      ],
      [
        'voice-settings',
        'Voice settings',
        'Preview Ming, try a sample Kokoro download or choose a browser voice. Playback is silent.',
      ],
      [
        'transcript',
        'Transcript notes',
        'Keep the recorded words distinct from editable meeting notes.',
      ],
      [
        'orb',
        'Presence style',
        'Preview the original orb at rest. Keep the portrait outside chat.',
      ],
      [
        'recording',
        'Recorded audio',
        'Let the owner review a short recording before attaching it.',
      ],
      [
        'transcribe',
        'Transcribe audio',
        'Choose the uploaded file and review the transcript before inserting text.',
      ],
      [
        'speech',
        'Read a reply',
        'Choose an assistant response, voice and playback method.',
      ],
      [
        'voice-sample',
        'Local voice sample',
        'Distinguish a local voice check from an actual microphone recording.',
      ],
    ],
  ],
  [
    'Profile & memory',
    'user',
    [
      [
        'profile',
        'Profile',
        'Show whose name, description and voice are being edited.',
      ],
      [
        'appearance',
        'Appearance',
        'Choose reading density, text size, motion and how math, diagrams and code appear in replies.',
      ],
      [
        'notifications',
        'Notifications',
        'Distinguish task alerts, reminders and quiet hours.',
      ],
      [
        'memory',
        'Saved memories',
        'Filter saved preferences and open an item for review.',
      ],
      [
        'memory-search',
        'Search & filters',
        'Separate an empty result from a failed search and let the user clear filters.',
      ],
      [
        'memory-facts',
        'Facts',
        'Keep sources and confidence alongside each fact.',
      ],
      [
        'memory-entities',
        'People & entities',
        'Group facts by a named person, place or project.',
      ],
      [
        'core-memory',
        'Core memory',
        'Show the context budget and let users review what is always present.',
      ],
      [
        'memory-edit',
        'Edit memory',
        'Identify the source of a memory and make deletion a separate decision.',
      ],
      [
        'memory-save',
        'Save a memory',
        'Confirm the text and destination before saving.',
      ],
      [
        'memory-export',
        'Export memory',
        'Choose a format and scope before preparing an export.',
      ],
      [
        'workspace-context',
        'Workspace context',
        'Show exactly which local instructions and context files will be read.',
      ],
      [
        'garden',
        'Shared publications',
        'Identify the source, visibility and status of each shared item.',
      ],
      [
        'avatar',
        'Agent image',
        'Preview, replace or remove the selected agent image.',
      ],
      [
        'settings-search',
        'Search settings',
        'Find a setting by name and open the correct destination.',
      ],
      [
        'memory-links',
        'Memory relationships',
        'Review related facts and where a memory was used.',
      ],
      [
        'memory-health',
        'Memory search status',
        'Explain which search methods are available and when the last check ran.',
      ],
      [
        'desktop-alerts',
        'Desktop alerts',
        'Show the current notification state and preview the alert in place.',
      ],
    ],
  ],
  [
    'Agents & learning',
    'agents',
    [
      [
        'agents',
        'Agents',
        'Distinguish the main agent from helpers and show each role.',
      ],
      [
        'create-agent',
        'Create agent',
        'Name the role, describe the task and limit access to the right workspace.',
      ],
      [
        'coder',
        'Coding agent',
        'Show project scope, coding model and approval limits together.',
      ],
      [
        'first-helper',
        'First helper chat',
        'Introduce an agent’s role and scope before the first message.',
      ],
      [
        'helper-profile',
        'Helper profile',
        'Keep the selected helper visible while editing its role and files.',
      ],
      [
        'helper-switch',
        'Change settings agent',
        'Change which agent owns the settings being viewed.',
      ],
      [
        'helper-files',
        'Agent files',
        'Review files available to the selected helper.',
      ],
      [
        'helpers',
        'Helpers running',
        'Show the assigned task, owner and current progress for each helper.',
      ],
      [
        'exchange',
        'Agent exchange',
        'Show who delegated a task and what evidence came back.',
      ],
      [
        'helpers-done',
        'Helpers finished',
        'Summarize completed work and link to each result.',
      ],
      [
        'skills',
        'Skills',
        'Separate enabled skills, available skills and drafts.',
      ],
      [
        'skill-draft',
        'New skill draft',
        'Review a learned skill before allowing it to run.',
      ],
      [
        'skill-editor',
        'Skill editor',
        'Edit instructions and inspect supporting files together.',
      ],
      [
        'skill-diff',
        'Compare versions',
        'Show how proposed instructions differ from the current skill.',
      ],
      [
        'learning',
        'Learning review',
        'Review what worked, what changed and why it matters.',
      ],
      [
        'draft-form',
        'Create a skill',
        'Turn a reviewed task into reusable instructions.',
      ],
      [
        'regression',
        'Task checks',
        'Record an expected result and inspect a failed repeat run.',
      ],
      [
        'agent-tasks',
        'Agent tasks',
        'Assign a new item and distinguish pending, active and completed work.',
      ],
      [
        'agent-runs',
        'Agent runs',
        'Review recent attempts and who can start another run.',
      ],
      [
        'skill-test',
        'Skill comparison',
        'Review the same prompt against two saved skill versions.',
      ],
      [
        'test-baseline',
        'Test baseline',
        'Compare task scores and keep the baseline identity visible.',
      ],
    ],
  ],
  [
    'Personality & access',
    'secure',
    [
      [
        'quiet-mode',
        'Quiet',
        'Show how the quiet style changes confirmations and updates.',
      ],
      [
        'balanced',
        'Balanced',
        'Give a representative response and let the user compare styles.',
      ],
      [
        'driven',
        'Driven',
        'Distinguish initiative from permission to make a change.',
      ],
      [
        'personality',
        'Advanced personality',
        'Preview tone, detail and initiative independently.',
      ],
      [
        'soul',
        'Edit SOUL.md',
        'Let the owner compare and edit the active personality instructions.',
      ],
      [
        'permissions',
        'Permissions',
        'Name the agent, workspace and scope of each permission.',
      ],
      [
        'read-access',
        'Look only',
        'Explain what reading allows and what still asks for approval.',
      ],
      [
        'edit-access',
        'Edit files',
        'Show folder restrictions and separate overwrite permissions.',
      ],
      [
        'run-access',
        'Run commands',
        'Separate command review from normal file access.',
      ],
      [
        'browser-access',
        'Browser control',
        'Distinguish reading pages from interaction and form submission.',
      ],
      [
        'web-access',
        'Sites & web search',
        'Show site restrictions separately from web search.',
      ],
      [
        'coding-access',
        'Coding apps',
        'Show which coding tools are connected and their scope.',
      ],
      [
        'autonomy',
        'Autonomy',
        'Separate unattended work from one-time approvals and hard limits.',
      ],
      [
        'always-allow',
        'Saved rules',
        'Review individual permissions and add a narrowly scoped rule.',
      ],
    ],
  ],
  [
    'Models & connections',
    'plug',
    [
      [
        'models',
        'Model settings',
        'Show the model list, provider status, usage limits and routing options.',
      ],
      [
        'model-keys',
        'Provider keys',
        'Identify the provider and show only a masked sample.',
      ],
      [
        'fallbacks',
        'Fallback models',
        'Show priority and the conditions for switching models.',
      ],
      [
        'delegation',
        'Delegation',
        'Choose which model handles background work and helper requests.',
      ],
      [
        'connections',
        'Connections',
        'Organize installed accounts and available services by status.',
      ],
      [
        'accounts',
        'Connected accounts',
        'Keep account identity, connection health and granted scope together.',
      ],
      [
        'account-rule',
        'Account rule',
        'Review what can be read, drafted or sent for a specific account.',
      ],
      [
        'search-sources',
        'Search sources',
        'Choose which accounts are included in connected search.',
      ],
      [
        'email',
        'Email setup',
        'Display incoming and outgoing settings with a separate check step.',
      ],
      [
        'oauth',
        'Account authorization',
        'Preview requested scopes before opening the provider.',
      ],
      [
        'google',
        'Google Drive',
        'Choose connected folders and review sync status.',
      ],
      [
        'microsoft',
        'Microsoft files',
        'Keep account identity and selected libraries visible.',
      ],
      [
        'telegram',
        'Telegram pairing',
        'Separate the private pairing step from allowed chats.',
      ],
      [
        'discord',
        'Discord channels',
        'Make server and allowed channel choices visible.',
      ],
      [
        'tools',
        'Tools',
        'Group built-in tools by purpose and show connected servers.',
      ],
      [
        'mcp',
        'Connect MCP server',
        'Show endpoint, authorization and connection test together.',
      ],
      [
        'mcp-account',
        'MCP account',
        'Inspect granted access and handle expired authorization.',
      ],
      [
        'bundle',
        'Review bundle',
        'Disclose included tools, permissions and proposed changes.',
      ],
      [
        'helper-routes',
        'Helper routing',
        'Pair each helper role with a model, fallback and limit.',
      ],
      [
        'service-inbox',
        'Connected inbox',
        'Separate incoming messages from drafts that stay local.',
      ],
      [
        'mail-replies',
        'Reply rules',
        'Keep automatic replies off until the allowed senders have been reviewed.',
      ],
      [
        'delivery-review',
        'Uncertain delivery',
        'Inspect a queued message before deciding whether to retry.',
      ],
      [
        'service-setup',
        'Provider configuration',
        'Show required account setup and the consent step without collecting secrets.',
      ],
      [
        'mcp-local',
        'Local tool server',
        'Separate process arguments from the network transport form.',
      ],
      [
        'account-workflow',
        'Account workflows',
        'Preview the source filter and workflow bound to an account.',
      ],
    ],
  ],
  [
    'Work & schedules',
    'workflow',
    [
      [
        'work',
        'Work',
        'Bring active jobs, goals and recent outcomes together.',
      ],
      [
        'goals',
        'Goals',
        'Show the goal, current milestone and remaining steps.',
      ],
      [
        'workflows',
        'Workflows',
        'List reusable workflows with their status and latest attempt.',
      ],
      [
        'templates',
        'Workflow templates',
        'Start from a specific task and preview its steps.',
      ],
      [
        'attempt',
        'Attempt details',
        'Inspect one workflow run, its inputs and the first failure.',
      ],
      [
        'automations',
        'Automations',
        'Separate scheduled, paused and failed automations.',
      ],
      [
        'automation-edit',
        'Edit automation',
        'Define a task, schedule, time zone and delivery location.',
      ],
      [
        'automation-history',
        'Run history',
        'Show execution times and delivery outcomes independently.',
      ],
      [
        'automation-chat',
        'Scheduled in chat',
        'Confirm the schedule and destination in the conversation.',
      ],
      [
        'reminder',
        'Set a reminder',
        'Show the interpreted time and allow a correction.',
      ],
      [
        'due',
        'Reminder due',
        'Allow completion and snooze where the reminder arrives.',
      ],
      [
        'reminder-toast',
        'Reminder elsewhere',
        'Surface a reminder without replacing the current screen.',
      ],
      [
        'reminder-history',
        'Find a reminder',
        'Trace creation, delivery and dismissal from the same task.',
      ],
      [
        'weekly',
        'Weekly report',
        'Summarize completed work, open decisions and next steps.',
      ],
      [
        'report-toast',
        'Report posted',
        'Link a brief notification back to its full report.',
      ],
      [
        'assignment',
        'New assignment',
        'Give a task an owner, goal and expected result.',
      ],
      [
        'queue',
        'Operations queue',
        'Filter the queue by agent and status, then inspect an assignment.',
      ],
      [
        'new-goal',
        'Create a goal',
        'Explain the outcome and link work that contributes to it.',
      ],
      [
        'event-trigger',
        'Event trigger',
        'Separate file events from recurring schedules and show active hours.',
      ],
      [
        'schedule-review',
        'Schedule preview',
        'Make recurrence, next runs, time zone and destination readable before saving.',
      ],
      [
        'automation-actions',
        'Manage automation',
        'Keep pause, run now and removal alongside the schedule they affect.',
      ],
      [
        'weekly-detail',
        'Weekly activity',
        'Combine outcomes, exceptions, spending and memory changes in one report.',
      ],
    ],
  ],
  [
    'System',
    'pulse',
    [
      [
        'runtime',
        'Runtime',
        'Show background services and which local runtime owns the workspace.',
      ],
      [
        'usage',
        'Usage',
        'Compare activity over time with an accessible data table.',
      ],
      [
        'diagnostics',
        'Diagnostics',
        'Pair a failed check with a short recovery path.',
      ],
      [
        'logs',
        'Logs',
        'Filter by severity while keeping timestamps and event sources readable.',
      ],
      [
        'boot',
        'Starting the console',
        'Show a quiet skeleton while restoring the last workspace.',
      ],
      [
        'unavailable',
        'Connection lost',
        'Preserve the workspace and provide a retry path.',
      ],
      [
        'empty',
        'No results',
        'Offer a reset action that keeps the current page and search context.',
      ],
      [
        'desktop',
        'Desktop app',
        'Group version, login behavior, workspace location and lifecycle controls.',
      ],
      [
        'update-ready',
        'Update ready',
        'Defer a desktop update for a day or let the active task finish before a simulated restart.',
      ],
      [
        'restart',
        'Restart confirmation',
        'Show the active work that could be interrupted before restarting.',
      ],
      [
        'budget',
        'Usage & limits',
        'Show cost, tokens, breakdown and a monthly limit with a sample CSV export.',
      ],
      [
        'session-warning',
        'Session warning',
        'Show an owner-session warning without losing the current conversation.',
      ],
    ],
  ],
  [
    'Brand applications',
    'spark',
    [
      [
        'landing',
        'Product page',
        'Use the wordmark and original framed detail on a product page. This is a design study.',
      ],
      [
        'demo',
        'Product demo',
        'Let the conversation demonstrate the product without decorative chrome.',
      ],
      [
        'banner',
        'README banner',
        'Keep the wordmark legible even at a narrow width.',
      ],
    ],
  ],
];

// Neighboring designs include errors and alternatives that do not have product buttons.
const phRelated = [
  [
    'New workspace',
    [
      'welcome',
      'workspace',
      'model',
      'creating',
      'chat',
      'personal',
      'voice-check',
      'memory-link',
    ],
  ],
  [
    'Saved workspace',
    [
      'welcome',
      'open',
      'open-missing',
      'open-other',
      'reconnect',
      'choose-assistant',
      'history',
      'resume-failed',
    ],
  ],
  [
    'Folder recovery',
    [
      'workspace',
      'occupied',
      'folder-changed',
      'workspace-failed',
      'approval-failed',
      'workspace-switch',
    ],
  ],
  [
    'Sign in',
    [
      'model',
      'account-wait',
      'account-ready',
      'account-cancel',
      'compatible',
      'account-rule',
    ],
  ],
  [
    'Local models',
    ['model', 'local-found', 'local-empty', 'local-host', 'model-advanced'],
  ],
  [
    'Provider keys',
    [
      'model',
      'key',
      'key-check',
      'key-ready',
      'key-rejected',
      'providers',
      'model-picker',
    ],
  ],
  [
    'Chat layouts',
    [
      'chat',
      'conversation',
      'morning',
      'letter',
      'rich',
      'diagram',
      'plain',
      'quiet',
      'group',
      'today',
    ],
  ],
  [
    'Chat states',
    [
      'conversation',
      'thinking',
      'queued',
      'steer',
      'side-question',
      'offline',
      'model-error',
    ],
  ],
  [
    'Chat history',
    [
      'history',
      'recent',
      'compacted',
      'context',
      'resume',
      'import-picker',
      'import',
      'branch',
    ],
  ],
  [
    'Quick actions',
    [
      'add-menu',
      'commands',
      'slash',
      'mode',
      'tool-readiness',
      'agent-menu',
      'message-actions',
    ],
  ],
  [
    'Sign-in and recovery',
    ['offline', 'unavailable', 'access-gate', 'session-warning', 'boot'],
  ],
  [
    'Search and organize',
    [
      'recent',
      'search',
      'empty',
      'session-actions',
      'move',
      'rename',
      'delete-chat',
      'deleted',
    ],
  ],
  [
    'Share and export',
    ['session-actions', 'share', 'viewer-entry', 'shared', 'viewers', 'export'],
  ],
  [
    'Working with tools',
    [
      'work-details',
      'tool-readiness',
      'saved-output',
      'app-action',
      'calendar-action',
      'browser-policy',
      'coding-session',
    ],
  ],
  [
    'Review requests',
    [
      'inbox',
      'question',
      'approval',
      'access-rule',
      'mail-review',
      'mail-sent',
      'mail-open',
      'quote-changed',
      'done',
    ],
  ],
  ['Plans', ['plan', 'plan-edit', 'executing', 'work-details', 'recovery']],
  [
    'Review results',
    ['outcome', 'result-evidence', 'opinion', 'receipt', 'undo', 'recovery'],
  ],
  [
    'Browser access',
    ['browser', 'browser-policy', 'websites', 'browser-access', 'web-access'],
  ],
  [
    'Coding tools',
    ['coding-ask', 'coding-session', 'coder', 'coding-access', 'run-access'],
  ],
  [
    'Projects',
    [
      'projects',
      'new-project',
      'project',
      'project-members',
      'project-empty',
      'project-report',
    ],
  ],
  [
    'Knowledge',
    [
      'project',
      'knowledge',
      'knowledge-results',
      'citation',
      'source-types',
      'chat-scope',
    ],
  ],
  [
    'Sources',
    [
      'source-picker',
      'source-types',
      'connected-source',
      'folder-grant',
      'file-rule',
    ],
  ],
  [
    'Attachments',
    [
      'attachments',
      'file-progress',
      'file-rule',
      'file-preview',
      'files',
      'saved-output',
    ],
  ],
  [
    'Preview files',
    [
      'files',
      'artifact',
      'file-preview',
      'pdf',
      'document',
      'edit-document',
      'review-expired',
    ],
  ],
  [
    'Saved results',
    [
      'artifact',
      'results',
      'tracker',
      'edit-result',
      'edit-conflict',
      'project-report',
    ],
  ],
  [
    'Artwork review',
    ['images', 'image-preview', 'image-versions', 'image-review'],
  ],
  [
    'Voice input',
    [
      'live-call',
      'voice',
      'recording',
      'transcribe',
      'transcript',
      'voice-approval',
      'voice-blocked',
    ],
  ],
  [
    'Voice output',
    ['speaking', 'speech', 'voice-settings', 'voice-sample', 'voice-check'],
  ],
  [
    'Account details',
    ['profile', 'avatar', 'helper-profile', 'helper-switch', 'settings-search'],
  ],
  ['Appearance', ['appearance', 'orb', 'look-change', 'avatar']],
  [
    'Alerts',
    ['notifications', 'desktop-alerts', 'reminder-toast', 'report-toast'],
  ],
  [
    'Memory search',
    [
      'memory',
      'memory-search',
      'memory-health',
      'memory-facts',
      'memory-entities',
      'memory-links',
    ],
  ],
  [
    'Memory settings',
    [
      'memory',
      'memory-edit',
      'memory-save',
      'memory-export',
      'core-memory',
      'workspace-context',
      'garden',
    ],
  ],
  [
    'Agent setup',
    [
      'agents',
      'create-agent',
      'first-helper',
      'helper-profile',
      'helper-files',
    ],
  ],
  [
    'Team activity',
    ['agent-tasks', 'agent-runs', 'helpers', 'exchange', 'helpers-done'],
  ],
  [
    'Skills',
    [
      'skills',
      'skill-draft',
      'learning',
      'draft-form',
      'skill-editor',
      'skill-diff',
    ],
  ],
  [
    'Skill evaluation',
    ['skill-diff', 'skill-test', 'test-baseline', 'regression'],
  ],
  [
    'Personality',
    ['profile', 'quiet-mode', 'balanced', 'driven', 'personality', 'soul'],
  ],
  [
    'Permissions',
    [
      'permissions',
      'read-access',
      'edit-access',
      'run-access',
      'always-allow',
      'autonomy',
    ],
  ],
  [
    'Model routing',
    ['models', 'delegation', 'helper-routes', 'fallbacks', 'model-keys'],
  ],
  [
    'Connected services',
    [
      'connections',
      'accounts',
      'account-rule',
      'account-workflow',
      'search-sources',
      'connected-source',
    ],
  ],
  [
    'Mail',
    [
      'email',
      'service-inbox',
      'mail-replies',
      'mail-review',
      'delivery-review',
    ],
  ],
  [
    'Authorization',
    ['connections', 'oauth', 'service-setup', 'google', 'microsoft'],
  ],
  [
    'Messaging',
    ['connections', 'telegram', 'discord', 'delivery-review', 'group'],
  ],
  ['Tools', ['tools', 'mcp', 'mcp-local', 'mcp-account', 'bundle']],
  ['Work', ['work', 'queue', 'assignment', 'goals', 'new-goal', 'workflows']],
  ['Workflows', ['workflows', 'templates', 'attempt', 'automation-history']],
  [
    'Schedules',
    [
      'automations',
      'automation-edit',
      'schedule-review',
      'event-trigger',
      'automation-actions',
      'automation-chat',
    ],
  ],
  [
    'Reminders',
    ['reminder', 'due', 'nudge', 'reminder-toast', 'reminder-history'],
  ],
  [
    'Weekly review',
    ['weekly', 'weekly-detail', 'report-toast', 'automation-chat', 'budget'],
  ],
  [
    'System',
    [
      'runtime',
      'desktop',
      'update-ready',
      'restart',
      'boot',
      'unavailable',
      'diagnostics',
      'logs',
    ],
  ],
  ['Consumption', ['usage', 'budget', 'weekly-detail']],
  ['Brand studies', ['landing', 'demo', 'banner']],
];
