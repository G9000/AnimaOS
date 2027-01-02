// The record of what the owner decided. Today (index.html#today) is drawn from it.
// Change it with every design decision, then run `node audit.mjs`, which checks it.
// Newest first in every list. Dates are YYYY-MM-DD.
const phGold = {
  updated: '2027-01-02',

  // The newest approved work, shown large. `page` is a file here, `view` a name after its #.
  latest: {
    title: 'Setup, all six questions',
    note: 'Anima asks one thing at a time. The windows move when you drag them.',
    page: 'setup.html',
    // Questions drawn and waiting, and questions still to draw.
    waiting: 0,
    toDraw: 0,
    shots: [
      ['meet', 'Have we met before?', 'references/setup/meet.webp'],
      ['where', 'Where should I work?', 'references/setup/where.webp'],
      ['touch', 'What may I do on my own?', 'references/setup/touch.webp'],
      ['think', 'What should I think with?', 'references/setup/think.webp'],
      ['how', 'How should I be?', 'references/setup/how.webp'],
      ['grow', 'Should I grow with you?', 'references/setup/grow.webp'],
    ],
  },

  // What to do next, with a page to open when there is one.
  next: [
    [
      'The terminal, just for checking on Anima',
      'Drawn, waiting for your yes. Health, usage, what is available and activity.',
      'terminal.html',
    ],
    [
      'The new look, screen by screen',
      'Chat first. Look at each one and say yes or what to change.',
      'index.html#screens/chat',
    ],
  ],

  // Screen IDs from library/screens.js. Anything not listed is an earlier drawing nobody has gone through.
  approved: [],
  // Drawn in the new look, waiting for the owner.
  waiting: [
    'creating',
    'chat',
    'thinking',
    'conversation',
    'morning',
    'letter',
    'question',
    'offline',
    'mail-review',
    'mail-sent',
    'voice',
    'voice-approval',
    'agent-menu',
    'search',
    'project',
    'profile',
    'memory',
    'permissions',
    'connections',
    'automations',
    'runtime',
  ],
  // Old drawing: the page that took its place.
  replaced: {
    welcome: 'setup.html#meet',
    open: 'setup.html#resume',
    workspace: 'setup.html#where',
  },

  // What every screen follows.
  rules: [
    ['See-through', 'Thin lines and space. No boxes filled with solid color.'],
    ['Black, one pink', 'True black, Anima pink, small pixel icons.'],
    ['Corners', 'Nearly square, 2 to 4 pixels. No rounded cards or pills.'],
    [
      'The main button',
      'A thin pink frame that slides to your choice, with dots flowing to the arrow.',
    ],
    [
      'Windows',
      'Pictures sit in thin frames with a small square on each corner, and you can drag them.',
    ],
    [
      'Alive',
      'The orb moves, the eyes follow the pointer and blink. All of it holds still when the computer asks for less motion.',
    ],
    [
      'One question at a time',
      'In setup, at most two answers. Rarer choices sit behind “More choices”.',
    ],
    [
      'Chat reads like a page',
      'Your question is the heading and the answer follows. No orb or portrait behind the words.',
    ],
    [
      'One message box',
      'Typing, talking, stopping and saying OK all happen in the same place.',
    ],
    ['Plain words', 'Short and human. Anima speaks as “I”.'],
    ['Desktop first', 'Phone layouts come later.'],
  ],

  decisions: [
    [
      '2027-01-02',
      'Settings',
      'Second opinion is fine for now',
      'Off until you choose “When it matters”, then you pick who checks. You plan to redesign it later, so it is not final.',
    ],
    [
      '2027-01-01',
      'Setup',
      'Show where the thinking happens',
      'A model on this computer stays in one window. Anything else streams out to a second one, with the cost beside it.',
    ],
    [
      '2027-01-01',
      'Setup',
      'Two questions about personality, at the end',
      'Helpful or with some character, or your own words. Then grow with you, or stay the same.',
    ],
    [
      '2027-01-01',
      'Setup',
      'Windows with words in them, and you can drag them',
      'They follow the original setup art: “Home folder”, a close-up, and a card of what Anima may do.',
    ],
    [
      '2027-01-01',
      'Setup',
      'Never guess a folder',
      'Make a new one in the home folder, the same on Windows and Mac, or choose your own.',
    ],
    [
      '2027-01-01',
      'Setup',
      'Words on the left, picture on the right',
      'The question stays in one place on every step and the picture gets half the screen.',
    ],
    [
      '2027-01-01',
      'Setup',
      'Every step has its own picture',
      'It changes as you point at an answer.',
    ],
    [
      '2027-01-01',
      'Setup',
      'The question leads',
      'A small name on top, one big question, then the answers.',
    ],
    [
      '2027-01-01',
      'Personality',
      'Anima grows with you unless you say otherwise',
      'Asked once in setup. The other choice is to stay the same.',
    ],
    [
      '2027-01-01',
      'Characters',
      'Thirteen characters, or your own picture',
      'In the top bar, on the Talk button, on the step being worked on and on a call. Not beside messages.',
    ],
    [
      '2027-01-01',
      'Whole app',
      'Clear surfaces in place of solid color',
      'Everything had started to look like one solid block.',
    ],
    [
      '2027-01-01',
      'Whole app',
      'Desktop first',
      'Phone layouts wait until the desktop is right.',
    ],
  ],

  // So nobody brings them back by accident.
  dropped: [
    [
      'A drawn folder, and a ring that widens',
      'Not nice to look at. Windows with words took their place.',
    ],
    [
      'Everything centred',
      'Cramped once a screen needs more than two answers.',
    ],
    [
      'Buttons with no frame, only loose dots',
      'The thin rectangle reads better.',
    ],
    ['Square corners on buttons', 'They look dated there. Windows keep them.'],
    ['The same eyes on every setup step', 'Each step needs its own picture.'],
    ['An orb behind the chat', 'It gets in the way of reading.'],
  ],

  // Still open: a short answer from the owner settles each one.
  questions: [
    [
      'Can “Custom” permissions live only in Settings?',
      'Setup shows the other four and leaves this one out.',
    ],
    [
      'Does the orb open a full call, or talk inside the chat?',
      'The drawing keeps the chat in view.',
    ],
  ],

  // The app does this differently today. Fix each one when its screen is built.
  building: [
    ['Setup', 'It can suggest whatever folder the app was started from.'],
    ['Setup', 'On a Mac there is no window for choosing a folder.'],
    ['Chat', 'A message sent while scrolled up lands out of sight.'],
    ['Chat', 'The preview inside an approval is cut off.'],
    [
      'Models',
      'The second opinion settings and the character art have no drawing of their own here.',
    ],
  ],

  more: [
    ['setup.html', 'Setup', 'Approved, ready to play'],
    ['walkthrough.html', 'Whole app', 'A walk through 24 screens'],
    ['terminal.html', 'Terminal', 'Eight steps, waiting for you'],
    [
      'references/anima-character-gallery.html',
      'Characters',
      'All thirteen, moving',
    ],
  ],
};
