---
name: AnimaOS Console
description: The owner's console for anima. One quiet dark window, one control shape, and an accent that only ever means something.
colors:
  # Dark theme (default). Surfaces, darkest to lightest.
  code-ground: "#0a0a0c"
  abyss: "#0d0d0f"
  sunken: "#131316"
  panel: "#17171a"
  panel-2: "#1d1d21"
  raised: "#26262b"
  line: "#2a2a30"
  line-strong: "#36363d"
  # Dark theme ink.
  ink: "#ededf0"
  ink-2: "#9a9aa5"
  ink-3: "#9a9aa5"
  # Accent (default: Anima pink) and status.
  accent: "#e94dab"
  action: "#e978be"
  accent-fg: "#191119"
  mint: "#6fd69a"
  danger: "#f08c8c"
  amber: "#e3bb70"
  # Dark theme control tokens (alpha over whatever surface they sit on).
  control-fill: "rgb(255 255 255 / 0.055)"
  control-fill-hover: "rgb(255 255 255 / 0.09)"
  control-line: "rgb(255 255 255 / 0.1)"
  control-line-hover: "rgb(255 255 255 / 0.18)"
  control-ink: "rgb(237 237 240 / 0.92)"
  control-muted: "rgb(237 237 240 / 0.6)"
  hairline: "rgb(255 255 255 / 0.06)"
  segmented-track: "rgb(0 0 0 / 0.28)"
  segmented-thumb: "rgb(255 255 255 / 0.1)"
  well: "rgb(0 0 0 / 0.3)"
  # Light theme. Same roles, cool neutral whites.
  light-abyss: "#f3f3f5"
  light-panel: "#ffffff"
  light-card: "#fafafb"
  light-panel-2: "#ececf0"
  light-line: "#e2e2e7"
  light-line-strong: "#d0d0d7"
  light-ink: "#17171a"
  light-ink-2: "#5d5d68"
  light-ink-3: "#6b6b76"
  light-accent-fg: "#21101c"
  light-danger: "#b94242"
  light-control-fill: "#ffffff"
  light-control-fill-hover: "#f6f6f8"
  light-control-line: "rgb(23 23 26 / 0.13)"
  light-control-line-hover: "rgb(23 23 26 / 0.26)"
  light-control-ink: "rgb(23 23 26 / 0.92)"
  light-control-muted: "rgb(23 23 26 / 0.62)"
  light-hairline: "rgb(23 23 26 / 0.08)"
  light-segmented-track: "rgb(23 23 26 / 0.06)"
  light-segmented-thumb: "#ffffff"
  light-well: "rgb(23 23 26 / 0.045)"
  # The other accent presets an owner can pick.
  accent-lavender: "#8c93ff"
  accent-amber: "#e8b04b"
  accent-sage: "#7fcb8a"
  accent-coral: "#ff6b5b"
  accent-paper: "#ece6da"
  light-accent-paper: "#3a3a42"
typography:
  display:
    fontFamily: "'Geist Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "clamp(24px, 2.3vw, 30px)"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "'Geist Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "22px"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  title:
    fontFamily: "'Geist Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "20px"
    fontWeight: 600
    letterSpacing: "-0.01em"
  section:
    fontFamily: "'Geist Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.4
  row-title:
    fontFamily: "'Geist Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "14px"
    fontWeight: 500
    lineHeight: 1.45
  body:
    fontFamily: "'Geist Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
  body-chat:
    fontFamily: "'Geist Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.75
  control:
    fontFamily: "'Geist Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1
  secondary:
    fontFamily: "'Geist Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "'Geist Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "11px"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "0.06em"
  mono:
    fontFamily: "'Geist Mono Variable', ui-monospace, 'Cascadia Code', Consolas, monospace"
    fontSize: "12px"
    fontWeight: 400
  keycap:
    fontFamily: "'Geist Mono Variable', ui-monospace, 'Cascadia Code', Consolas, monospace"
    fontSize: "11px"
    fontWeight: 400
    lineHeight: 1.4
  onboarding-heading:
    fontFamily: "'Geist Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "30px"
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: "-0.02em"
  onboarding-hero:
    fontFamily: "'Geist Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "clamp(34px, 3.3vw, 42px)"
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: "-0.03em"
rounded:
  chip: "4px"
  segment: "6px"
  control: "6px"
  panel: "9px"
  window: "12px"
  frame: "20px"
  composer: "12px"
  pill: "999px"
spacing:
  segment-gap: "2px"
  control-gap: "8px"
  row-y: "12px"
  row-x: "16px"
  row-gap: "20px"
  section-gap: "32px"
  gutter: "clamp(20px, 3vw, 36px)"
  control-height: "32px"
  control-height-compact: "28px"
  control-height-onboarding: "40px"
  row-min-height: "56px"
  nav-width: "clamp(192px, 20vw, 236px)"
  content-max: "880px"
  chat-max: "760px"
  window-max: "1180px"
