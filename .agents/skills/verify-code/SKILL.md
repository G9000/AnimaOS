---
name: verify-code
description: Check a code change in AnimaOS Kit before calling it done. Use after editing Rust, TypeScript or React here, when asked to verify, review or clean up code, and when lint reports anima/no-use-effect or anima/no-comments.
---

# Verify code

Work is done when the checks for the changed area pass in the current tree and the changed behavior was seen working. Passing lint alone proves neither.

## Steps

1. Read your own diff with `git diff`. Remove dead code, unused options, duplicate helpers and anything the request did not need. Leave other people's edits alone.
2. Run `bun run lint`. It enforces the code standards below. CI runs the same check, and so does a pre-commit hook that `bun install` sets up. Never bypass the hook with `--no-verify`.
3. Run the checks listed under "Verification" in `AGENTS.md` for each changed area.
4. For a bug fix, confirm the new test fails without the fix. For a feature, test the behavior a person would notice, not the internals.
5. Exercise the real path once: open the changed screen, call the changed route or run the changed command. Say so if you could not.
6. Report what ran, what it showed and what was not checked. Quote failures. Never describe a skipped check as passed.

## React without effects

New `useEffect`, `useLayoutEffect` and `useInsertionEffect` calls fail lint.

| Need                                   | Use                                                                |
| -------------------------------------- | ------------------------------------------------------------------ |
| A value from props or state            | Compute it during render                                           |
| Respond to a click, key or submit      | Do it in the event handler                                         |
| Reset state when an item changes       | Give the component a `key`                                         |
| Follow a browser API, store or stream  | `useSyncExternalStore`                                             |
| Measure, focus or attach to an element | A ref callback that returns its cleanup                            |
| Load data                              | An existing data hook, or a store read with `useSyncExternalStore` |

Do not hide an effect inside a new wrapper hook. When you change a file that still has effects, remove the ones your change touches.

## Comments

Code should explain itself through names, types and tests. New comments fail lint unless they give a reason the code cannot show:

```ts
// Why: Telegram repeats an update until the next poll confirms it.
```

Keep it to two lines and 160 characters. Do not add `Why:` to a comment that only describes the code. Delete the comment instead. Tool directives, Rust `///` docs and JSDoc under `packages/` are allowed, because they feed help text and published docs.

## Limits for older code

`tools/code-standards/baseline.json` records how many effects and comment lines each older file still has. A file may not go above its number, and a new file starts at zero.

- After removing some, or moving a file, run `bun run standards:update` to save the lower numbers.
- Never raise a number by hand or turn off an `anima/` rule. The check rejects both.
