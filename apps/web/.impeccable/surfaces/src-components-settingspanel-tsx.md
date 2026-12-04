---
version: 1
slug: "src-components-settingspanel-tsx"
primary_target: "src/components/SettingsPanel.tsx"
related_targets: ["src/components/onboarding/CompanionSetup.tsx","src/components/WorkspaceShell.tsx"]
---

# Console surfaces: settings, onboarding, chat shell

Scope: the settings window, the onboarding flow, and the chat shell of `apps/web`. Mode: Operate.

Audience and job: one owner, technical or not, talking to their agents and changing how they behave. Task: find a setting, understand whose it is (this agent or all agents), change it with a control that behaves like every other control.

Constraints: copy, roles and behaviour are fixed by tests. Every surface honours dark, light and match-system themes, seven accents, three text sizes, two densities and reduce motion, from 320 px to 1440 px. Pink and the orb stay.

## Direction contract

THESIS: The console is quietly obvious: the conventional dark desktop-app window at Linear's level of finish. It refuses its own old arrangement, a flat grey box of ruled lists and mismatched buttons.

OWN-WORLD: Near-black neutral ground (#0d0d0f). One raised window (#17171a, 14px radius, soft offset shadow). Sections are grouped cards (#1d1d21, 12px radius) with single inset dividers. Controls share one shape (#26262b, 8px radius, 32px high). Geist everywhere, Geist Mono for key hints. Pink only on the orb, the current-item marker, the primary action and the focus ring. Light theme keeps the structure on neutral cool whites.

STORY: The owner sees which page they are on and whose settings these are, scans grouped rows, and changes one thing without wondering what the control will do.

FIRST VIEWPORT: App top bar. Settings window inset below it. Left nav 250px, a step darker: agent picker, search, grouped links, current item as a filled pill with a pink dot. Right column: scope line, 28px title, subtitle, then section cards with 56px rows, labels left and controls right on one line. Primary action sits top right of the page it saves.

FORM: The category standard, chosen by the owner on the decision page over the dealt directions; benchmark Linear. seed:5d5db72a53c77768. Signature interaction: none added; the craft is consistency. Motion: 150 to 200 ms state transitions only.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Unresolved

Open after the finish review (third pass, then a narrow fourth):

- Onboarding stage: the original per-step compositions are back (square frames, corner handles, numbered captions, per-step portrait crops) at the owner's request, with the orb's centre and the side card held in one place. This is a deliberate exception to rounded corners; do not round it again. Not reviewed independently.
- Onboarding, desktop voice step: the microphone check sits in the form under the voices, which leaves about 170px above the pinned footer at 1440x900. Not reviewed independently.
- The workflows block under the messages is 20px inside the composer's edges only when the main chat fails to load (the column is 760px outside main-chat mode, 808px inside it). Not changed.
- Not seen rendered in a capture: the enabled "Connect" primary in the connection drawer, and the Conversation group's icon in the command menu.
- Older sheets still carry drift the documenter listed (eyebrows, one-sided accent bars, text glyphs as icons, backdrop blur, sub-10px type).

Open after the settings page-by-page pass (`src/settings-pages.css`), which was checked on sample data, not on a real workspace:

- Tools: the "Registered tools and runtime details" panel is still inset inside once opened.
- Diagnostics: the log filter chips are not the segmented control used elsewhere; log-level words stay mono capitals on purpose.
- Skills: the editor's buttons read Preview, Save skill, Cancel because that is their order in the markup.
- Files: the file list was not restyled.
- Copy, not layout: "1 agents" (Usage), "1 external servers" (bundles), "Expired at a restart" (Permissions).
- `WorkspaceCapabilities.tsx` throws when the capabilities reply has no `tools` list, which blanks the Tools page.
- Light theme was looked at on Skills, Tools, Memory, Automations and Diagnostics; 390px on Skills, Tools, Memory, Automations, Work, Model and Diagnostics. The other pages were not checked in those two modes.
- The console browser suite cannot run here as shipped (no Playwright browser installed). On the installed Chrome, tests that open the main chat fail on fixture endpoints the fixture does not answer (`POST /api/agents/companion/main-chat`, `GET …/workflows`), with or without this pass.
