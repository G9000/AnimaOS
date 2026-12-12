# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One owner running AnimaOS on their own computer or their own server. Confirmed 2026-12-04: the console must feel safe for a non-technical owner as well as a technical one. Someone who has never seen an API key should be able to set it up and change settings without help; someone who has should not be slowed down.

The owner uses the console daily to talk to their agents, hand them work, approve or deny what they want to do, and adjust how they behave.

## Product Purpose

AnimaOS is an agentic operating system: persistent AI agents, memory, tools and automations in one personal workspace, running on top of the owner's existing operating system. The owner chooses the models, connects the tools and decides how independently agents may work.

The web console (`apps/web`) is where the owner talks to anima, follows its plans, actions and results, and manages it. Success is an owner who trusts what their agents did and can change any setting without wondering what it will do.

## Positioning

It runs on the owner's machine and answers to the owner. No account with the vendor, no data sold, no rules the owner did not set. The owner names the agent and picks the model, local or hosted.

## Operating Context

- First run: browser onboarding after installing the desktop application. Four steps: choose a model source, introduce yourself and the agent, choose the home folder and how much the agent may do there, pick a voice.
- Daily: the main chat with one agent at a time, a Needs-you inbox for approvals, projects, and a settings window.
- Settings are grouped by what the owner is deciding (Personal, Workspace, Advanced), not by daemon feature. Some settings apply to one agent, some to all agents; the window states which.
- Onboarding also appears embedded inside the console, in both light and dark.
- The owner can also reach agents through Telegram and Discord; the console is where those are set up.

## Capabilities and Constraints

- The console is a thin client of the Rust daemon on `127.0.0.1:8080`; execution lives in the daemon.
- Appearance is owner-configurable and every surface must honour it: dark, light and match-system themes; seven accent colours; three text sizes; comfortable and compact density; reduce motion.
- Layouts must work from 320 px to 1440 px wide.
- Unit and end-to-end tests find controls by accessible name and visible copy. Copy, roles and behaviour are product facts; a visual change does not alter them.
- `src/visual-tokens.test.ts` is a contract over palette anchors, contrast, focus, safe areas and motion. It changes only by deliberate decision.

## Brand Commitments

- Name: anima, lowercase in running copy. Product: AnimaOS.
- The pink accent (`#e94dab`) and the dithered orb and portrait art are the brand and stay. Confirmed 2026-12-04.
- Voice: plain, direct, slightly wry. "I'm at your command." "Or don't. Typing works just as well."
- Visual direction, chosen 2026-12-04: the category standard, played straight. Near-black, rounded, softly lit, conventional controls. Linear is the craft benchmark. No quirk layered on top.
- Keep the console quiet and recognisably anima. Avoid generic AI landing-page patterns and iOS styling. Give the conversation, the active agent and decisions that need the owner priority.
- Not commitments, confirmed 2026-12-04 as open to change: square corners, the onboarding arrangement of form left and stage right, dark as the default theme.

## Evidence on Hand

- Product screenshots: `docs/images/*.webp`.
- Brand art: `docs/images/animaos-banner.png`, `design/generated*.png`, `design/design.pen`.
- No testimonials, customer names, benchmarks or pricing exist. Do not invent them.

## Product Principles

1. The owner is in charge. Every screen makes it obvious what the agent may do and how to change that.
2. Plain words first. A setting is named for what the owner is deciding; the technical term is secondary.
3. Advanced is available, never in the way. Technical controls sit one step back, not in a non-technical owner's first view.
4. Say what happened. State, scope (this agent or all agents) and consequences are visible, not implied.
5. One vocabulary. The same control looks and behaves the same on every page.

## Accessibility & Inclusion

Core text meets WCAG AA contrast (4.5:1) in every theme; this is enforced by test. Keyboard focus is always visible. Reduce motion is an owner setting as well as an operating-system preference, and both are honoured.
