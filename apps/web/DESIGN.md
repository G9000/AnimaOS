---
name: AnimaOS Console
description: The AnimaOS owner console uses the shared Phosphor palette, pixel artwork and Geist type.
colors:
  # Dark theme (default). Surfaces, darkest to lightest.
  code-ground: '#000000'
  abyss: '#000000'
  sunken: '#151518'
  panel: '#17171a'
  panel-2: '#222226'
  raised: '#222226'
  line: '#2a2a30'
  line-strong: '#39393f'
  # Dark theme ink.
  ink: '#f4f3ef'
  ink-2: '#ceccd3'
  ink-3: '#a8a7b1'
  # Accent (default: Anima pink) and status.
  accent: '#e94dab'
  action: '#ef67b1'
  action-hover: '#f873b9'
  action-pressed: '#e54ea3'
  focus: '#fb86be'
  field-active: '#211920'
  placeholder: '#a7a3ae'
  accent-fg: '#180e16'
  mint: '#87d7a3'
  danger: '#fa9a9a'
  amber: '#edbf76'
  # Phosphor controls use solid fills.
  control-fill: '#151518'
  control-fill-hover: '#222226'
  control-line: '#2a2a30'
  control-line-hover: '#39393f'
  control-ink: '#f4f3ef'
  control-muted: '#a8a7b1'
  hairline: '#2a2a30'
  segmented-track: '#151518'
  segmented-thumb: '#2a2a30'
  well: '#151518'
  # Light theme with warm neutrals, white panels and deeper pink controls.
  light-abyss: '#faf9f8'
  light-panel: '#ffffff'
  light-card: '#ffffff'
  light-panel-2: '#e7e4e7'
  light-line: '#ddd9dd'
  light-line-strong: '#aaa4ac'
  light-ink: '#211f22'
  light-ink-2: '#48424b'
  light-ink-3: '#645d66'
  light-accent: '#a21661'
  light-action: '#a21661'
  light-accent-fg: '#ffffff'
  light-danger: '#ac3434'
  light-amber: '#814e00'
  light-mint: '#17653e'
  light-control-fill: '#eeecee'
  light-control-fill-hover: '#e7e4e7'
  light-control-line: '#ddd9dd'
  light-control-line-hover: '#aaa4ac'
  light-control-ink: '#211f22'
  light-control-muted: '#645d66'
  light-hairline: '#ddd9dd'
  light-segmented-track: '#eeecee'
  light-segmented-thumb: '#ddd9dd'
  light-well: '#eeecee'
  # The other accent presets an owner can pick.
  accent-lavender: '#8c93ff'
  accent-amber: '#e8b04b'
  accent-sage: '#7fcb8a'
  accent-coral: '#ff6b5b'
  accent-paper: '#ece6da'
  light-accent-paper: '#303035'
typography:
  display:
    fontFamily: "'Geist', system-ui, sans-serif"
    fontSize: 'clamp(1.5rem, 5cqi, 2.0625rem)'
    fontWeight: 568
    lineHeight: 1.15
    letterSpacing: '-0.04em'
  headline:
    fontFamily: "'Geist', system-ui, sans-serif"
    fontSize: '2.0625rem'
    fontWeight: 568
    lineHeight: 1.15
    letterSpacing: '-0.04em'
  title:
    fontFamily: "'Geist', system-ui, sans-serif"
    fontSize: '20px'
    fontWeight: 600
    letterSpacing: '-0.01em'
  section:
    fontFamily: "'Geist', system-ui, sans-serif"
    fontSize: '15px'
    fontWeight: 600
    lineHeight: 1.4
  row-title:
    fontFamily: "'Geist', system-ui, sans-serif"
    fontSize: '14px'
    fontWeight: 500
    lineHeight: 1.45
  body:
    fontFamily: "'Geist', system-ui, sans-serif"
    fontSize: '13px'
    fontWeight: 400
    lineHeight: 1.5
  body-chat:
    fontFamily: "'Geist', system-ui, sans-serif"
    fontSize: '1rem'
    fontWeight: 400
    lineHeight: 1.62
  control:
    fontFamily: "'Geist', system-ui, sans-serif"
    fontSize: '0.875rem'
    fontWeight: 530
    lineHeight: 1
  secondary:
    fontFamily: "'Geist', system-ui, sans-serif"
    fontSize: '12px'
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "'Geist', system-ui, sans-serif"
    fontSize: '12px'
    fontWeight: 460
    lineHeight: 1.4
    letterSpacing: '0'
  mono:
    fontFamily: "'Geist Mono', ui-monospace, monospace"
    fontSize: '12px'
    fontWeight: 400
  keycap:
    fontFamily: "'Geist Mono', ui-monospace, monospace"
    fontSize: '11px'
    fontWeight: 400
    lineHeight: 1.4
  onboarding-heading:
    fontFamily: "'Geist', system-ui, sans-serif"
    fontSize: '33px'
    fontWeight: 568
    lineHeight: 1.15
    letterSpacing: '-0.04em'
  onboarding-hero:
    fontFamily: "'Geist', system-ui, sans-serif"
    fontSize: 'clamp(16px, 2.6vw, 23px)'
    fontWeight: 440
    lineHeight: 1.36
    letterSpacing: '-0.036em'