components:
  button-secondary:
    backgroundColor: "{colors.control-fill}"
    textColor: "{colors.control-ink}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "0 12px"
    height: "32px"
  button-secondary-hover:
    backgroundColor: "{colors.control-fill-hover}"
    textColor: "{colors.ink}"
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-fg}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "0 12px"
    height: "32px"
  button-primary-hover:
    backgroundColor: "color-mix(in srgb, #e94dab 86%, white)"
    textColor: "{colors.accent-fg}"
  button-primary-disabled:
    backgroundColor: "{colors.control-fill}"
    textColor: "{colors.control-muted}"
  button-danger:
    backgroundColor: "transparent"
    textColor: "{colors.danger}"
    rounded: "{rounded.control}"
    padding: "0 12px"
    height: "32px"
  button-danger-hover:
    backgroundColor: "rgb(240 140 140 / 0.08)"
    textColor: "{colors.danger}"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.control-muted}"
    rounded: "{rounded.control}"
    padding: "0 12px"
    height: "32px"
  button-quiet-hover:
    backgroundColor: "{colors.control-fill}"
    textColor: "{colors.ink}"
  button-onboarding-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-fg}"
    rounded: "{rounded.control}"
    padding: "0 16px"
    height: "40px"
  field:
    backgroundColor: "{colors.control-fill}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "0 12px"
    height: "32px"
  field-onboarding:
    backgroundColor: "{colors.control-fill}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 12px"
    height: "40px"
  segmented-track:
    backgroundColor: "{colors.segmented-track}"
    rounded: "{rounded.control}"
    padding: "2px"
  segmented-segment:
    backgroundColor: "transparent"
    textColor: "{colors.control-muted}"
    typography: "{typography.control}"
    rounded: "{rounded.segment}"
    padding: "0 12px"
    height: "28px"
  segmented-segment-selected:
    backgroundColor: "{colors.segmented-thumb}"
    textColor: "{colors.control-ink}"
  switch:
    backgroundColor: "{colors.control-fill}"
    rounded: "{rounded.chip}"
    width: "34px"
    height: "20px"
  switch-on:
    backgroundColor: "{colors.accent}"
  checkbox:
    backgroundColor: "{colors.control-fill}"
    rounded: "{rounded.chip}"
    size: "16px"
  checkbox-checked:
    backgroundColor: "{colors.accent}"
  section-card:
    backgroundColor: "transparent"
    rounded: "0px"
  section-row:
    textColor: "{colors.ink}"
    typography: "{typography.row-title}"
    padding: "12px 16px"
  settings-window:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.window}"
    width: "min(1180px, calc(100% - 48px))"
  nav-item:
    backgroundColor: "transparent"
    textColor: "{colors.ink-2}"
    rounded: "{rounded.control}"
    padding: "6px 10px"
    height: "32px"
  nav-item-current:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
  chip:
    backgroundColor: "rgb(237 237 240 / 0.07)"
    textColor: "{colors.ink-2}"
    typography: "{typography.mono}"
    rounded: "{rounded.chip}"
    padding: "2px 7px"
  badge:
    backgroundColor: "transparent"
    textColor: "{colors.ink-3}"
    rounded: "{rounded.pill}"
    padding: "2px 7px"
  keycap:
    backgroundColor: "rgb(237 237 240 / 0.04)"
    textColor: "{colors.ink-2}"
    typography: "{typography.keycap}"
    rounded: "{rounded.chip}"
    padding: "1px 5px"
  error-notice:
    backgroundColor: "color-mix(in srgb, #f08c8c 7%, transparent)"
    textColor: "{colors.danger}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
  project-row:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "0px"
    padding: "14px 8px"
  project-row-hover:
    backgroundColor: "{colors.control-fill}"
  service-row:
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    padding: "12px 16px"
  service-row-hover:
    backgroundColor: "rgb(237 237 240 / 0.04)"
  service-row-open:
    backgroundColor: "rgb(233 77 171 / 0.08)"
  drawer:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    width: "min(540px, 100vw)"
  history-drawer:
    backgroundColor: "{colors.panel}"
    width: "min(372px, 100vw - 20px)"
  command-menu:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.window}"
    width: "min(100%, 720px)"
  composer:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    typography: "{typography.body-chat}"
    rounded: "{rounded.composer}"
    padding: "8px"
  user-bubble:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    typography: "{typography.body-chat}"
    rounded: "{rounded.panel}"
    padding: "10px 16px"
  code-block:
    backgroundColor: "{colors.code-ground}"
    textColor: "{colors.ink}"
    typography: "{typography.mono}"
    rounded: "{rounded.control}"
  option-card:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.panel}"
  option-row:
    textColor: "{colors.ink}"
    typography: "{typography.row-title}"
    padding: "12px 16px"
