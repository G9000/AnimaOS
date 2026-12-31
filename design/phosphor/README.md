# Anima · Phosphor

Open [index.html](index.html). The guide works offline with the folder intact. No install, server or account is needed. The standalone HTML can be moved by itself.

The [screen index](index.html#overview) opens with 15 groups. Choose a group to scan its screens or search by task, screen, source filename or design frame. The thumbnails use the same markup as the interactive previews. There are 258 screens and states, 74 component examples and 80 pixel SVGs.

The previews use fictional content and local interactions. Edits stay in the current example. Downloads contain sample data or design assets. The guide cannot change a workspace, grant access, contact a provider, request a microphone, message anyone or control the desktop app.

## Find an example

| Page                                            | What to try                                                                                                                                                                                                            |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Screens](index.html#screens/welcome)           | Use the two welcome choices, then switch between Fit and Phone. Reset restores the example. Expand opens a larger view and Escape closes it.                                                                           |
| [Conversation](index.html#screens/conversation) | Review a quote, compare the [draft](index.html#screens/mail-review) with the [changed source](index.html#screens/quote-changed), or explore the [split preview](index.html#screens/artifact).                          |
| [Rich replies](index.html#screens/rich)         | Inspect a diagram and its source. [Expand the diagram](index.html#screens/diagram), zoom in or save a PNG. Find the reading controls in [Appearance](index.html#screens/appearance).                                   |
| [Voice](index.html#screens/voice-settings)      | Preview the silent waveform with Ming, switch to Kokoro for a simulated download, or try the browser voice.                                                                                                            |
| [Update ready](index.html#screens/update-ready) | Defer the reminder or choose Restart to update. Open View tasks and finish the sample task to see the reload prompt.                                                                                                   |
| [Components](index.html#components)             | Explore nine families of controls, including [fields](index.html#components/fields), [states](index.html#components/feedback) and all 29 [chat-kit parts](index.html#components/chat-kit). Copy HTML for each example. |
| [Icons](index.html#icons/key)                   | Search by use, inspect the pixel grid, test compact sizes and save or copy a drawing. Isolate each color in the API key.                                                                                               |
| [Color](index.html#color)                       | Copy a hex value or CSS variable. Use Anima pink for the brand and the lighter action color for primary buttons.                                                                                                       |
| [Type and layout](index.html#type)              | Set a phrase at each product size and inspect spacing, corners and motion.                                                                                                                                             |
| [Artwork](index.html#artwork)                   | Get the original layers, wordmark and emblems. Play or stop the silent voice waveform.                                                                                                                                 |
| [Studies](index.html#references/welcome)        | Compare the 13 original screen studies and open the onboarding walkthrough, storyboard or flow diagram.                                                                                                                |
| [Coverage](index.html#coverage)                 | Filter the source index by section, filename, frame ID or relationship. Open a row to see the corresponding design.                                                                                                    |
| [Asset files](index.html#files)                 | Browse the file list and save the complete SVG pack.                                                                                                                                                                   |

In Screens, press `/` to focus search. Use the arrow keys to browse results and Enter to open one. Left and right move between examples when focus is outside the sample and form controls. Related examples below each screen lead to alternate choices, recovery and empty states. The Sources link opens the matching coverage records.

## Decisions and scope

Use a true-black canvas, flat colors, a lettering-only wordmark and compact 3 px corners. A rose bottom edge and a change of fill indicate keyboard focus. Pair status colors with text or an icon. The framed eyes and enlarged detail belong to onboarding. The chat stays free of portrait artwork.

[Set up Anima](index.html#screens/workspace) and [Open workspace](index.html#screens/open) are the two starting paths. A returning workspace can [resume its conversation](index.html#screens/history) without repeating model setup. The order of setup steps and the default permission are illustrative. The original studies document earlier options and may differ from the current examples. The [first reply walkthrough](references/anima-first-reply-flow.html) and its [storyboard](references/anima-first-reply-storyboard.png) show the current setup: one permission row, a real reply from the model before anything is created, and a first chat that Anima opens.

## Console integration

The [React console](../../apps/web/DESIGN.md) imports [tokens.css](tokens.css) directly. [The console theme](../../apps/web/src/phosphor.css) maps the palette to ui-sdk and the existing controls, including light mode and custom accents. The `.ph-dark` scope keeps standalone setup and highlighted code legible in either theme. The [icon component](../../apps/web/src/components/PhosphorIcon.tsx) uses the original SVG files and the compact drawings where available.

Welcome uses the original framed eye artwork. **Try a task** is available from empty chat and model setup. Keep the current app behaviour and recovery paths when applying an illustrative screen.

## How coverage is counted

The [CSV](downloads/ui-coverage.csv) contains 543 links. Each link identifies an input and where to inspect it. Several sources can share an example. Additional states of a shared component have their own links. This is a design inventory for the web console, shared UI primitives and saved design material. It does not measure deployed implementation or test every combination of live data.

| Inputs                                                             | Links |
| ------------------------------------------------------------------ | ----: |
| Console destinations, including 17 settings sections               |    25 |
| Web and shared UI source files                                     |   214 |
| UI studies for retired or proposed components                      |    11 |
| Stylesheets                                                        |    33 |
| Top-level design-board frames, including dividers and studies      |   121 |
| Nested board states, including 29 chat parts and 23 setup variants |    52 |
| Additional states of shared components                             |    49 |
| Saved journey images                                               |    18 |
| Product captures for the earlier landing study                     |     8 |
| Onboarding recovery scenarios                                      |    12 |

An **Example** links to the matching UI. **Related** points to another state of a shared component. **Adapted** records an earlier treatment in the current visual language. **Index** marks a divider, map or shared section. **Study** identifies a retired or proposed UI component, one of its states or a brand application.

UI studies keep their filenames for search. Their examples work without those app files. When a component ships, move its entry from `studies` to `files` in [audit-map.json](audit-map.json) and regenerate the index.

## Reuse a control

Keep [tokens.css](tokens.css), [components.css](components.css), [patterns.css](patterns.css), `brand/`, `artwork/`, `fonts/` and `icons/` together. Load the three stylesheets in that order. The component styles use the `ph-` prefix. Copied examples use paths relative to this folder. Adjust the image paths if you move the HTML.

```html
<link rel="stylesheet" href="tokens.css" />
<link rel="stylesheet" href="components.css" />
<link rel="stylesheet" href="patterns.css" />

<button type="button" class="ph-button ph-button--primary ph-button--next">
  Continue
  <img src="icons/right.svg" width="16" height="16" alt="" />
</button>
```

Copied HTML contains the example’s starting state with relative asset paths. Keep the `ph-scene` wrapper for responsive layouts. Attach your own application logic. The preview uses `data-go` for other examples and `data-act` for local interactions.

[Shared markup](library/parts.js) powers the product examples and [component sheets](library/specimens.js). [Screen groups](library/screens.js) define IDs, labels and neighboring previews. [Browser controls](library/browser.js) handle search, the index and navigation. [Local interactions](library/controls.js) handle the demonstrations. [The catalog](catalog.js) records icon grids, use cases and artwork.

## Draw and place icons

Use the [SVG set](downloads/anima-pixel-icons.zip) or individual files in `icons/`. The [contact sheet](references/anima-pixel-icons.png) shows all 78 designs and both compact variants.

- Use `key-small.svg` or `computer-small.svg` at 16 px and their standard drawings at 24 px. Double the matching source for 32 or 48 px. Most action glyphs use a 16 px grid. The expand arrow starts at 12 px.
- Keep pixel edges on the grid. Preserve transparent openings and scale in whole multiples. For a pink action button, darken the image with the primary button style.
- Keep the visible label and set `alt=""` on its decorative icon. Give icon-only controls an accessible name and at least a 44 px touch target.
- When replacing the key, keep its five color controls and the archived SVG set in sync with the original.

## Check and update the guide

In the repository, run `node design/phosphor/audit.mjs` from the project root. The audit needs the console sources, the design board, the saved captures and the walkthrough. It checks the mapped inventory, named frames and state IDs, screen links, distinct layouts, component targets, local assets and generated files. The guide and bundle command also work from an extracted source ZIP.

For a new screen, add its metadata and related designs to [screens.js](library/screens.js), register a renderer in the matching library file and update [the map](audit-map.json). For a new script, include it once in [index.html](index.html) before the guide initializes. Both the offline bundler and the audit use that list.

After reviewing a mapping change, run `node audit.mjs --write` from this directory and then `node audit.mjs` to verify the generated index and CSV. Recheck narrow and wide layouts, keyboard actions, touch targets, links and downloads whenever their behavior changes.

## Update the offline files

After replacing reusable assets or styles, run `node bundle.mjs` in this directory. It refreshes `downloads/offline.js` from the source files so local browsers can save and copy the exact bytes. Keep the ZIP in `downloads/` in sync when changing SVGs. The editable guide opens large reference documents in a separate tab when launched directly from disk.

To create a separate single-file edition with all the screens and references embedded, run `node bundle.mjs path/to/new-file.html` with a new output filename. The standalone edition can be moved on its own. It also supports saving the large reference files directly.

## Artwork and references

[Anima](brand/anima-wordmark.svg) is the lowercase, lettering-only wordmark. Keep it on true black. The framed eye strip, handles and 4× detail belong to onboarding. Keep chat free of the portrait.

The [original Phosphor moodboard](references/anima-phosphor.png), its [interactive version](references/anima-phosphor.html) and the `study-*.webp` files record earlier console explorations. The early board predates the updated onboarding and field styles. Use the current components and pixel icons for new work. The [storyboard](references/anima-onboarding-storyboard.png), [diagram](references/anima-onboarding-flow.svg) and [editable Mermaid source](references/anima-onboarding-flow.mmd) accompany the walkthrough. The walkthrough also opens directly at [inputs](references/anima-onboarding-flow.html#inputs) and [icons](references/anima-onboarding-flow.html#icons).

[Voice motion](artwork/motion.js) draws the rose waveform on a canvas with `drawPhosphorVoice(canvas, elapsedMilliseconds)`. Show the still image at rest. The guide starts animation only on request and stops when the section is hidden.

[Geist](fonts/geist-LICENSE.txt) and [Geist Mono](fonts/geist-mono-LICENSE.txt) are local variable Latin fonts. Retain both license files when redistributing the fonts.