rounded:
  chip: '3px'
  segment: '3px'
  control: '3px'
  panel: '3px'
  window: '3px'
spacing:
  segment-gap: '2px'
  control-gap: '8px'
  row-y: '12px'
  row-x: '16px'
  row-gap: '20px'
  section-gap: '32px'
  gutter: 'clamp(20px, 4vw, 56px)'
  control-height: '38px'
  control-height-compact: '34px'
  control-height-onboarding: '46px'
  touch-min: '44px'
  row-min-height: '60px'
  nav-width: 'clamp(210px, 21vw, 252px)'
  content-max: '824px'
  chat-max: '720px'
  window-max: '100%'
components:
  button-secondary:
    backgroundColor: '{colors.control-fill}'
    textColor: '{colors.control-ink}'
    typography: '{typography.control}'
    rounded: '{rounded.control}'
    padding: '0 12px'
    height: '38px'
  button-secondary-hover:
    backgroundColor: '{colors.control-fill-hover}'
    textColor: '{colors.ink}'
  button-primary:
    backgroundColor: '{colors.action}'
    textColor: '{colors.accent-fg}'
    typography: '{typography.control}'
    rounded: '{rounded.control}'
    padding: '0 12px'
    height: '38px'
  button-primary-hover:
    backgroundColor: '{colors.action-hover}'
    textColor: '{colors.accent-fg}'
  button-primary-disabled:
    backgroundColor: '{colors.control-fill}'
    textColor: '{colors.control-muted}'
  button-danger:
    backgroundColor: 'transparent'
    textColor: '{colors.danger}'
    rounded: '{rounded.control}'
    padding: '0 12px'
    height: '38px'
  button-danger-hover:
    backgroundColor: 'color-mix(in srgb, {colors.danger} 8%, transparent)'
    textColor: '{colors.danger}'
  button-quiet:
    backgroundColor: 'transparent'
    textColor: '{colors.control-muted}'
    rounded: '{rounded.control}'
    padding: '0 12px'
    height: '38px'
  button-quiet-hover:
    backgroundColor: '{colors.control-fill}'
    textColor: '{colors.ink}'
  button-onboarding-primary:
    backgroundColor: '{colors.action}'
    textColor: '{colors.accent-fg}'
    rounded: '{rounded.control}'
    padding: '0 16px'
    height: '46px'
  field:
    backgroundColor: '{colors.control-fill}'
    textColor: '{colors.ink}'
    typography: '{typography.body}'
    rounded: '{rounded.control}'
    padding: '0 12px'
    height: '38px'
  field-onboarding:
    backgroundColor: '{colors.control-fill}'
    textColor: '{colors.ink}'
    rounded: '{rounded.control}'
    padding: '0 12px'
    height: '46px'
  segmented-track:
    backgroundColor: '{colors.segmented-track}'
    rounded: '{rounded.control}'
    padding: '3px'
  segmented-segment:
    backgroundColor: 'transparent'
    textColor: '{colors.control-muted}'
    typography: '{typography.control}'
    rounded: '{rounded.segment}'
    padding: '0 12px'
    height: '38px'
  segmented-segment-selected:
    backgroundColor: '{colors.segmented-thumb}'
    textColor: '{colors.control-ink}'
  switch:
    backgroundColor: '{colors.control-fill}'
    rounded: '{rounded.chip}'
    width: '44px'
    height: '24px'
  switch-on:
    backgroundColor: '{colors.action}'
  checkbox:
    backgroundColor: '{colors.control-fill}'
    rounded: '{rounded.chip}'
    size: '16px'
  checkbox-checked:
    backgroundColor: '{colors.action}'
  section-card:
    backgroundColor: 'transparent'
    rounded: '0px'
  section-row:
    textColor: '{colors.ink}'
    typography: '{typography.row-title}'
    padding: '12px 16px'
  settings-window:
    backgroundColor: '{colors.abyss}'
    rounded: '0px'
    width: '100%'
  nav-item:
    backgroundColor: 'transparent'
    textColor: '{colors.ink-2}'
    rounded: '{rounded.control}'
    padding: '6px 10px'
    height: '38px'
  nav-item-current:
    backgroundColor: '{colors.field-active}'
    textColor: '{colors.focus}'
  chip:
    backgroundColor: 'rgb(244 243 239 / 0.07)'
    textColor: '{colors.ink-2}'
    typography: '{typography.mono}'
    rounded: '{rounded.chip}'
    padding: '2px 7px'
  badge:
    backgroundColor: 'transparent'
    textColor: '{colors.ink-3}'
    rounded: '{rounded.chip}'
    padding: '2px 7px'
  keycap:
    backgroundColor: 'rgb(244 243 239 / 0.04)'
    textColor: '{colors.ink-2}'
    typography: '{typography.keycap}'
    rounded: '{rounded.chip}'
    padding: '1px 5px'
  error-notice:
    backgroundColor: 'color-mix(in srgb, {colors.danger} 7%, transparent)'
    textColor: '{colors.danger}'
    typography: '{typography.body}'
    rounded: '{rounded.control}'
    padding: '8px 12px'
  project-row:
    backgroundColor: 'transparent'
    textColor: '{colors.ink}'
    rounded: '0px'
    padding: '19px 8px'
  project-row-hover:
    backgroundColor: '{colors.control-fill}'
  service-row:
    textColor: '{colors.ink}'
    typography: '{typography.body}'
    padding: '12px 16px'
  service-row-hover:
    backgroundColor: 'rgb(244 243 239 / 0.04)'
  service-row-open:
    backgroundColor: 'color-mix(in srgb, {colors.accent} 8%, transparent)'
  drawer:
    backgroundColor: '{colors.panel}'
    textColor: '{colors.ink}'
    width: 'min(540px, 100vw)'
  history-drawer:
    backgroundColor: '{colors.panel}'
    width: 'min(372px, 100vw - 20px)'
  command-menu:
    backgroundColor: '{colors.panel}'
    rounded: '{rounded.window}'
    width: 'min(100%, 720px)'
  composer:
    backgroundColor: '{colors.panel}'
    textColor: '{colors.ink}'
    typography: '{typography.body-chat}'
    rounded: '{rounded.control}'
    padding: '7px'
  chat-turn:
    backgroundColor: 'transparent'
    textColor: '{colors.ink}'
    typography: '{typography.body-chat}'
  code-block:
    backgroundColor: '{colors.code-ground}'
    textColor: '{colors.ink}'
    typography: '{typography.mono}'
    rounded: '{rounded.control}'
  option-card:
    backgroundColor: '{colors.panel}'
    rounded: '{rounded.panel}'
  option-row:
    textColor: '{colors.ink}'
    typography: '{typography.row-title}'
    padding: '12px 16px'
