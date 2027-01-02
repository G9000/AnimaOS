# AnimaOS Kit agent guide

## How to work

- Identify the requested result and how to check it. For questions, diagnosis, plans and reviews, inspect and report. For changes, trace the affected path, implement the fix and verify the outcome. Preserve the goal through side questions and incorporate corrections.
- Check the working tree and applicable instructions before editing. Preserve unrelated edits, including changes in the same file. Keep commits and publication within the authorized scope.
- Resolve routine details from the code and existing tests. Ask a focused question only when the answer changes correctness, scope or authority. Continue independent work while waiting.
- Respect prior authorization. For an external, destructive or broader action that still needs approval, prepare a reviewable result first. After an uncertain effect, check the resulting state before retrying.
- Within system and developer constraints, explicit user instructions take precedence over skill guidance. If a skill blocks work, link its `SKILL.md`, quote the relevant instruction and explain why it applies.
- When permitted and useful, delegate independent tasks with clear ownership. Verify the combined result yourself.
- Report meaningful progress and blockers. Lead the final response with the result, then give evidence, limits and any decision still needed. Distinguish local checks, live provider behavior and deployed behavior.

## Where changes belong

| Area                        | Responsibility                                                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core-rust/crates` | Reusable engine, memory, scheduling, swarm and embeddable harness. Keep `anima-core` independent of HTTP frameworks, databases and host runtimes. |
| Other `packages/*`          | Libraries, runtime ports and shared tooling. Keep `sdk`, `cli` and `ui` thin. Execution stays in Rust.                                            |
| `hosts/rust-daemon`         | Runnable API, persistence and connector lifecycle, including Telegram polling, pairing, delivery and recovery.                                    |
| `hosts/anima`               | Installable supervisor, tray, updater and terminal check-up (`anima doctor`). Only runnable backends belong under `hosts/*`.                      |
| `apps/*`                    | Web console, end-to-end tests and Astro sites.                                                                                                    |
| `tools/workspace-dev`       | Host selection, ports and process orchestration. `rust` is the only supported host. Keep host details out of clients.                             |

### Design

`design/phosphor` is the source of truth for how Anima looks. Read `gold.js` there before any UI work: it lists the rules, what the owner approved and what was tried and dropped. Change the design there first, following "Keep it current" in its `README.md`. Only the owner's own yes makes a screen approved.

### Web console UI

Before using ui-sdk, follow the `ui-sdk` skill if installed and read `node_modules/@ui-sdk/react/docs/llms.txt` from `apps/web`. To build a new component, also search `node_modules/@ui-sdk/react/docs/core.md` by heading and read `rendering.md` in the same directory.

### Agent behavior

Trace a representative request through the runtime before tuning instructions. Keep policy in code. Check what reaches the model with custom identities, restricted tools and the final tool-free reply. Keep each rule in one place.

- `packages/core-rust/crates/anima-core/src/default_personality.md` supplies the fallback voice. An accepted `SOUL.md` replaces the saved personality for the run. Project files such as `AGENTS.md` supply working conventions.
- `packages/core-rust/crates/anima-core/src/runtime.rs` assembles model requests. The daemon admits files, scopes tools and supplies run-specific instructions. Preserve approval checks, source boundaries and the separation between transient context and saved state.

## Dev workflow

Run from the repo root. Prefer Bun scripts. Check each workspace's `package.json` for supported scripts before using `bun run --filter <workspace-name> <script>`.

- `bun dev` starts the Rust daemon and web console, then opens an approved owner page. Use `bun dev --console` to reopen it or `--no-open` for a manual link. The console uses `127.0.0.1:8080`. The daemon restores Telegram connectors without a separate gateway or token environment variable.
- Other root scripts include `bun run daemon`, `bun run rust:build`, `bun run dev:docs` and `bun run dev:all`.

## Code standards

A pre-commit hook and CI reject changes that break these. Do not bypass them with `--no-verify`. Before calling a code change done, follow `.agents/skills/verify-code/SKILL.md`.

- Add no React effects.
- Add no comments unless the reason cannot live in the code. Then write `Why: ...` in at most two lines.
- Older code has limits in `tools/code-standards/baseline.json`. They only go down. Save lower ones with `bun run standards:update`.

## Verification

Cover meaningful behavior and regression risks. Run focused checks while iterating, then the applicable checks below in the current tree. Investigate failures and report any remaining gaps. Claim completion only when the required checks pass.

| Changed area               | Checks                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Rust core or host          | `bun run rust:test` covers core, daemon and packaged supervisor. Use `bun run rust:lint` for formatting and lint checks. |
| Launcher or host selection | `bun run --filter workspace-dev test`                                                                                    |
| TypeScript package         | Run the workspace's `test`, `build` and `typecheck` scripts.                                                             |
| Astro docs                 | `bun run --filter @animaos/docs build` or `bun run --filter @animaos/contributor-docs build` for each affected site.     |
| Workspace-wide             | `bun run build`, `bun run test`, `bun run typecheck` and `bun run lint`                                                  |

### Build and test hygiene

- Use wrapped Rust commands. Validation shares the absolute `target/cargo/validation` even with a running Windows daemon. Avoid per-feature or relative target paths. Existing explicit external targets are outside automatic cleanup.
- The combined `target/cargo` ceiling is 64 GiB in the main checkout and 32 GiB in each worktree. `ANIMA_RUST_CACHE_BUDGET_GIB` can lower it only. The wrapper checks before, every 15 seconds during and after runs, reclaims inactive outputs and stops over-budget builds. Never bypass the limit or delete individual Cargo bookkeeping files.
- On Windows the wrapper starts Rust builds one at a time across checkouts and waits for free memory. Let a waiting build wait; do not bypass it with raw `cargo`.
- Check `bun run rust:cache:status` and run focused checks sequentially under pressure. Use `bun run rust:cache:clean` for explicit full cleanup only after users of the cache stop.
- After your pull request merges, preview with `bun run worktrees:status`, then run `bun run worktrees:clean` from the main checkout. It keeps worktrees with unmerged, uncommitted or private files. Do not force-remove what it keeps.
- `tools/workspace-dev/scripts/run-task.ts` owns and cleans each invocation's OS-temp `anima-task-*` directory. Keep reports under the configured `test-output` paths. After recording results, verify exact paths and active users before removing task-owned scripts, logs, screenshots and snapshots, including leftovers from interrupted runs. Leave download caches alone.
