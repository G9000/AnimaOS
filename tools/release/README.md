# Releasing Anima

## Native desktop installers

`tools/release/package.mjs` packages the Rust `anima` host and embedded browser
console using [cargo-packager 0.11.8](https://docs.rs/cargo-packager/0.11.8/cargo_packager/).
The app identity is `dev.animaos.anima`, and the displayed product is **Anima**.

| Native build host   | Outputs under `target/native-installers/`               |
| ------------------- | ------------------------------------------------------- |
| Windows x64         | `anima_<version>_x64-setup.exe`, a per-user NSIS wizard |
| Linux x64           | Debian package and AppImage                             |
| macOS Apple Silicon | `Anima.app` and an arm64 DMG                            |
| macOS Intel         | `Anima.app` and an x64 DMG                              |

The embedded Whisper engine requires a C++ toolchain, CMake and libclang at
build time. On Windows, the Bun build scripts can find CMake in Visual Studio
Build Tools. Set `CMAKE` to its executable and `LIBCLANG_PATH` to the directory
containing libclang if discovery fails. Build from this repository so Cargo
loads `.cargo/config.toml`. The Whisper CMake hook restores MSVC release
optimization when the Rust build supplies only runtime flags.

The installers and portable archives include the Whisper license notice.
Model weights are downloaded separately from Voice settings.

Both Windows builds use the shared C runtime. Install the
[Microsoft Visual C++ v14 Redistributable for x64](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist?view=msvc-170)
on the test VM before trying either package. The ZIP and per-user setup wizard
do not install this system component. Keep [`msvc-crt-static`](https://opensource.axo.dev/cargo-dist/book/reference/config.html#msvc-crt-static)
set to `false` in `dist-workspace.toml`. The prebuilt ONNX Runtime libraries
use the shared runtime. The default static setting in dist causes MSVC linker
errors even when a native Cargo build succeeds.

Build the console and native binary before packaging. The `native-install` feature
is required: it embeds the console and prevents the raw-binary updater from
replacing package-owned files. No-argument launches prepare first-run settings.

```sh
bun install --frozen-lockfile --ignore-scripts
cargo install cargo-packager --version 0.11.8 --locked --root target/tools
bun run --filter anima package-check
bun run --filter anima package
```

The script packages `target/cargo/release/anima` (`anima.exe` on Windows). Optional
`--binary <path>` and `--output <path>` arguments support isolated build artifacts.
Relative paths resolve from the repository root. It writes the generated JSON
configuration and code-drawn ring icons under `target/native-packager/`, without
adding JavaScript dependencies. Tool discovery uses `CARGO_PACKAGER_BIN`, then
`target/tools/bin/cargo-packager`, then `PATH`, and rejects other CLI versions.
`--check` only reads the configuration/template; it does not require a binary,
installed CLI, network access, or changes to user configuration.
`anima:package` builds the console and release binary through `anima:build-native`
before packaging. For an already-built binary, run `bun tools/release/package.mjs`
directly. The script runs the binary's state-free `build-info` command and refuses
a version mismatch or a binary without both `bundled-ui` and `native-install`.

Native prerequisites:

- All hosts need Rust, Bun, the normal native compiler toolchain, and network
  access on the first packaging run. The packager downloads its platform tools
  into the operating system's cache directory.
- Windows x64 needs the MSVC C++ build tools. cargo-packager downloads its pinned
  NSIS toolset automatically. Installation needs no administrator permission.
- Linux x64 builds target Ubuntu 22.04 in CI. Build and package tools include
  `build-essential`, `dpkg-dev`, `pkg-config`, `libdbus-1-dev`, `libssl-dev`,
  `libwayland-dev`, `patchelf` and `file`. A graphical desktop and browser are
  needed to open the console. The packager runs
  [`dpkg-shlibdeps`](https://manpages.debian.org/bookworm/dpkg-dev/dpkg-shlibdeps.1.en.html)
  on the native executable and adds `xdg-utils`. A newer build host can raise the
  minimum library versions. Check the finished package with
  `dpkg-deb --field <package.deb> Depends`. The AppImage also depends on the
  host's glibc and supports optional desktop integration.
- macOS packages must be built on the corresponding macOS architecture. Xcode
  command-line tools provide the native toolchain and `hdiutil` for the DMG.

The Windows wizard can launch Anima after installation. Linux application-menu
entries and the macOS application launch the same no-argument entry point. On a
fresh launch the app prepares its safe local workspace and opens the existing web
onboarding; provider credentials and login startup remain choices in the app.
Linux currently runs without a tray icon.

Close Anima normally and wait for work to finish before upgrading or uninstalling.
The custom Windows template **aborts with exit code 3** while any `anima.exe` is
running; silent and passive installs cannot terminate it. It never deletes
`~/.animaos-swarm`, an `ANIMA_HOME` override, credentials, or the chosen workspace.
Uninstall removes the Windows login entry only when its complete command points to
the executable being removed. Another installation's entry is preserved. For macOS
or Linux, turn off **Start at login** before removing the app/package, since deleting
a `.app` or portable AppImage does not run per-user uninstall hooks.

Upgrade native installations with the same package format. Signed Windows x64
installations can run the full setup wizard through `anima update`. Other native
packages require manual upgrades. The signed archive updater below belongs to
portable builds. Back up personal data before a manual upgrade. Windows
installers refuse version downgrades by default.
The version guard runs before maintenance or file writes, including silent mode;
a rejected downgrade exits with code 4. Installer-driven upgrades retain an enabled
matching login preference and update its executable path if the install directory
changes, without replacing a different installation's startup registration.

### Windows update builds

The default `package` command creates an unsigned review installer. To verify
the preview version and UI locally, set the version in the same PowerShell
session as the build. The example reserves preview zero for local testing.

```powershell
$env:ANIMA_WINDOWS_VERSION = '0.1.1-preview.0'
bun run --filter anima package
bun tools/release/sign-windows.mjs check-build
```

For a trusted build, use a code-signing certificate with a private key
available to Windows SDK SignTool in the current user's Personal store.
Set `ANIMA_WINDOWS_CERT_SHA1` to its 40-hex certificate thumbprint. This selects
the certificate. SignTool uses SHA-256 for file digests and RFC 3161 timestamps.
Set `ANIMA_WINDOWS_SIGNTOOL_PATH` to an absolute path if SDK discovery cannot
find the tool. Set `ANIMA_WINDOWS_TIMESTAMP_URL` to change the timestamp service.
Keep keys and passwords out of source control, command lines and logs.

```powershell
bun run --filter anima build-native
bun tools/release/sign-windows.mjs
```

Use the same `ANIMA_WINDOWS_VERSION` for both commands. The script signs a copy
of the app, packages that copy, signs setup, and checks both signatures and
the signed version metadata. It writes the installer and a SHA-256 file to
`target/windows-updates/<version>/assets/` and refuses to overwrite existing
artifacts. Clear the version override before a normal unversioned build.

Install a signed build manually once. The supervisor accepts only a newer package
from the same channel and the same trusted leaf signing certificate. It checks
the checksum, Windows trust and signed product, architecture and version fields
again before setup runs. Plan a manual signed upgrade for certificate rotation.
Unsigned review builds never receive executable updates.

### Opt-in Windows publishing

`.github/workflows/windows-updates.yml` is separate from the unsigned native
artifact workflow. Both channels start disabled. Configure only the channels
you intend to release on the public `G9000/AnimaOS` repository.

| Channel | Repository variable set to `true` | Signing environment | Trigger                                                                          |
| ------- | --------------------------------- | ------------------- | -------------------------------------------------------------------------------- |
| Preview | `ANIMA_WINDOWS_PREVIEW_ENABLED`   | `windows-preview`   | Successful CI push for the current `main` commit                                 |
| Stable  | `ANIMA_WINDOWS_STABLE_ENABLED`    | `windows-stable`    | Manual dispatch on `main` with its exact stable workspace version and passing CI |

Restrict the signing environments to protected `main`. Configure
`ANIMA_WINDOWS_CERT_SHA1` and optionally `ANIMA_WINDOWS_TIMESTAMP_URL` as
environment variables. The hosted signing job supports an exportable credential
through environment secrets `ANIMA_WINDOWS_PFX_BASE64` and
`ANIMA_WINDOWS_PFX_PASSWORD`. A hardware or cloud provider needs its own
signing integration in place of the PFX import. Require approval for stable
signing. Enable a repository variable only after the signing setup is ready.

Preview uses the next patch and the triggering CI run number, for example
`0.1.1-preview.42` for workspace `0.1.0`. The two rolling tags are
`windows-preview` and `windows-stable`. Both are GitHub prereleases so the
portable updater keeps its own latest release. The workflow verifies the
current commit before signing and publishing. It uploads both files before
advancing the release title and rejects stale or repeated versions.

### Windows recovery

The supervisor stages setup in the private profile's `run/` folder and waits
for the owner to approve that version. During the restart an independent
`anima-update-helper.exe` reserves the control and server ports and takes the
daemon's profile lock. It saves the three package files, registration details
and top-level data files in `run/windows-update-backup/` before invoking setup.
Uploads, workspaces and subdirectories are left in place. Custom profiles,
external stores and PostgreSQL need a manual upgrade with separate backups.

The replacement must report the expected build and start its server. A clean
Stop or Quit pauses confirmation until the next successful start. A failed
start triggers rollback. The failed stores are kept under
`run/windows-recovered-*/update-data-replaced/`.

If setup or restoration was interrupted, close Anima and any other daemon
using this profile. Once setup has exited, run the helper from the same account.

```powershell
& "$HOME\.animaos-swarm\run\anima-update-helper.exe" recover-windows-update
```

The helper checks the previous signed executable and installation record
before retrying the restore. If that check fails, preserve the backup and
inspect the installation and `run/windows-update-error.txt` before retrying.

### Windows acceptance

Run the controller self-test on a developer machine with
`./tools/release/test-windows-upgrade.ps1 -SelfTest`. It feeds synthetic outcomes
to the same checks as the VM run. It never starts programs or touches the registry.

**Use a clean, disposable Windows x64 VM for the following commands.** Use an
ordinary test account without Anima, personal data, credentials or shared folders.
Take a snapshot first and discard the VM or revert the snapshot afterwards, even
on failure. Both scripts write HKCU. The upgrade check runs actual per-user setup,
uses the Anima login value and shortcuts, and leaves a disposable profile marker.
The flag records your acknowledgement. It cannot prove the machine is a VM.

For two trusted, separately built installers, run from the repo root in PowerShell 7.

```powershell
./tools/release/test-windows-upgrade.ps1 -DisposableVm -PreviousInstaller C:\builds\anima_0.1.0_x64-setup.exe -CandidateInstaller C:\builds\anima_0.2.0_x64-setup.exe
```

The test checks fresh installation, refusal while a process named `anima.exe` is
running (exit 3), upgrade, same-version reinstall, downgrade refusal (exit 4)
and uninstallation. It checks executable hashes, native `build-info`, both shortcuts,
registration, login preference and a profile marker. The busy process is a renamed
loopback ping. This check does not launch an owner session.

The disposable hosted Windows job runs two extra checks after building packages.

- `./tools/release/test-windows-installer.ps1 -DisposableVm` uses unique names
  to test a changed install directory and simulate the old uninstaller removing
  the enabled login entry. It also checks downgrade refusal and uninstall cleanup.
- `./tools/release/test-windows-upgrade.ps1 -DisposableVm -BuildPreviousFixture`
  installs a synthetic earlier package made with the production template, then
  upgrades it with the actual candidate setup. The earlier fixture contains the
  VM's ping executable in place of Anima. It stays under `target/installer-regression/`
  and is excluded from uploads. Repeat with two actual versions before distribution.

Native setup has no automatic rollback. The downgrade check ensures a rejected
setup leaves the installed program intact. To test the portable updater's health
timeout and rollback in a disposable VM, run
`bun run --filter anima test --locked --test cli_client portable_update_rolls_back_after_health_timeout -- --ignored --exact`.
This uses copies of a local test build and blocks the new server's loopback port.
The [first published update](#first-published-update) also needs real downloads.

### Native build workflow

`.github/workflows/native-installers.yml` independently builds on Windows x64,
Linux x64, macOS arm64, and macOS x64. It checks package metadata and uploads artifacts
for acceptance testing. Each host also runs the isolated first-launch/runtime
regressions. Pull-request and manual runs only produce workflow artifacts.
When cargo-dist calls it with a release `plan` after announcing a tag, a separate
publish job waits for every matrix build, checks the tag against the workspace
version, and uploads this run's native artifacts to the existing release. Only that
job receives `GH_TOKEN` with `contents: write` and `actions: read`. Build jobs have
read-only permissions and no signing keys. The workflow never creates a release.
Interactive onboarding, provider sign-in, login after a reboot and upgrades
between two released versions still require separate acceptance on native hosts.
The macOS app is uploaded inside a tar archive to retain executable permissions;
the DMG also preserves its bundle. A downloaded AppImage may need `chmod +x`.

These build artifacts are unsigned. Public macOS distribution needs Developer ID
signing and notarization. Use the separate Windows update workflow for trusted
Authenticode signing. The native artifact workflow never handles signing keys.
Keep native packaging changes out of cargo-dist's generated `release.yml`; the
existing archive release pipeline below remains independent.

## Portable archive release

When enabled, **Release** builds the packaged `anima` binary for Apple Silicon
(`aarch64-apple-darwin`) and Windows x64 (`x86_64-pc-windows-msvc`). Only
`hosts/anima` ships. Keep **Release** and **Native installers** disabled until
the owner chooses to publish. Use [Rehearse release](#nonpublishing-signing-rehearsal)
to exercise both production signing gates without publishing.

The publishing workflow excludes `v*-rehearsal*` tags. Its other version-like
matches still include `v0.2.0`, `0.2.0` and `anima/0.2.0`, so protect every tag.
Preflight accepts only `v<workspace-version>` in the upstream repository.

| Asset                               | What it is                                                  |
| ----------------------------------- | ----------------------------------------------------------- |
| `anima-aarch64-apple-darwin.tar.gz` | macOS binary, code-signed as `dev.animaos.anima`            |
| `anima-x86_64-pc-windows-msvc.zip`  | Windows binary                                              |
| `<archive>.sha256`                  | SHA-256 of each archive                                     |
| `<archive>.minisig`                 | Verified minisign signature published alongside the archive |
| `sha256.sum`                        | All checksums in one file (dist always writes it)           |
| `anima-installer.sh`                | `curl … \| sh` installer for macOS                          |
| `anima-installer.ps1`               | PowerShell installer for Windows                            |
| `dist-manifest.json`                | dist's description of the release (dist always uploads it)  |

The installers can't run commands after installing, so they end with
`Run 'anima setup' to finish installing Anima.`

### Before tagging

Run the read-only preflight from the repo root with Python 3.11 or newer
(`python3` on macOS or Linux). It uses only the standard library.

```sh
python -I tools/release/preflight.py
python -I tools/release/preflight.py --tag v0.2.0
```

The first command infers the tag from Cargo.toml. For the second command, substitute
the proposed tag. A missing, malformed or placeholder public key blocks publication.
The check reads public configuration only. It cannot confirm access to a matching
private key, reviewer protection or the macOS identity.

With both archives and their `.sha256` files in one directory, run the unsigned
check **before** signing. After signing, use `--signed` with `minisign` on PATH.

```sh
python -I tools/release/preflight.py --assets target/distrib
python -I tools/release/preflight.py --assets target/distrib --signed
```

Preflight checks the exact archive set, checksums, updater size limits, safe member
paths, one executable per platform, architecture, macOS execute permission and
the embedded public key. It also checks the versioned `portableBuild` marker
that `anima build-info` exposes only for portable builds with the embedded UI.
This catches an old archive or a native installer build even if its checksum and
public key match. Preflight reads the archives without extracting or executing
the contents. The signed check requires a valid signature and a prehashed,
version- and platform-specific trusted comment on each archive.

Run the offline regressions before a release.
With Minisign and Bash on PATH, the Python suite also signs two dummy archives
with a temporary key, checks their trusted comments and rejects a changed
archive even with a fresh checksum. This check needs no release credentials.
Windows users should put Git for Windows' `bin` directory ahead of the WSL
launcher on PATH for the current shell.

```sh
python -B tools/release/test_preflight.py
bun test tools/release/workflows.test.mjs
bun run --filter anima package-check
```

## How the pipeline works

- `dist-workspace.toml` holds the configuration for [cargo-dist](https://opensource.axo.dev/cargo-dist/)
  **0.32.0**.
- `tools/release/generate_workflow.py` runs dist in a temporary workspace and
  generates `release.yml` and the shared `build-portable.yml` under `.github/workflows`. Stock dist
  accepts skipped signing jobs. The `allow-dirty = ["ci"]` setting preserves
  this change. The plan job runs the generator with `--check` on pull requests
  and tags and fails if the checked-in workflow differs. Use this check for CI
  drift. The stock `dist generate --check` skips the customized workflow.
- `.github/build-setup.yml` runs preflight in each portable build job before dependency
  installation or compilation. It then installs Node and Bun and
  builds the web console (`@animaos/sdk`, then `@animaos/web`).
  `anima` is built with `features = ["bundled-ui"]`, which embeds `apps/web/dist`.
- Both entry points call `build-portable.yml` with read-only access and no
  signing credentials. The unsigned Mac artifact is named `unsigned-macos` so
  the release host cannot collect it through its `artifacts-*` pattern.
- On a fresh Mac, `sign-release.yml` checks the two archives, then
  `tools/release/sign_macos.py` imports the identity into a temporary keychain.
  It verifies the signature, the `dev.animaos.anima` identifier embedded by
  `hosts/anima/build.rs` and the pinned leaf certificate SHA-256. It checks
  the repacked binary and updates both the checksum file and dist manifest.
  The keychain is removed even when signing fails.
- The global artifact job `.github/workflows/sign-release.yml` runs **before**
  publication. It reads only this run's `artifacts-build-local-*`, checks the
  announcement plan and unsigned archives, signs with `tools/release/sign-assets.sh`
  and verifies both signatures against the committed public key. Only the signing
  step receives the minisign credentials. The job has read-only repository access.
  It stages `artifacts-release-signatures` for cargo-dist's host job, which creates
  the release with the archives and signatures together. A failed or skipped
  build or signing job blocks publication. The host verifies both signatures
  again on the files it will upload. Native installer uploads follow separately.

To change the configuration, install the same dist version, edit
`dist-workspace.toml`, regenerate and commit the configuration and both generated workflows.

```sh
cargo install cargo-dist --version 0.32.0 --locked
python -I tools/release/generate_workflow.py
python -I tools/release/generate_workflow.py --check
dist plan
```

## One-time setup

### 1. The minisign release key

The updater installs an archive only if its minisign signature verifies against the
public key compiled into the running binary (`hosts/anima/release-key.pub`).

Use the existing release key for routine releases. Before approving a signing
job, compare the full public key in the tagged commit with a trusted copy of
`anima-release.pub`. The first line is an untrusted comment. The key is on the
second line. Older portable builds that shipped with the placeholder need a
one-time reinstall.

Generate a key only for a new distribution or a planned key rotation. Work in
a private directory outside the checkout. The updater requires Ed25519. Use `-E`
with Minisign 2.x and omit it with Minisign 0.12 or earlier.

```sh
brew install minisign      # Windows: scoop install minisign
minisign -G -E -p anima-release.pub -s anima-release.key
```

1. Choose a strong password. Keep the encrypted `anima-release.key` and its
   password separate, with a secure offline backup. Never commit either secret.
2. Copy only the two lines of `anima-release.pub` to `hosts/anima/release-key.pub`.
   Commit the public key and configure the matching environment secrets below.
   Builds that trust a previous key need a reinstall to accept the new signer.

### 2. The code-signing certificate (macOS)

AnimaOS uses a self-signed code-signing identity to preserve Keychain access
across portable updates. Apple Developer ID signing and notarization for public
distribution are separate steps.

Reuse the existing `AnimaOS Code Signing` identity. Keep the encrypted
`AnimaOS-Code-Signing.p12`, its password and an encrypted recovery copy
outside the checkout. Back up recovery material off the development machine.
Before approving, compare the leaf certificate SHA-256 in
`tools/release/sign_macos.py` with a trusted copy of the public DER certificate.
Use `shasum -a 256 AnimaOS-Code-Signing.cer` on a Mac.

For a new distribution or an intentional rotation, create a code-signing
identity in Keychain Access, export its password-protected PKCS#12 and public
DER certificate, then update the pin and the environment secrets together.
Changing the identity can prompt users for Keychain access again.

### 3. Protected environments

Under **Settings → Environments**, configure both environments to require the
owner's review, disable administrator bypass and allow only **tags** matching
`v*`. An owner who creates the tag must be able to review their own deployment.
Keep all five secrets at environment scope. Repository secrets would expose
them to unrelated jobs.

| Secret                          | Value                                    | Environment     |
| ------------------------------- | ---------------------------------------- | --------------- |
| `CODESIGN_CERTIFICATE`          | Base64-encoded PKCS#12, one line         | `macos-signing` |
| `CODESIGN_CERTIFICATE_PASSWORD` | PKCS#12 export password                  | `macos-signing` |
| `CODESIGN_IDENTITY`             | `AnimaOS Code Signing`                   | `macos-signing` |
| `MINISIGN_SECRET_KEY`           | Both lines of the encrypted Minisign key | `release`       |
| `MINISIGN_PASSWORD`             | Minisign key password                    | `release`       |

Review the exact tagged commit, workflows and signing scripts before approving.
Any approved job that references an environment can access its secrets.

### 4. Tag rulesets

Under **Settings → Rules → Rulesets**, protect all tags with two active rules.
Restrict creation and deletion to the release owner. In a separate ruleset
restrict updates and block force pushes with no bypass. Never move a tag.
Create a new version for a corrected build.

## The signature convention

Each archive gets a detached `<archive>.minisig`. It is a prehashed minisign
signature (the minisign default; legacy signatures are refused) over the exact
archive bytes. Its trusted comment must be exactly:

```text
anima {version} {target} file:{asset_name}
```

- `version` is the tag without its leading `v`, in canonical semver form (`0.2.0` for
  `v0.2.0`).
- `target` is the Rust target triple.
- `asset_name` is the archive's file name.

For example: `anima 0.2.0 aarch64-apple-darwin file:anima-aarch64-apple-darwin.tar.gz`.

minisign covers the trusted comment with the signature, so a genuinely signed older
or other-platform archive can't be passed off as this release. The updater rebuilds
the comment from the release it found and refuses any mismatch. The format is
documented on `release_trusted_comment` in
[`hosts/anima/src/update/verify.rs`](../../hosts/anima/src/update/verify.rs).

`tools/release/sign-assets.sh <version> <secret-key-file> <archive>...` takes
the target from the file name. For an authorized manual recovery, use a fresh
directory with the same run's two archives and checksums. Provide the password
through the environment and keep the private key outside the checkout.

```sh
set -eu
python3 -I tools/release/preflight.py --tag v0.2.0 --assets target/distrib
tools/release/sign-assets.sh 0.2.0 "$MINISIGN_KEY_PATH" \
  target/distrib/anima-aarch64-apple-darwin.tar.gz target/distrib/anima-x86_64-pc-windows-msvc.zip
python3 -I tools/release/preflight.py --tag v0.2.0 --assets target/distrib --signed
gh release upload v0.2.0 target/distrib/anima-*.minisig --repo G9000/animaos --clobber
```

Check a signature with
`minisign -V -p hosts/anima/release-key.pub -m <archive> -x <archive>.minisig`. It
prints the trusted comment. The signing job runs exactly this for every archive
before it uploads the signatures.

The Rust round-trip test signs with a throwaway key through the script and checks
the result with the updater's `verify`. It needs `minisign` and Bash on `PATH`
(Git Bash on Windows), so it is ignored by default.

```sh
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- cargo test --locked -p anima --bin anima sign_script -- --include-ignored
```

## Cutting a release

1. Set `version` in the root `Cargo.toml` under `[workspace.package]`, for example
   `0.2.0`. Then run `bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- cargo check -p anima` to update `Cargo.lock`.
2. Run `python -I tools/release/preflight.py --tag v0.2.0` and `dist plan`.
   Resolve every failure before creating a tag.
3. Commit and push the reviewed release changes, then push the matching tag.
4. Watch **Release** in GitHub Actions. Review `macos-signing` first and
   `release` second. Verify the published assets after the host job succeeds
   and follow the native package jobs through upload.

The updater offers only newer stable versions that have an archive, a matching
`.sha256` and a valid `.minisig`. A version with a suffix is a prerelease.

## Nonpublishing signing rehearsal

1. Leave **Release** and **Native installers** disabled. On a disposable commit
   based on the reviewed source, set `[workspace.package] version` and the
   matching `Cargo.lock` entries to a unique prerelease such as
   `0.1.0-rehearsal.1`. Run preflight and `dist plan --tag=v0.1.0-rehearsal.1`.
   Keep these version edits off `main`.
2. Push only the matching `v0.1.0-rehearsal.1` tag. **Rehearse release** uses
   `dist plan`, the same build and signing workflows and a read-only token.
   It has no release host, announcement or native installer job.
3. Review the two deployments in order. Check the verified Mac identifier and
   certificate fingerprint, then both Minisign trusted comments. Download
   the two `artifacts-build-local-*` artifacts and `artifacts-release-signatures`
   into one directory on the tagged checkout. Run
   `python -I tools/release/preflight.py --tag v0.1.0-rehearsal.1 --assets assets --signed`.
4. Confirm no GitHub Release was created. Check the remote tag still points
   to the reviewed commit and delete just that tag. Workflow artifacts expire
   after three days.

## First published update

`anima update` ignores prereleases, so the dry release cannot test it. The first two
stable releases can. Use a spare Windows account or a virtual machine without an
existing Anima. The [local rehearsal](../task-eval/everyday/pilot/windows-update.md)
covers the updater itself.

Portable build:

1. Verify both archives against `hosts/anima/release-key.pub` with the signed
   preflight before publishing.
2. Install the first release with `anima-installer.ps1`. Create two chats, a schedule
   and a connection, change the permission mode and turn on **Start at login**. Quit,
   copy `~/.animaos-swarm`, then start again.
3. Publish the second release. While signing awaits approval, the first release
   should remain current. Check that both signatures are on the new release.
4. Run `anima update`. Check `anima --version`, the version in the tray, the chats and
   settings, and that the connection still works without signing in again.
5. Sign out of Windows and back in. The new version must start by itself. Note any
   SmartScreen or antivirus prompt.
6. Restore the first release and the copied profile. Hold the server port with another
   program and update again. Within about two minutes the first release must return
   with "Update to vX failed to start; rolled back". Free the port and check the data.

Native installer:

7. Install the first `-setup.exe`, repeat step 2, then run the second `-setup.exe` while
   Anima runs. It must refuse. Quit Anima and run it again. Check the data, shortcuts
   and login entry.
8. Run the first `-setup.exe` again. It must refuse the downgrade.
9. Uninstall. The program, shortcuts and login entry must go. `~/.animaos-swarm` must stay.