---

# AnimaOS Console

## Overview

The owner comes here to talk to an agent and see what it did. Keep the current agent, the conversation and the next action easy to find. The agent's character identifies it in the header. Keep portrait art in onboarding and give the conversation the full reading column.

Phosphor uses a true-black canvas, flat graphite controls, warm white type and a lowercase wordmark. Keep the accent for attention, the active location and the next action. The main chat stays mounted when the owner opens a project or a setting.

The source files serve different purposes.

- [Phosphor tokens](../../design/phosphor/tokens.css) provide the palette, local Geist fonts, spacing, type, corners and motion. The [screen library](../../design/phosphor/index.html) illustrates the design with sample data.
- [styles.css](src/styles.css) loads the ui-sdk layer, Tailwind and the SDK components once, then maps the Phosphor palette to Tailwind. [phosphor.css](src/phosphor.css) connects those roles to ui-sdk and the console’s own controls. It also defines light mode, accent presets, compact density and shared tabs.
- [Appearance preferences](src/lib/appearance-preferences.ts) resolve the system theme and calculate legible text, focus lines and icons for custom colours. [scenic.css](src/scenic.css) applies text size and message spacing. Use `.ph-dark` for standalone setup and highlighted code that needs its own dark palette.
- [friendly.css](src/friendly.css) lays out chat and settings. [settings-view.css](src/settings-view.css) lays out the eight Settings pages and has the last word there; [settings-kit.css](src/settings-kit.css) and [settings-pages.css](src/settings-pages.css) style what the rows hold. [Onboarding styles](src/components/onboarding/companion-onboarding.css) place the artwork and setup steps.
- [Visual checks](src/visual-tokens.test.ts) cover the palette, contrast and solid fills. [Browser checks](../web-e2e/src/console/console-surfaces.spec.ts) exercise the production UI, including the welcome paths, custom accents and narrow screens.

