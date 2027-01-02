---
title: Packaged Anima
description: The installable anima program, its commands, how it supervises the daemon, and how releases and updates work
---

`hosts/anima` builds the installable `anima` program (Bun workspace `anima`, Cargo package `anima`). It embeds `anima-daemon` as a library, embeds the built web console in release builds (the `bundled-ui` feature), and adds a supervisor, a tray / menu-bar icon (macOS and Windows) and a self-updater. Contributors keep using `bun dev --host rust`; the packaged program is what end users install.

Releases are built for **macOS on Apple Silicon** (`aarch64-apple-darwin`) and **Windows x64** (`x86_64-pc-windows-msvc`). Only `hosts/anima` ships; `anima-daemon` is not published on its own (`dist = false`).

## Install

For the per-user Windows x64 setup wizard, see the [native installation guide](https://github.com/G9000/AnimaOS/blob/main/docs/companion/installing.md). The following shell commands install the portable release.

macOS:

```bash
curl -LsSf https://github.com/G9000/animaos/releases/latest/download/anima-installer.sh | sh
```

Windows (PowerShell):

```powershell
irm https://github.com/G9000/animaos/releases/latest/download/anima-installer.ps1 | iex
```

The installers come from cargo-dist and put `anima` in dist's default location (`~/.cargo/bin`). They cannot run commands afterwards, so they end with `Run 'anima setup' to finish installing Anima.`

`anima setup` asks for the workspace folder, the port and whether to start at login, and offers to import provider API keys found in your shell (a login-started Anima never sees the shell environment). It then starts Anima and opens the console. It is safe to re-run. `--yes` accepts the defaults and `--workspace <path>` names the folder.

Imported keys reach chat and the other model calls. Memory embeddings and speech-to-text still read the environment variable, so if you use them, set the variable in your login environment as well.

Until `anima setup` has chosen a workspace, `anima`, `anima start` and `anima supervise` refuse to run and say ``Anima isn't set up yet. Run `anima setup` first.`` Anima also won't start its server in a workspace that is your home folder, contains `~/.animaos-swarm/` or is inside it, or that does not exist or is not a folder.

## Commands

| Command                                        | What it does                                                                 |
| ---------------------------------------------- | ---------------------------------------------------------------------------- |
| `anima`                                        | Start Anima if needed, then open the console                                 |
| `anima setup`                                  | First-run questions; safe to re-run. `--yes` accepts the defaults            |
| `anima status`                                 | Running / stopped, version, address, workspace, connectors, update available |
| `anima doctor [--plain] [--still]`             | Check-up screen: health, usage, what is available and activity (below)       |
| `anima start` / `stop` / `restart`             | Start or stop the server; the tray stays                                     |
| `anima quit`                                   | Stop everything, including the tray                                          |
| `anima autostart on` / `off`                   | Start at login, or not                                                       |
| `anima logs [-f]`                              | Recent output of the server log (`logs/anima.log`, last 200 lines)           |
| `anima check-update`                           | Ask the running supervisor to check for an update                            |
| `anima update`                                 | Install the ready Windows package or fetch the latest portable release       |
| `anima config get [key]` / `set <key> <value>` | Read or change `workspace`, `port`, `control-port`, `updates.check`, `experiments.live` |
| `anima run`                                    | Run the server in the foreground, with no tray and no supervision            |
| `anima supervise [--background] [--no-tray]`   | Run the supervisor (what autostart launches)                                 |

`stop`, `restart`, `quit` and portable `update` accept `--now` to skip waiting for running work. Windows setup always waits for work to finish.

### `anima doctor`

`anima doctor` (`hosts/anima/src/doctor/`) draws its screen with Ratatui and is a client like any other: it reads the daemon's HTTP routes with the packaged admin token and keeps no state. Its look follows `design/phosphor/terminal.html`.

- `data.rs` turns the daemon's answers into what each page says. Every field is optional, so an older or newer daemon still gets a page.
- `app.rs` holds what is open and chosen, and turns keys and clicks into questions for the daemon.
- `screens.rs` draws the four pages, once for 100 by 30 and once for 80 by 24.
- `server.rs` asks the questions. It writes only when the owner starts Anima, pauses or resumes an automation, or tests a model.

`--plain`, or output that is not a terminal, prints lines instead. The exit code is `0` when all is well, `1` when something needs the owner and `3` when Anima is not running.

## On-Disk Layout and Config

Everything lives under `~/.animaos-swarm/` (`hosts/anima/src/paths.rs`, folders created private, mode `0700` on Unix):

| Path                           | Contents                                                                                                                                                          |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config.toml`                  | `workspace`, `port` (default 8787), `control_port` (default 8788), `autostart` (default false), `[updates] check` (default true). Written atomically, mode `0600` |
| `control-token`, `admin-token` | Bearer tokens for the supervisor control API and for the daemon's owner API                                                                                       |
| `data/`                        | The daemon's stores (below)                                                                                                                                       |
| `logs/`                        | `anima.log` (rotated at 10 MiB, 3 files kept)                                                                                                                     |
| `run/`                         | `update-pending.json`, `update-failed.json` and `update-data/` during an update; `update-data-replaced/` after a rollback                                         |

Autostart is a per-user LaunchAgent `~/Library/LaunchAgents/dev.animaos.anima.plist` (label `dev.animaos.anima`) on macOS and the `AnimaOS` value under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` on Windows. The CLI, the tray and the console (`PUT /api/system/autostart`) all change it the same way, one at a time, together with `autostart` in `config.toml`.

## What the Supervisor Gives the Daemon

`anima supervise` runs the server as a child (the same program, `anima run`), restarts it on crashes with backoff, and exposes a control API on `127.0.0.1:{control_port}` with `GET /v1/status`, `POST /v1/actions/{action}` and `PUT /v1/autostart`, every request needing `Authorization: Bearer <control-token>`. The CLI and the daemon's `/api/system` relay both drive it. Stop, Restart, Quit and Update first ask the daemon to drain (see [Operations](/hosts/rust-daemon/ops/#drain-shutdown-and-the-supervisor-relay)).

The environment handed to the daemon (`hosts/anima/src/server_env.rs`; values already set in the process environment win):

| Variable                                              | Value                                                                                                                                   |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `ANIMAOS_RS_HOST` / `ANIMAOS_RS_PORT`                 | `127.0.0.1` / the configured port (8787)                                                                                                |
| `ANIMAOS_WORKSPACE_ROOT`                              | the configured workspace                                                                                                                |
| `ANIMAOS_RS_CONTROL_PLANE_FILE`                       | `data/control-plane.json`                                                                                                               |
| `ANIMAOS_RS_HISTORY_SQLITE_FILE`                      | `data/history.sqlite`                                                                                                                   |
| `ANIMAOS_RS_PROVIDER_KEYS_FILE`                       | `data/provider-keys.json`                                                                                                               |
| `ANIMAOS_RS_MEMORY_SQLITE_FILE`                       | `data/memory.sqlite` (skipped if `ANIMAOS_RS_MEMORY_FILE` is set)                                                                       |
| `ANIMAOS_RS_MEMORY_EMBEDDINGS_SQLITE_FILE`            | `data/embeddings.sqlite`                                                                                                                |
| `ANIMAOS_RS_MEMORY_EMBEDDINGS_CACHE_DIR`              | `data/embeddings-cache` (only if a memory file variable is set; otherwise the daemon picks the same directory)                          |
| `ANIMAOS_RS_CHECKPOINT_ROOT`                          | `data/checkpoints` (Windows only)                                                                                                       |
| `ANIMA_ALLOWED_UI_ORIGINS`                            | `http://127.0.0.1:<port>,http://localhost:<port>`                                                                                       |
| `ANIMA_PUBLIC_BASE_URL`                               | `http://127.0.0.1:<port>`                                                                                                               |
| `ANIMAOS_RS_KEYCHAIN_NAMESPACE`                       | `installed`                                                                                                                             |
| `ANIMA_LOCAL_ADMIN_TOKEN_FILE`                        | the path of `admin-token` (a path, not the token, because the environment of a process is readable by other processes of the same user) |
| `ANIMA_SUPERVISOR_URL`, `ANIMA_SUPERVISOR_TOKEN_FILE` | the control API address and the path of `control-token`                                                                                 |

Because `ANIMA_SUPERVISOR_URL` is set, the daemon accepts only the configured origins for owner actions, not the dev origins on port 4200.

## Stop vs Quit

- **Stop** turns the server off. The tray icon stays, shows "Stopped", and has a Start item.
- **Quit** exits everything, tray included. Anima returns at next login (if autostart is on) or when you run `anima`.

Restart, Stop, Quit and Update wait for running tasks first. The tray and console offer **Cancel**. The console also offers an immediate action where the host supports it. Stop, Restart, Quit and Cancel can abandon update preparation before shutdown.

Choose **Open Console** from the tray or run `anima` once to sign in. The console exchanges a single-use code valid for 15 seconds for a signed HttpOnly cookie and a token in the console origin's local storage. Private reads and actions require both. A bookmark in the same browser profile works across restarts for 30 days. Anima renews the cookie during use, at most once per day under normal conditions. After a new sign-in, waiting tabs on the same origin automatically check access again. **Settings → System → Forget this browser** clears this profile's session.

If the console reports that a launch link was already used, something else traded it first and may hold a session. The code passes through the program that opens the browser and the browser's history, so a same-user process watching at the right moment can still take it. To end every session, quit Anima, delete `~/.animaos-swarm/admin-token`, and start it again.

Agents need owner approval to run `anima stop|quit|restart|check-update|update|config|autostart|setup|start|supervise`, the Windows update helper, or any command that names `/api/system` (in any path spelling), the supervisor's actions, or its control port on any host spelling (`127.0.0.1:8788`, `127.1:8788`, `[::1]:8788`, or the port in `ANIMA_SUPERVISOR_URL`). Reading Anima's token, config or provider-key files, the `~/.animaos-swarm` folder as a whole, or a browser's profile and cookie stores (Chrome, Chromium, Edge, Brave, Firefox, Safari) also needs approval, even when nothing is sent anywhere. The supervisor hands the server its tokens as file paths, not values, so they don't show in the process list.

## Side by Side with `bun dev`

|                    | Installed `anima`        | `bun dev --host rust`                               |
| ------------------ | ------------------------ | --------------------------------------------------- |
| Console / API port | 8787 (control port 8788) | 8080                                                |
| Data               | `~/.animaos-swarm/data/` | by default `~/.animaos-swarm/data/` too (see below) |
| Keychain namespace | `installed`              | none (historical service names)                     |

Ports and credential-store items never collide. **Data does by default**: `tools/workspace-dev` points the dev daemon's control-plane file at `~/.animaos-swarm/data/control-plane.json`, which is the installed program's file, so `history.sqlite` and `memory.sqlite` beside it are shared too. If both could run against one folder, give the dev daemon its own `ANIMAOS_RS_CONTROL_PLANE_FILE` (and `ANIMAOS_RS_PROVIDER_KEYS_FILE`) or use `ANIMAOS_DEV_EPHEMERAL=1`. A Telegram bot can only be connected to one copy; the other shows "This bot is already connected somewhere else."

## Updating

### Windows setup installations

Signed Windows x64 builds use the matching `windows-preview` or `windows-stable` release. The supervisor checks at startup and every 15 minutes unless `updates.check` is false. It downloads and verifies the complete NSIS package before displaying **Restart to update**. **Remind me later** hides that version in the current browser for 24 hours. A manual check is available in Settings, the tray, or through `anima check-update`.

The owner action includes the displayed version. The supervisor checks the installer again, waits for the drain to settle, then exits. A separate helper starts setup, verifies the new app and monitors startup. A failed launch triggers recovery from `run/windows-update-backup/`. A deliberate Stop or Quit leaves confirmation for the next start. Unsigned installations and custom store locations require manual upgrades.

See [Windows update builds and recovery](https://github.com/G9000/AnimaOS/blob/main/tools/release/README.md#windows-update-builds) for the signing, publication and recovery procedures.

### Portable releases

Releases are published from tags, and installed copies update only from published releases, never from local builds. An update is offered only when the latest stable GitHub release has the archive for this platform plus its `.sha256` and `.minisig` files. Before anything is swapped in, the archive must match its published SHA-256 and a detached **minisign** signature that verifies against the public key compiled into the binary (`hosts/anima/release-key.pub`), and the signature's trusted comment must name that exact release so an older signed build cannot be republished under a newer tag.

`anima update` (or Update in the tray or console) downloads the archive, verifies it and runs the new binary once (`build-info`) to check that it starts here and is the offered version. It then stops the server, records `run/update-pending.json`, swaps the binary in and re-executes it. A complete program stays in place throughout, so a killed update leaves either the old or the new version.

Before the new supervisor starts its server, it copies the files in `data/` to `run/update-data/`. The new server then has 60 seconds to run. If it does not, the supervisor puts back those files and the old binary, writes `run/update-failed.json`, and restarts. The restored version reports "Update to vX failed to start; rolled back". The files the failed version wrote stay in `run/update-data-replaced/` until an update succeeds. If the saved files cannot be put back, they are kept in `run/update-data-unrestored-1/` (the next free number), the error names that folder, and no later update deletes it. Folders inside `data/` (uploads, checkpoints, models) and credentials are not copied.

There is no command to go back after an update has succeeded, and an older version refuses data whose format is newer than it knows. To go back, quit Anima and restore a copy of `~/.animaos-swarm/` made before the update, together with the older program.

Portable builds use the public key in `hosts/anima/release-key.pub`. Older builds that report “Updates are not configured for this build” need a one-time reinstall from a release that includes the key. Native installations use the matching installer.

## Releasing

Follow the [release checklist](https://github.com/G9000/animaos/blob/main/tools/release/README.md) before tagging. **Rehearse release** accepts a `v*-rehearsal.*` tag and runs the same build and signing jobs with read-only repository permissions. It never publishes a release.

Both workflows build without signing secrets. The owner approves `macos-signing` on a fresh Mac to sign and verify the executable, then `release` to sign both archives with Minisign. Each environment is restricted to `v*` tags. The publishing workflow verifies the final files again before upload.

The portable Windows update and rollback were [rehearsed locally](https://github.com/G9000/animaos/blob/main/tools/task-eval/everyday/pilot/windows-update.md) with two builds. An update between two published releases still needs a separate live test.

## Development

```bash
bun run --filter anima build      # cargo build -p anima
bun run --filter anima test       # cargo test -p anima
bun run --filter anima lint       # cargo fmt --all --check
```

Tests use fakes for `launchctl`, the registry and the network, and a throwaway `minisign` key for update verification.
