# anima landing

The marketing page and waitlist. Astro, prerendered, with one Vercel function at `/api/waitlist` that writes sign-ups to Airtable so the Airtable key never reaches the browser.

```bash
bun run --filter @animaos/landing dev
bun run --filter @animaos/landing test
bun run --filter @animaos/landing build
```

Without Airtable settings the page works and the form answers "the waitlist isn't open yet" (503).

## Airtable

1. Make a base with a table named `Waitlist` (or set `AIRTABLE_TABLE`) and two fields:
   - `Email`: Email field. Sign-ups upsert on it, so joining twice keeps one row.
   - `Source`: single line text. The `?ref=` query value, or the referrer.
   - Optional: a `Created time` field to see when each person joined.
2. Create a personal access token with the `data.records:write` scope, limited to that base.
3. Copy `.env.example` to `.env` for local dev, or set the same variables in Vercel.

## Vercel

- Import the repo and set **Root Directory** to `apps/landing`. Vercel detects Astro and installs from the workspace root.
- Add `AIRTABLE_TOKEN`, `AIRTABLE_BASE_ID` and, if needed, `AIRTABLE_TABLE` under Environment Variables.
- Set `ANIMAOS_LANDING_SITE` to the public URL once there is a domain (used for canonical links).

## Analytics

Production builds reuse the old marketing site's Umami Cloud website (`92475600-9412-4389-b186-9bd33160041d`). The shared layout loads its pageview tracker; local development does not load it. Accepted waitlist submissions send the `waitlist-signup` event without the email address. Missing or blocked analytics never prevents signup.

## Page design

The landing app imports the [Phosphor design system](../../design/phosphor/README.md) from the repository root. Keep the shared folder available when building. For Vercel projects rooted at `apps/landing`, include source files outside the root directory.

- [Layout](src/layouts/Layout.astro) loads the shared tokens, component styles, local Geist and Geist Mono fonts, licenses and page metadata. [Landing styles](src/styles/landing.css) set the responsive layout.
- The [hero](src/components/Portrait.astro) uses the original [pixel field and face shaders](src/scripts/hero-gl.js) with [Anima key art](public/img/keyart.webp). Move the pointer to part the pixels, pause to see the face, or drag a window and release it to spring back. [Hero interactions](src/scripts/hero.js) pause offscreen. The preview uses the shared wordmark and pixel play and pause buttons. Its messages share one space so the card stays still as it types. On narrow screens the preview follows the main actions. Reduced motion and browsers without WebGL use [stills](src/artwork) captured from the same shaders at one pixel per cell.
- [Example navigation](src/scripts/landing.js) supports keyboard controls and touch swipes.
- [Examples](src/components/Examples.astro) contains nine illustrative conversations. In the first three, visitors can [approve an edit and a separate read](src/components/WindowApproval.astro), [compare a sample route with a list of stops](src/components/CompareFiles.astro) and [switch ferry timetables](src/components/BrowserExample.astro). Decisions, sample data and notes stay in the page until reload. The examples never contact a service, read local files or control a window.
- The [wave animation](src/scripts/wave.js) uses the [Phosphor voice drawing](../../design/phosphor/artwork/motion.js) ahead of the waitlist. It animates silently while visible and stops offscreen or in a hidden tab. Reduced motion and browsers without canvas or JavaScript keep the original still.
- [Waitlist](src/components/Waitlist.astro) uses the [signup script](src/scripts/waitlist.ts). The [API route](src/pages/api/waitlist.ts) handles validation and Airtable writes through the [server helper](src/lib/waitlist.ts).
- TypeScript declarations are emitted to `out-tsc/` to keep generated files out of Astro’s routes.