---

# Design System: AnimaOS Console

## Overview

**Creative North Star: "The Quiet Window"**

The owner comes here to talk to an agent and see what it did. Keep the current agent, the conversation and the next action easy to find. The dithered orb and the portrait art give the console its identity. Use plain type and a quiet background around them.

The default is near-black with Anima Pink. Use 13px interface text, 32px controls and 56px rows. Conversation opens to 1rem on a 1.75 line for longer reading. The main chat stays mounted when the owner checks a project or setting.

The owner can change the theme (dark, light, match system), the accent (six presets or their own colour), text size, density and motion. Every surface is built from tokens so those choices reach it without page-specific work.

**Key characteristics**
- A single raised window for settings, with hairlines between rows.
- Buttons, fields and selects share a 6px radius, a hairline edge and a faint fill.
- Geist for interface text. Use Geist Mono for literal values, code and key hints.
- The accent is a signal, never a fill for its own sake.
- The light theme uses the same structure on cool whites.
- State changes are quick (120 to 160ms) and nothing moves that does not have to.

**Source of truth.** Colour and font tokens are the Tailwind theme block at the top of `src/styles.css`; control, radius and elevation tokens are the root block under "Form controls" in the same file. The light theme, accent presets, text size, density and reduce-motion rules live in `src/scenic.css`. The settings kit is `src/settings-kit.css`, the window and chat shell `src/friendly.css`, onboarding `src/components/onboarding/companion-onboarding.css`. `src/visual-tokens.test.ts` pins the palette anchors and dark-theme contrast; change it only on purpose.

## Colors

A neutral, faintly cool greyscale with one chromatic voice. Every value below is a token; pages reach for the token, never the hex.