## Colors

### Primary

Use `--ph-pink` (#e94dab) for the default brand colour. Give primary actions `--ph-action` (#ef67b1), `--ph-on-action` (#180e16), `--ph-action-hover` (#f873b9) and `--ph-action-pressed` (#e54ea3). Use `--ph-focus` (#fb86be) for the writing line, selected tab and focus indicators. These roles can differ even with a single accent.

| Preset   | Dark accent | Dark action | Light accent and action |
| -------- | ----------- | ----------- | ----------------------- |
| Pink     | #e94dab     | #ef67b1     | #a21661                 |
| Lavender | #8c93ff     | #aeb3ff     | #4d44a1                 |
| Amber    | #e8b04b     | #f0c36e     | #884700                 |
| Sage     | #7fcb8a     | #a1dda8     | #23663a                 |
| Coral    | #ff6b5b     | #ff9185     | #a33727                 |
| Paper    | #ece6da     | #f6f1e8     | #303035                 |

Custom colours keep the owner’s exact fill. The foreground adapts to the fill and the focus line adapts to the surrounding surface. Follow `--ph-link` for accent text, `--ph-action-edge` for action boundaries and `--ph-action-icon` for pixel icons on a filled button. Foreground contrast for ordinary text should reach 4.5:1.

### Status and surfaces

| Role               | Dark    | Light   | Use                                    |
| ------------------ | ------- | ------- | -------------------------------------- |
| `--ph-canvas`      | #000000 | #faf9f8 | Chat, top bar, settings and navigation |
| `--ph-panel`       | #17171a | #ffffff | Dialogs, menus and drawers             |
| `--ph-field`       | #151518 | #eeecee | Fields, control tracks and wells       |
| `--ph-raised`      | #222226 | #e7e4e7 | Hover and secondary surfaces           |
| `--ph-line`        | #2a2a30 | #ddd9dd | Dividers and selected segments         |
| `--ph-line-strong` | #39393f | #aaa4ac | Stronger control edges                 |
| `--ph-ink`         | #f4f3ef | #211f22 | Primary text                           |
| `--ph-sub`         | #ceccd3 | #48424b | Secondary text                         |
| `--ph-muted`       | #a8a7b1 | #645d66 | Supporting text and metadata           |
| `--ph-success`     | #87d7a3 | #17653e | Connected, allowed, complete           |
| `--ph-warning`     | #edbf76 | #814e00 | Waiting or requiring review            |
| `--ph-error`       | #fa9a9a | #ac3434 | Errors and destructive actions         |

Pair each status colour with a word or icon. Show work in progress in ordinary ink and cancelled work in muted ink. Keep messages and secondary hovers neutral. The owner can give each agent its own colour.

### Agent characters

An agent is a small 3D body drawn in dithered pixels. `components/character/AgentCharacter.tsx` draws it and acts out what the agent is doing.

- Show it in the header on every screen, on the Talk button and beside the step being worked on. The agent menu and the look chooser show it too. Do not put it above the greeting, beside messages, on the approval box or behind text.
- Keep the words beside it. They carry the meaning, and assistive technology skips the drawing.
- The first agent is the wisp. Each further agent gets a body of its own once. An owner's picture replaces the body: a see-through picture becomes a solid cut-out with eyes, and an ordinary photo becomes a round token without them.
- **Keep characters still** and the system's reduced motion setting hold one pose for each mood. The Talk button always holds still.
- Looks are saved in the browser, not on the agent.

## Typography

Use the bundled Geist variable font with system sans-serif fallbacks. Reserve Geist Mono for literal values such as file paths, commands, identifiers and keyboard shortcuts. Use sentence case for headings, navigation and controls.

- The **greeting** uses weight 568 from 1.5rem to 2.0625rem, line height 1.15 and −0.04em tracking. Show the saved name when available. Leave space for two lines.
- **Page titles** use the 33px Phosphor heading scale. Settings pages use 28px. Projects can shrink to 26px.
- **Sub-page headings** use 20px. Give **section headings** 14px muted type and **row names** 15px medium type.
- **Chat** uses 1rem with line height 1.62. The owner can choose a root size of 15, 16 or 17px.
- **Controls** use 0.875rem with medium weight. Primary actions use weight 570. Use 13px for supporting text and 12px for scope, times and captions.
- **Onboarding** uses the shared heading and 16px body scale. Step questions drop to 26px in the narrow layout. Keep the wordmark as artwork.

## Layout

Fill 100dvh and respect the device safe areas. The top bar holds the agent and its status on the left and Search on the right. It takes 64px on desktop and 60px below 768px. In Settings and Projects the name of the place sits in the middle, above a hairline. In a chat, messages run behind the transparent bar to the top edge of the window and start clear of it when scrolled to the beginning. Below 1280px or beside an open preview, give the controls a solid panel fill and a thin edge so they stay legible over the words. A quiet agent gives its status line to the name of a side chat. That chat’s own actions open from Chat options beside Search, never from a row above the messages.

**Conversation.** Centre the writing area and messages in one column up to 720px wide. Keep 26px between turns, or 16px in compact density. In an empty chat, place a brief greeting above the writing line. Put recent conversations or prompt ideas below it. Once a conversation starts, the composer stays at the bottom. Follow the newest turn through a resize only when the reader was already at the bottom.

Load older messages as the reader approaches the start. Keep the same text in place when the next page arrives. Float a compact **Jump to latest** arrow at the bottom centre of the transcript, just above the composer. Show it only while reading earlier messages. Keep the transcript scrollable on both sides of the button and preserve the height of the reading area when it appears or disappears. Give it a 44px touch target on phones.

**Settings.** Centre one 720px column, the same width as the chat. From 1180px the 184px page list stands beside it and scrolls independently when the window is short. Below that, “All settings” leads back to the searchable page list with a current summary for each page. The message box stays at the bottom of every page, on one line until it is used, and asks about that page. Changing pages starts at the top.

**Projects.** Use a single list up to 1040px wide. Show the project name, members and counts in one row. The empty page leads directly to the creation form.

**Onboarding.** Place the form on the left and the matching artwork on the right. Long forms scroll between the step indicator and the footer. Keep approval choices and recovery actions reachable when the illustration is compact.

### Responsive behaviour

- Below 768px, the bar keeps the agent, what is waiting and Search as an icon. The agent’s status line names an open side chat.
- At 900px and below, move the setup emblem next to the wordmark. At 590px and below, stack the welcome artwork below the choices.
- Below 768px, a group of choices in Settings drops under its label and fills the row, 44px high.
- At 560px and below, stack controls where the label loses room. Keep switches beside the label. Project tabs may wrap to a second line.
- Short windows prioritise the draft and send controls.
- Verify the console from 320px through large desktop sizes. Include large type, compact density, long names, filenames and a non-default accent.

**Density.** Compact reduces the message gap from 26px to 16px, the standard row minimum from 60px to 50px and the desktop control height from 38px to 34px. Keep at least a 44px target for primary touch controls.

## Elevation and shape

Keep project lists flat on the canvas. Settings rows sit on one quiet panel per section. Separate rows with a 1px hairline, and never put a panel inside a panel. Reserve `--elevation-popover` for floating menus and `--elevation-window` for overlays. Use a plain dim backdrop. A selected segment changes fill and weight.

Buttons, fields, segments, chips, panels and menus use the 3px Phosphor corner. Keep circular avatars, radio marks and status dots. Use a solid 2px bottom edge for a field’s focus and a visible outline for a button’s keyboard focus.

Use the sender’s name and spacing to distinguish turns. Keep messages free of enclosing shapes. The composer is the one solid box in a conversation.

## Components

### Buttons and fields

- Use a secondary button by default. Set a control fill, a line, medium-weight text, 12px inline padding and a 6px gap beside the icon. Hover raises the fill and edge one step.
- Use one filled primary action for the main task. When it becomes unavailable, give it the neutral control fill and muted text. Use the quiet treatment for low-stakes actions.
- Reserve danger ink and a 36% danger edge for destructive actions. On hover raise the edge to 70% and add an 8% tint. Pair every consequential choice with a clear label.
- Use `--control-height` for ordinary actions, `--ph-control` (46px) for setup actions and large fields, and `--ph-touch` (44px) for touch targets, toolbar icons and close controls.
- Give inputs a solid field fill, muted placeholder and an accessible label. Focus changes the fill and draws a 2px inset line in `--ph-focus`. Put focus on the shared surface when a draft and its action occupy one row. The composer marks focus with a neutral border so the accent stays with Send.
- Use the pixel chevron in `--control-chevron` for native selects and reserve room for it on the right. Allow long values and labels to wrap. Place short controls on the same line as their label when space allows.

### Segmented controls and tabs

Use the ui-sdk `SegmentedControl` for a short, exclusive setting like theme, density or minimum log severity. The shared `.ph-segments` style gives choices a flat field track, 3px padding, 2px gaps and a stronger fill for the selected choice. Preserve checked state, keyboard movement and a visible focus indicator. In permission rows the words Allow and Deny carry their own meaning and status colour.

Use [SectionTabs](src/components/SectionTabs.tsx) for related panels. Give the list an accessible label. Tabs are at least 44px tall, with a 2px underline on the active tab. Use manual activation when switching triggers a request, as in Projects, Inbox and importing a conversation.

### Switches, checkboxes and radios

- Use a 44px square target for a **switch** with a 44 by 24px track, a 16px square thumb and 4px end insets. The thumb moves 20px with the motion token. A mixed group rests in the middle. Both the native switch and the SDK switch use these rules.
- A **checkbox** is 16px square with 3px corners. Its tick uses the on-action foreground, including on custom colours.
- Make the whole label or row the target for a **radio**. Keep the selected mark and the focus indicator visually distinct.
- Preserve the existing approval or confirmation step when changing a sensitive value. Propagate locked and disabled states to the control.

### Sections and rows

- Give a section a 14px muted heading and at most one action aligned to the right. Start the list 8px below. Keep sections 26px apart. The [Settings kit](src/components/settings/SettingsKit.tsx) holds the parts and `src/settings-view.css` their spacing.
- **Keep current values visible.** Place the name on the left and the current value or control on the right. Use `SettingsMore` for a row that opens, `SettingsRow` for one with its control beside it and `SettingsLine` inside an open row. Inside `SettingsRows` a whole section becomes one such row. Keep errors, pending work and required actions visible. Leave open editors intact when background data changes.
- Group rows with `.sk-card`. Keep names and descriptions together, with a control or compact group of actions at the end. Start with a 60px minimum row and allow it to grow with the content.
- A row that opens a page has a full-width target and a chevron. A disclosure turns its chevron as it opens. Place additional fields underneath their controlling choice.
- Group services under Connected and Available. Use the service’s logo and name, followed by its status or what it connects. Keep warnings visible and put sign-in and management controls inside the row.
- Lead each **memory row** with 15px text. Keep kind and date on a muted line, and importance, tags and actions inside the row. Place the type and sort selectors side by side.
- Say a schedule in words, such as “Every Friday at 16:00”. Name the time zone only when it is not the owner’s.
- Align Save and Discard with the controls they affect. Explain empty lists in one line and provide a first action where appropriate.

### Chips, notices and icons

- Use compact 3px corners for chips, tags, badges and key hints. Keep literal values in 12px mono and key hints in 11px mono. Keep status words in Geist.
- Put an error where it happened, with danger text, a faint danger tint, a thin edge and a recovery action when available. Use amber for caution. Use a quiet accent edge for a request that needs the owner.
- Use [PhosphorIcon](src/components/PhosphorIcon.tsx) for the shared SVG library. The key and computer drawings have compact variants. Give icon-only buttons a name and keep decorative artwork out of the accessibility tree.
- Keep ordinary setting names free of icons. Give the profile its avatar, services their logos, and files and drafts their type. Use grey icons in the page list and the accent for the selected page.
- Use icons to distinguish tool groups, access levels, file types and actions. Keep repeated decisions such as Allow, Ask and Block in text.
- Use the microphone for recording, the speaker for reading aloud, Play for a voice preview and Stop when playback or recording ends on press. Keep keyboard focus on the same control. The [voice artwork](../../design/phosphor/artwork/voice.png) is still at rest. During recording the level meter follows the microphone.
- Set the lowercase lettering on its own. Use the real agent name or thread title when it differs from the default, and preserve the owner’s avatar.

### Navigation

- **Settings has eight pages:** You and the agent, Memory, Permissions, Connections, Automations and Work, then Model and skills and System under Advanced. The [page list](src/lib/settings-pages.ts) is the one place that names them. Add to a page before adding a page. Older addresses open the part that took their place ([hash-route.ts](src/lib/hash-route.ts)).
- Keep destinations in the same order under Personal, Workspace and Advanced. Mark the current page with a quiet fill and `aria-current="page"`. Search settings opens the matching page, tab and row. Preserve its address and move keyboard focus to it. Label shared choices “For all agents”.
- **You and the agent** has Profile, Voice, Look and Notifications tabs. Keep profile drafts across tab changes and release microphone resources when leaving Voice. Separate instructions from identity. Keep reset and delete under Manage agent with explicit confirmation.
- **Manage agents** opens a searchable list. Keep agents at the same level, mark the current one and show the model, access, activity and chat action together. New agent opens the existing setup flow.
- Name the back button for the destination.
- **One agent menu** leads everywhere: the main chat, up to three recent chats with See all, Projects, Memory, Settings and the other agents with New agent. Mark the open place with `aria-current="page"`. Say what another agent is doing only when it is offline, working, stopped or needs attention.
- The bar shows “N waiting” only while something off screen needs the owner. A request already open in the message box does not count. Settings and Projects replace Search with a named close button. Manage agents is reached through Search.

### Menus, drawers and dialogs

- Menus use the panel surface, 3px corners and 5px padding. Arrow keys move among enabled choices. Home and End jump to either end. Escape returns focus to the opener. Tab leaves the menu.
- **Search** opens a window up to 720px wide over a plain dim backdrop. Show the search icon, input and a close action in one row. Use familiar icons, sentence-case groups and a neutral fill on the current result. Omit repeated instructions and hide the keyboard legend when space is tight.
- **History** opens from the left, up to 372px wide. Give project links and conversations room to scroll. The connection drawer opens from the right, up to 540px wide. Both share the window surface and a hairline edge.
- For dialogs, use the shared primary and secondary pair, a named close control and an explicit heading. Keep previews and long lists scrollable within the available height.

### Conversation

- **Messages** share a left edge. Use a small pixel mark beside the agent’s name, 14px names and muted 12px times. When completed work is hidden, keep the name and time with the reply. Keep actions available by hover, keyboard and touch. On narrow screens, a three-dot button beside the sender reveals the actions below that message.
- **Composer.** Use one solid box with a thin border. Give the draft the full width and put Add, a short hint and the main button on the row below. On narrow or short screens an empty, unfocused composer rests on one line.
- **Main button.** Show one filled or labelled action at a time. It reads Talk while the box is empty, Send once there is something to send and Stop while the agent works and the box is empty. Keep a small Stop beside Send when the owner writes during a reply.
- **Actions.** Add and `/` offer the same actions, from one list in the code. `@` finds a workspace file and attaches a copy. Show files and Plan first as removable chips above the draft.
- **Previews.** When a draft is exactly a look change, a reminder with a clear time or a request to open Permissions, say what will happen beside Add and name the button for it. Offer Undo after it is applied. Escape sends the words to the agent instead. Leave anything ambiguous to the agent.
- **Approvals in the composer.** The oldest command or tool request waits in the box as a question, with two answers named by what they do, such as Run it and Don’t run it. Stop everything ends the reply. Ask less often opens in place and says what it covers. The field below takes a change in words, which refuses the request and passes the words to the agent. Keep a draft in progress visible and never move it into that field.
- During **local dictation**, the ribbon, timer, Cancel and Done take the place of the tools row. The dotted ribbon follows microphone levels. Hold it still with reduced motion. Keep the status and timer when browser speech provides no levels.
- **Recent chats** shows up to three previous conversations with this agent in an empty main chat. Omit archived, empty and non-chat sessions. Open the selected conversation directly.
- **Conversation starters** appear when there is no recent history or the owner chooses “Try a prompt”. Selecting one puts an editable draft in the field and moves focus there. Sending is always a separate action.
- Keep highlighted **code blocks** dark in either theme, with a language label, a Copy button and 12px mono text on a 20px line. Scroll long lines inside the code block.
- Align **tables** with the message text. Separate rows with hairlines and keep the background transparent. Use 0.8125rem headers, 0.875rem cells and tabular figures.
- **Approvals** show the whole request once, in the box, or in the conversation when it has no composer or several requests wait. Show a lone command as itself and other requests as labelled parts. Fall back to the original text when parts would hide anything. Keep warnings and truncation notices visible. Once answered, a request folds into one line, such as “You allowed this at 09:41”, which opens to show it. Images, document edits and plans retain their own reviews. The Permissions page keeps every option in view.

### Projects

- Lead with the page name and one creation action. Provide a direct route back to chat.
- Separate projects with hairlines. Give each a stable pixel mark derived from its ID, a 16px name, members and counts. On narrow screens put the counts below the name.
- Keep the project’s working agent visible above the section tabs. Group the brief, knowledge search and linked sources with dividers. Show revision recovery alongside the draft only when the shared version has changed.

### Onboarding

- Welcome offers exactly **Set up Anima** and **Open workspace**. Keep the two choices together, with the original framed eye portrait and 4× detail to their right on wider screens. Opening a saved workspace uses the same portrait.
- New setup has two steps: **Where should I work?** for the folder and permissions, then **Choose a model**. Label the current step and show two 22 by 2px progress marks. Name, picture, personality and voice belong in Settings. Returning owners can open an existing workspace and resume their conversation.
- Permissions take one row with the current mode and a one-line summary. The row opens the full list, including Custom. Keep the Full access warning visible when the row is closed.
- Create the workspace only after the chosen model replies. While it is asked, name the model and offer Cancel. Show a failure right under the model choice, keep every choice and offer Try again. Say Running for a local server and Replied for a model that answered. Never say Ready before a reply.
- Keep choices, permission decisions and error recovery accessible in the form. Use the matching workspace and model plates. Compact layouts preserve every action.
- Keep Back and the primary action in a consistent footer under the form.
- Standalone setup stays dark. Embedded setup uses the current settings theme.

## Review checklist

- Check light and dark mode, system preference changes, custom accents, reduced motion, compact density and large text. Verify touch and keyboard navigation at narrow and short sizes.
- Reuse the shared tokens and the established controls. Keep role and state visible to assistive technology. Verify focus after closing a menu or dialog and retain the owner’s draft and filters.
- Use flat fills and ordered pixel artwork. Keep portraits, decorative gradients, glass, nested cards and hard offset shadows out of the conversation. Avoid Unicode substitutes for icons.
- Keep motion short. Use `--ph-quick` (120ms) and `--ph-move` (170ms), and respect both the owner’s motion preference and the operating system.
- Run `node design/phosphor/audit.mjs` from the repository root after adding a screen, component or stylesheet. The inventory connects examples to sources. Use the web tests and built-console checks to verify behaviour.