### Primary
- **Anima Pink** (`accent`, #e94dab): the default accent and the brand colour. It marks the orb, where you are, what is switched on, the one primary action, keyboard focus, and anything waiting on the owner. Read it through `--color-accent`, or `rgb(var(--color-accent-rgb) / a)` for tints, so the owner's accent choice applies.
- **On-Accent Ink** (`accent-fg`, #191119): text and icons on an accent fill. Each accent choice supplies its own; never hard-code white.
- **Accent, Lighter Step** (`action`, #e978be): a lighter step of the accent that each preset also supplies. A handful of status marks use it; new work rarely needs it.

Accent presets (each sets the accent, its lighter step, its on-accent ink and its RGB channels together):

| Preset | Accent token | Lighter step | On-accent ink |
| --- | --- | --- | --- |
| Pink (default) | `accent` | `action` | `accent-fg` |
| Lavender | `accent-lavender` | #aeb3ff | #11121c |
| Amber | `accent-amber` | #f0c36e | #1c160a |
| Sage | `accent-sage` | #a1dda8 | #102014 |
| Coral | `accent-coral` | #ff9185 | #24110f |
| Paper | `accent-paper` (on the light theme it turns to ink, `light-accent-paper`) | #f6f1e8 (light: #17171a) | #171614 (light: #ffffff) |
| Custom | the owner's hex | 25% toward white | #171614 on light accents, #ffffff on dark |

### Secondary
- **Go Mint** (`mint`, #6fd69a; #2f7d3c inside settings on the light theme): connected, ready, allowed. A status colour, not a second accent.
- **Soft Red** (`danger`, #f08c8c; light theme `light-danger`, #b94242): destructive actions and errors only.
- **Caution Amber** (`amber`, #e3bb70; #8a5a00 inside settings on the light theme): waiting, warning, needs a look.

Task and log states use these three and nothing else: done and connected are mint, waiting and warnings amber, errors danger; a task in progress is plain ink and a cancelled one muted. Older off-token values (#62d393, #f2b44b, #ff6b5b) are overridden inside settings.

### Neutral
- **Abyss** (`abyss`, #0d0d0f): the app ground and the top bar.
- **Sunken** (`sunken`, #131316): the settings navigation column, one step off the ground.
- **Window** (`panel`, #17171a): the raised settings window, the command menu, the composer, option cards in onboarding.
- **Card** (`panel-2`, #1d1d21) gives small standalone panels and onboarding notes a distinct surface. Settings lists share the window background.
- **Raised** (`raised`, #26262b): hover and current-item fill in navigation and menus, the owner's chat bubble.
- **Code Ground** (`code-ground`, #0a0a0c): code blocks in chat, in both themes.
- **Line** (`line`, #2a2a30) and **Strong Line** (`line-strong`, #36363d) separate the composer, menus and other shell surfaces.
- **Ink** (`ink`, #ededf0): primary text.
- **Muted Ink** (`ink-2` and `ink-3`, both #9a9aa5 in dark): descriptions, placeholders, secondary labels. Light theme separates them (`light-ink-2` #5d5d68, `light-ink-3` #6b6b76).
- **Control tokens** (`control-fill`, `control-line`, `control-ink`, `control-muted` and their hover steps): translucent white in dark, solid white and translucent ink in light. Because they are alpha over the surface, a control looks right on the window, on a card, or on the ground without a per-surface variant.
- **Hairline** (`hairline`): the divider between rows and the edge of a card. Fainter than a control's edge on purpose.
- **Well** (`well`): a recessed fill for tool output and inline results.

Sunken, Raised and the light theme's card have no `--color-*` name. They are shell-scoped variables (`--friendly-sunken`, `--friendly-raised`, `--friendly-card`) that exist inside the app shell; the settings window exposes the card as `--settings-card`.

Light theme maps role for role: ground `light-abyss` (#f3f3f5), window `light-panel` (#ffffff), card `light-card` (#fafafb), raised `light-panel-2` (#ececf0), lines `light-line` and `light-line-strong`, ink `light-ink`. It is switched by `data-appearance-theme='light'` on the root element; "match system" resolves to one of the two.

### Named Rules
**The Signal Rule.** The accent identifies the orb, the current location, an active choice, the primary action or a request for attention. Ordinary messages, conversation starters, menu icons and hover states use neutral ink. Use the owner’s chosen accent for an agent unless the owner gave that orb its own colour.

**The Token Rule.** Never write the pink hex, or `rgb(233 77 171 …)`, in a rule. Use `--color-accent` and `--color-accent-rgb`. For ink that must follow the theme use `--color-ink`, `--color-ink-2`, `--color-ink-3` or `rgb(var(--ink-rgb) / a)`. A literal colour is a surface that ignores the owner's settings.

**The On-Accent Ink Rule.** Text on an accent fill is `--color-accent-fg`, never a hard-coded white. Every preset pairs its accent with a dark ink; a dark accent (a dark custom colour, or Paper once it turns to ink on the light theme) supplies a light one. The primary button's colours are asserted by test.

## Typography

**Display Font:** Geist Variable. There is no separate display face.
**Body Font:** Geist Variable (with -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif).
**Label/Mono Font:** Geist Mono Variable (with ui-monospace, Cascadia Code, Consolas, monospace).

**Character:** One sans at a handful of sizes and three weights (400, 500, 600). Hierarchy comes from weight and ink, not from size jumps or tracking. The mono face appears only where the text is literally what a machine reads.

### Hierarchy
- The **greeting** uses weight 600 at `clamp(24px, 2.3vw, 30px)`, with 1.2 line height and -0.025em tracking. It sits beside the active agent’s avatar.
- A **page title** uses weight 600 at 22px in settings and 24px on Projects.
- **Title** (600, 20px, -0.01em): the heading of a sub-page or an editor inside settings.
- **Section** (600, 15px, 1.4): the heading above a group of rows, one step above the row titles it heads. Sentence case, no tracking. A group inside a section (Repeating, Recent reviews, Available tools) steps down to 13px at 600.
- **Row Title** (500, 14px, 1.45): the name of a setting in a row, and option titles in onboarding.
- **Body** (400, 13px, 1.5): descriptions under row titles, help text, table cells. Muted ink. Cap at 62 to 66ch.
- **Body, Chat** (400, 1rem, 1.75): messages. Sized in rem, so it follows the owner's text-size setting (the root is 15, 16 or 17px). Interface text sized in px does not.
- **Control** (500, 13px): button, select and segment text. Primary buttons step to 600.
- **Secondary** (400, 12px, 1.5): the scope line above a page title, timestamps, counters, captions.
- **Label** (500, 11px, 0.06em, uppercase): group labels in the settings navigation. Also the size, without uppercase or tracking, of badges.
- **Mono** (400, 12px Geist Mono): tool names in chips, environment variable names, file paths, counts and times at the end of a row.
- **Keycap** (400, 11px Geist Mono): key hints, set in a small keycap. 10px is the floor for any text; nothing goes smaller.
- **Onboarding** uses 30px step questions and a welcome line that scales from 34px to 42px on desktop. Keep supporting copy short and in muted ink.

### Named Rules
**The Mono Means Literal Rule.** Geist Mono is for text the owner could paste into a terminal or a config file: a key, a path, a model id, a shortcut. Headings, labels and status words are sans.

**The No Serif Rule.** Every heading is Geist, the home greeting included. A serif token is still defined in the theme; nothing in the system calls for it.

**The Sentence Case Rule.** Headings, buttons and labels are sentence case. The settings navigation's group labels are the one uppercase style to reuse.

## Layout

The application fills 100dvh with safe areas applied once at the root. A transparent bar at least 64px tall separates the active agent on the left from navigation on the right. It drops to 56px on phones.

**Conversation.** Centre the writing area and messages in one column up to 760px wide. Keep 24px between turns, or 16px in compact density. An empty conversation puts the greeting just above the composer. Once a conversation starts, the composer stays at the bottom. Follow the newest turn through a resize only when the reader was already at the bottom.

**Settings.** Centre one window up to 1180px wide with 24px minimum side margins. Leave 16px above it and 24px below. Keep navigation between 192px and 236px wide. Use a single column of sections up to 880px wide with 20–36px gutters. Usage, logs, files, work and diagnostics can fill the page. The heading and agent scope stay visible while the owner scrolls. Changing sections starts at the top.

**Projects.** Use a single list up to 1040px wide. Show the project name, members and counts in one row. The empty page leads directly to the creation form.

**Onboarding.** The form is one column on the left, 300 to 388px wide; the orb stage is drawn on a 1408 by 868 design canvas that scales with the window. Only the middle of the form scrolls, and its cards never squash to fit: a long step scrolls. The footer holds the same position on every step, under a hairline rule, so the way forward never moves.

**Responsive behaviour.**
- At 960px and below, navigation uses named icon buttons. Keep the thread title and pending approval count in view.
- Below 900px, onboarding becomes a scrolling column with the orb beside the wordmark. Keep the step actions at the bottom. On tall phones the welcome page also has room for the larger orb.
- Below 768px, settings fills the space under the top bar. A single 44px section picker carries the current page name. Keep the agent scope below it.
- Below 560px, rows can stack the control under its label. Keep a single switch next to its label.
- In a writing area 440px wide or narrower, show the starters in 40px rows. On short screens, allow the row to scroll horizontally. At 430px and below, History lives in the agent menu.
- Layouts are required to hold from 320px to 1440px wide.

**Density.** Compact tightens message spacing to 16px and navigation rows from 32px to 28px. It does not change control height.

## Elevation & Depth

Separate the ground, window and raised controls with neutral tones and hairlines. Reserve shadow for floating surfaces and the composer. Keep panels opaque.

### Shadow Vocabulary
- **Window** (`--elevation-window`: `0 24px 60px rgb(0 0 0 / 0.5), 0 2px 8px rgb(0 0 0 / 0.3)`): the settings window and the command menu. Light theme uses the same geometry in ink at 12% and 6%.
- **Popover** (`--elevation-popover`: `0 12px 32px rgb(0 0 0 / 0.45), 0 1px 3px rgb(0 0 0 / 0.3)`): menus, dropdown panels and the floating cards on the onboarding stage. Light theme: ink at 14% and 8%.
- **Segment Thumb** (`--segmented-thumb-shadow`: `inset 0 1px 0 rgb(255 255 255 / 0.06), 0 1px 2px rgb(0 0 0 / 0.3)`): the chosen segment of a segmented control, and nothing else.
- **Composer** (`0 8px 28px rgb(0 0 0 / 0.28)`; light `rgb(23 23 26 / 0.08)`): the message box, so it reads as resting above the conversation.
- **Focus Halo** (`0 0 0 3px rgb(var(--color-accent-rgb) / 0.2)`): the ring around a focused text field or select inside settings and onboarding. It is a focus state, not elevation.

### Named Rules
**Surface depth.** The window holds flat groups of rows. Use one inset surface when an interaction needs it, such as a code block or a menu.

**The Flat Card Rule.** Cards and rows have no shadow. If something inside the window needs a shadow, it is a popover.

## Shapes

Chips and checkboxes use `--chip-radius` (4px). Buttons and fields share `--control-radius` (6px). Panels and popovers use `--panel-radius` (9px). Windows and the composer use `--window-radius` (12px). Keep avatars, radio marks and status dots circular.

Use the same corner on all four sides of a message. Position and the sender’s name distinguish the two sides of the conversation.

Edges are 1px. Controls use the control line, cards and row dividers the fainter hairline. Dividers inside a card run its full width. Nothing has a thicker border on one side.

**Control size.** Use 32px height by default, 28px for compact actions and 40px in onboarding. Keep the same corner radius.

## Components

### Buttons
Plain and even: the secondary button is the default, and it looks exactly like a select or a field at rest.
- Default buttons are 32px tall with 6px corners, 12px inline padding and a 6px gap between icon and label. Text is 13px.
- **Secondary:** control fill, control line, control ink at weight 500. Hover lifts fill and line one step and brings the text to full ink.
- **Primary:** accent fill, on-accent ink, weight 600, no border. Hover mixes the accent 14% toward white. One per surface: the action the panel exists for.
- **Primary, disabled:** steps back to a plain secondary in muted ink at full opacity. Never a faded block of accent.
- **Danger:** transparent, danger text, a danger line at 36%; hover raises the line to 70% and adds an 8% tint. Destructive actions only.
- **Quiet:** no fill or line, muted ink; hover gains the control fill. For low-stakes actions in a toolbar or row, and the 32px square close button of a window.
- **Disabled (others):** 45% opacity, not-allowed cursor.
- **Compact:** 28px tall with 9 to 10px padding inside cards, composers and toolbars.
- **Onboarding:** the footer's primary and back actions are 40px tall with 14px text (primary 600, back a quiet 500); in-row actions are 28px secondaries.
- Top bar actions have a minimum height of 34px on desktop and 40px on narrower screens. Use muted ink and a neutral hover. A waiting item gets a subtle accent edge and tint.
- **Transition:** 160ms ease on border, background and colour.

### Fields and Selects
- Single-line fields share button geometry and colours. Give placeholder text the muted ink token and let text areas grow with their content.
- **Select:** native select with the appearance removed and one drawn chevron (`--control-chevron`, an inline SVG that swaps with the theme) 10 to 12px from the right edge. A select that is a row's control sits on its label's line, label left and picker right, 320px wide at most.
- **Hover:** the edge lifts toward ink.
- **Focus:** the edge takes the accent and the field gains the 3px focus halo. Outside settings a text field shows a 1px accent outline on its own edge instead of a ring floating outside it.
- **Onboarding:** 40px tall with 15px text; a path field carries its icon inside the box at 12px.
- **Write box:** a text area and its action share one frame, so the button belongs to what is typed. The frame takes the hover and focus edge; the text area inside shows none.

### Segmented Control
A row of words to choose between, for two to four options that fit on one line.
- Set the track on the segmented surface with the control radius, 2px padding and 2px gaps. Settings tracks also have a hairline edge.
- **Segment:** 28px tall, 12px inline padding, 6px corners, 13px at weight 500, muted ink; hover brings the text to ink.
- **Selected:** segmented-thumb fill with the thumb shadow, full ink.
- **Tones:** in permission rows the chosen "allow" segment reads green and "deny" red, text only.
- **Onboarding:** segments are 32px and share the width equally.

### Switches, Checkboxes, Radios
- Use a 34 by 20px **switch** with 4px corners and a 12px square thumb. A checked switch has an accent track and a contrasting thumb. The thumb moves 14px in 140ms and rests halfway for a mixed group.
- A **checkbox** is 16px square with 4px corners. Its tick uses the on-accent foreground, including on custom accents.
- **Radio:** a drawn 16px ring (1.5px, ink at about 35%). Chosen: the ring takes the accent, with an 8px accent dot in settings and a thick 5px accent ring in onboarding. The whole row is the target.
- **Focus:** a 2px accent outline, 2 to 3px off the control.

### Sections and rows
The unit every settings page is built from.
- Give a section a 15px semibold heading, an optional description and one action aligned to the right. Start the list 12px below. Keep sections 32px apart. The shared spacing lives in `src/settings-pages.css`.
- **Fold:** a "show more" line is 13px muted text with a small drawn chevron that turns when it opens, never the browser's triangle. A closed fold adds no gap.
- **Refresh and similar section actions** are ordinary secondary buttons. A page has one accent button for its main action (New skill, Add a server); buttons repeated per row (Grant, Connect) stay secondary.
- Use `.sk-card` to group rows between two horizontal hairlines on the window surface.
- **Row:** 12px by 16px padding, at least 56px tall. Title (14px, 500) and description (13px, muted) on the left; one control, or a small group 8px apart, on the right. Rows are divided by a single hairline.
- **Row that opens a page:** the whole row is the button; hover takes the control fill and a small chevron at the right nudges 2px.
- **Row that opens in place:** the same row with a 14px drawn chevron that turns over (120ms) while its content is open underneath.
- **Row that opens a drawer:** a list of services is one card with a row each: a 32px icon, a 13px name over a muted line, the status at the right and a small drawn chevron at the end. Hover is a 4% ink fill. While its drawer is open the row holds an 8% accent tint.
- **Row you pick:** the whole row is the target, with a radio at the left. The chosen row holds an accent tint at 7 to 8%.
- **Actions on a record:** a remembered item, a fact or a person in a list carries quiet 28px buttons (Edit, Forget, Remove), level with its first line. A note about an action sits under the action, right-aligned, never beside it. A single action that changes a setting stays a secondary button.
- **Record row:** what the item says leads at 14px; its kind, importance, date and tags follow on one 12px muted line, in plain words (no pill around the kind).
- **Key and value list:** a 150px label column in 13px muted, the value left-aligned beside it, 10px by 16px rows. Runtime and Diagnostics share it.
- **Card footer:** Save and Discard sit right-aligned in a 10px by 16px strip at the bottom of the card.
- Explain an empty list in one line. Offer the first action directly when the owner can create an item.

### Chips and Badges
- Use a 4px **chip** with 12px mono text and 2px by 7px padding for literal values such as tool names.
- **Badge:** a pill with a control-line edge, 11px muted text. An accent badge takes the accent for text and a 45% accent edge.
- **Tag:** a pill with an 8% ink fill and 12px medium text, used beside option titles in onboarding.
- The selected theme shows an accent outline and a checkmark. Name the system choice “Match system” so it stays accurate as the system changes.
- Place key hints in a 4px keycap with a control-line edge and 11px mono type.

### Notices
- **Error:** one recipe wherever something fails. Danger text at 13px on a 7% danger tint, a danger edge at 32%, 8px corners, 8px by 12px padding, placed where the failure happened. When there is a way out, the message and an ordinary secondary button share one line (up to 760px wide); the button is not red. Inside a card it sits within the row it belongs to. Rows that fail to load, drawers and dialogs all use it.
- **Needs you:** a similar box in the accent (an accent edge at 35 to 40%, a 6% tint, 8 or 12px corners), with its action as an ordinary button.
- **Caution:** the same box in amber (35% edge, 6% tint) with muted text, used in onboarding.

### Navigation
- **Settings navigation** starts with the agent picker and search field. Group items under Personal, Workspace and Advanced. Keep navigation 192–236px wide with 32px rows, muted labels and one consistent set of icons.
- Mark the active page with a neutral fill, medium weight and a small accent dot.
- The **page header** names the section and the agent it affects, or all agents. A short description explains what changes. Keep the close button at the top right.
- **Sub-pages:** a 28px outlined back button named for where it goes, then a 20px title.
- The **top bar** shows the active agent’s avatar, name or thread title at 16px and status at 12px. History, Projects, Search and Settings have direct controls. Show the inbox when an item needs the owner.
- **Advanced:** the last group is closed behind a toggle in the group-label style, with an outline caret that turns when it opens.
- On phones the current section doubles as the navigation picker. Preserve access to all pages and the agent switcher.

### Menus and the Command Menu
- Menus use the window surface, 9px corners and 5px padding. Items have the control radius. Arrow keys move among enabled choices. Home and End jump to either end. Escape restores focus to the opener and Tab leaves the menu.
- **Search** opens a window up to 720px wide over a plain dim backdrop. Show the search icon, input and a close action in one row. Use familiar icons, sentence-case groups and a neutral fill on the current result. Omit repeated instructions and hide the keyboard legend when space is tight.

### Drawers and Dialogs
- **History** opens from the left, up to 372px wide. Give project links and conversations room to scroll. The connection drawer opens from the right, up to 540px wide. Both share the window surface and a hairline edge.
- **Buttons:** the shared pair: neutral controls at 32px, and one filled accent primary that steps back to a neutral control when disabled.
- **Errors:** the shared error notice.

### Conversation
- **Agent message:** plain text on the ground, no bubble. Name in 13px, time in 12px muted, quiet text actions underneath.
- **Owner messages** align right on the raised surface, with 10px by 16px padding and the panel radius.
- **Composer.** Give the writing line the whole width. Put Add, optional model and mode controls, dictation and Send below it. Use 8px padding, the window radius and a neutral focus ring. The 38px send button uses ink on the active state and a quieter fill when disabled.
- **Conversation starters** are plain, left-aligned text actions below an empty composer. Selecting one puts an editable draft in the field and moves focus there. Sending is always a separate action.
- **Code block:** always dark (`code-ground`), 8px corners, a header strip with the language in 12px mono and a text Copy button, then 12px mono on a 20px line. It stays dark in the light theme because the highlighter's colours are made for a dark ground.
- **Tables:** window surface (`panel`, so they follow the theme), 8px corners, a 4% ink header row, 9px by 12px cells.
- **Cards in chat** (plans, approvals, scheduled work): 12px corners and a 12% ink edge. The edge turns accent only while the card is waiting on the owner.

### Projects
- Lead with the 24px page name and a single create action. Provide a direct route back to chat.
- Use hairlines between projects. Each row has a folder icon, the 15px project name, members and counts. On narrow screens put the counts below the name. Detail panels use the window surface, panel radius and 20px padding.
- **Tabs:** plain text buttons, 36px tall, on a hairline; the selected tab has a 2px accent underline and full ink at weight 500.
- **Controls:** the shared secondary button, field and select.

### Onboarding
The first-run flow uses the same controls at a larger size, beside a stage that holds the orb.
- **Step bar:** four 24 by 4px bars, 4px apart, with "Step n of 4" in 12px beside them. Done bars are ink at 50%, the current bar is the accent, the rest ink at 14%.
- **Option list:** one card on the window surface (control-line edge, 9px corners) of rows divided by hairlines. Each row has the drawn radio, a 14px title and a 13px muted description. What a choice needs opens underneath it, indented to line up with its title. A named group puts its 12px label in the card's first row.
- **Stage:** each step has its own composition, drawn like a selection on a canvas: square hairline boxes with a 7px handle on each corner. Welcome is the bare orb with a lens on its eyes and a small accent window beside it; the model and introductions steps put the orb in a 500px square frame with a portrait window on its top right corner (wide for the model, tall for introductions); the folder step uses a narrow accent frame, faintly tinted, labelled with the folder, under a wide strip window; the voice step is the bare orb with an accent lens on its mouth. Two things never move between steps: the orb's centre and the side card. The stage art is the one deliberate exception to rounded corners in the product: keep it square, and keep the cards and controls beside it rounded.
- The welcome artwork and folder label use 11px mono captions. Keep the index muted and use the accent for the current step.
- **Stage cards:** small floating cards (card surface, 9px corners, popover shadow) say what the current choice means. They all open from one position at one width. In a window under 1024px wide or 780px tall the folder step's approval choice moves into the form, because the stage has no room for it.
- **Footer:** Back on the left, the primary action on the right, in the same place on every step, with a hairline rule and 16px above it. On a narrow screen it sticks to the bottom edge.
- **Voice step:** each voice is an option row with a 28px play button. One small bar indicator in the accent appears on a row only while that voice is speaking. The microphone check is a card in the form under the voices (hairline edge, 9px corners) at every size; the stage holds no control on this step, only a card that shows the sample line while a voice plays.
- **Theme:** standalone first run is always dark and pins its tokens to the dark values. The same flow embedded in settings (640px wide at most) follows the page theme and uses the settings card surface.

## Do's and Don'ts

### Do:
- **Do** reuse section headings, flat lists, buttons, fields, switches, segmented controls and notices across settings.
- **Do** read every colour through a token: `--color-accent` and `--color-accent-rgb` for the accent, `--color-ink`, `--color-ink-2`, `--color-ink-3` and `rgb(var(--ink-rgb) / a)` for text, the control tokens for control surfaces.
- **Do** use the shared corner and height tokens in `src/styles.css`.
- **Do** check every new surface in dark and light, with a non-pink accent, at large text size, in compact density, and with reduce motion on.
- **Do** keep core text at 4.5:1 or better. In the dark theme this is enforced by test for ink and muted ink on ground, window and card; in light it is on you to check.
- **Do** keep state transitions between 120 and 160ms with plain ease, and honour both the reduce-motion setting (`data-appearance-reduce-motion='true'`) and the operating-system preference.
- **Do** draw icons as SVG (inline, or as a mask), including ticks, crosses and chevrons.
- **Do** say whose setting it is: a page header's scope line states one agent or all agents.

### Don't:
- **Don't** put a small uppercase or mono kicker above a heading. The scope line above a page title is information in sentence case, and the navigation's group labels divide a list; neither is a pattern for decorating headings.
- **Don't** give a rounded box a thicker or coloured bar on one side. State is shown by the edge colour all the way round, or by a tint.
- **Don't** use hard offset shadows. The only shadows are the window, popover, segment-thumb and composer shadows above.
- **Don't** use gradient text.
- **Don't** use glass or backdrop blur as decoration. Surfaces are solid; a backdrop is a plain dim.
- **Don't** use Unicode characters as icons.
- **Don't** use the accent for decoration, for marks and icons, for pressed states, for ordinary chat surfaces, or for secondary hover. If it does not pass the Signal Rule it is neutral.
- **Don't** hard-code white text on the accent; use the on-accent token. And don't use the accent as small text on a light surface: pink on white is about 3.4:1.
- **Don't** nest a card in a card, or add a shadow to a card.
- **Don't** add a new control height or corner radius to a single page.
- **Don't** set type below 10px, use a serif, or set headings in the mono face.
- **Don't** add motion beyond state changes. What moves today is a control changing state, a message or panel fading in once (220 to 420ms), and the orb.
