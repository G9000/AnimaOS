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

Upgrade native installations with the same package format. `anima update` is
disabled in `native-install` builds; the signed archive updater below belongs to
portable builds. Native package installation does not provide automatic rollback;
preserve personal data when installing a previous compatible version. Windows
installers refuse version downgrades by default.
The version guard runs before maintenance or file writes, including silent mode;
a rejected downgrade exits with code 4. Installer-driven upgrades retain an enabled
matching login preference and update its executable path if the install directory
changes, without replacing a different installation's startup registration.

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
signing and notarization; Windows distribution should add trusted Authenticode
signing. No signing-key setup is performed by this workflow.
Keep native packaging changes out of cargo-dist's generated `release.yml`; the
existing archive release pipeline below remains independent.

## Portable archive release

Pushing a tag such as `v0.2.0` starts the GitHub Release workflow for the packaged `anima`
binary for macOS on Apple Silicon (`aarch64-apple-darwin`) and Windows x64
(`x86_64-pc-windows-msvc`). Only `hosts/anima` ships; `anima-daemon` and the rest of
the workspace are excluded.

The Release workflow runs for any pushed tag that looks like a version: dist's
trigger is the pattern `'**[0-9]+.[0-9]+.[0-9]+*'`, so `v0.2.0`, `0.2.0` and
`anima/0.2.0` all trigger it. Preflight accepts only `v<workspace-version>` in
the upstream repository. Protect all tags as described below.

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

Run the offline regressions even while the public key is a placeholder.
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
  adds the required signing gate to `.github/workflows/release.yml`. Stock dist
  accepts skipped signing jobs. The `allow-dirty = ["ci"]` setting preserves
  this change. The plan job runs the generator with `--check` on pull requests
  and tags and fails if the checked-in workflow differs. Use this check for CI
  drift. The stock `dist generate --check` skips the customized workflow.
- `.github/build-setup.yml` runs preflight in each portable build job before dependency
  installation or compilation. It then installs Node and Bun and
  builds the web console (`@animaos/sdk`, then `@animaos/web`).
  `anima` is built with `features = ["bundled-ui"]`, which embeds `apps/web/dist`.
- dist signs the macOS binary with the `CODESIGN_*` secrets. The binary carries an
  Info.plist (`hosts/anima/build.rs`), so its signing identifier is
  `dev.animaos.anima` and not one derived from the file name.
- `.github/build-setup.yml` installs with `bun install --ignore-scripts`, so no
  package's install script runs in a job that holds signing secrets, and it blanks
  the `CODESIGN_*` secrets and `GH_TOKEN` for its own steps. Its actions are pinned
  to commit SHAs.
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
`dist-workspace.toml`, regenerate and commit both files:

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

The committed file is a placeholder. Until the real public key replaces it,
`anima update` and the background check report "Updates are not configured for this
build". Updates are disabled by design until then. A binary built with the
placeholder can never update itself, so people on such a build reinstall with the
installer.

The updater expects an Ed25519 key. Use `-E` with Minisign 2.x to select that
format. With Minisign 0.12 or earlier, omit `-E` because Ed25519 is the default.

```sh
brew install minisign      # Windows: scoop install minisign
minisign -G -E -p anima-release.pub -s anima-release.key
```

Choose a strong password when asked. Then:

1. Replace `hosts/anima/release-key.pub` with `anima-release.pub` (both lines:
   `untrusted comment: …` and the key). Commit it before cutting the first release
   that should be able to update.
2. Keep `anima-release.key` and its password in your password manager and an offline
   backup. Releases signed with any other key are refused. Replacing the key means
   shipping a build that trusts the new key, so people still on older builds have to
   reinstall.

### 2. The code-signing certificate (macOS)

macOS keychain items remember which signed program may read them. A stable signing
identity keeps that permission across updates, so Anima doesn't ask for keychain
access again after each update. The certificate is self-signed: it gives a stable
identity, not Apple notarization.

1. Open Keychain Access → Keychain Access menu → Certificate Assistant → Create a
   Certificate…
2. Name: `AnimaOS Code Signing`. Identity Type: Self-Signed Root. Certificate Type:
   Code Signing. Create.
3. In **My Certificates**, right-click `AnimaOS Code Signing` → Export… → save as
   `AnimaOS-Code-Signing.p12` with an export password.
4. Base64-encode it for the secret: `base64 -i AnimaOS-Code-Signing.p12 | pbcopy`.

Keep the `.p12` and its password in your backups. Reuse this certificate for every
release. A new certificate changes the signature, and the keychain asks people to
approve access again.

### 3. Secrets

Set all of these before the first tag.

| Secret                          | Value                                                 | Where                 |
| ------------------------------- | ----------------------------------------------------- | --------------------- |
| `CODESIGN_CERTIFICATE`          | the base64 text of `AnimaOS-Code-Signing.p12`         | repository            |
| `CODESIGN_CERTIFICATE_PASSWORD` | the `.p12` export password                            | repository            |
| `CODESIGN_IDENTITY`             | `AnimaOS Code Signing` (the certificate's name)       | repository            |
| `MINISIGN_SECRET_KEY`           | the full contents of `anima-release.key` (both lines) | `release` environment |
| `MINISIGN_PASSWORD`             | the minisign key password                             | `release` environment |

The `CODESIGN_*` secrets go under Settings → Secrets and variables → Actions →
Repository secrets.

The signing job runs in a GitHub Environment named `release`. Create it under
Settings → Environments → New environment, add **Required reviewers** (yourself), and
under **Deployment branches and tags** allow only tags matching `v*`. Add the two
`MINISIGN_*` secrets there as environment secrets, not repository secrets. Then no
release is signed until a reviewer approves the job, and no other workflow or branch
can read the key.

### 4. A tag ruleset

Anyone who can push a version tag starts a release. Under Settings → Rules →
Rulesets → New tag ruleset, target all tags (dist's trigger matches any version-like
tag, not only `v*`), restrict creation, update and deletion to the maintainers who cut
releases, and block force pushes.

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
   Resolve every failure, including a placeholder key, before creating any tag.
3. Commit and push the reviewed release changes, then push the matching tag.
4. Watch the **Release** workflow in GitHub Actions. Review the `custom-sign-release`
   job in the protected `release` environment. Verify the published assets after
   the host job succeeds and follow the native package jobs through upload.

The updater only offers stable releases (no `-suffix`) that are newer than the running
version and have their archive, `.sha256` and `.minisig` uploaded. A tag with a
suffix, such as `v0.3.0-rc.1`, becomes a GitHub prerelease and is never offered.

## Dry release (owner step, before the first real release)

Run this once after setting up the secrets, to prove the pipeline end to end. Use the
main repository: the installers download from the `repository` URL in
`hosts/anima/Cargo.toml`, so a fork's installer would fetch the main repository's
assets.

1. On a scratch branch, follow [Cutting a release](#cutting-a-release) with
   `[workspace.package] version = "0.0.0-test.1"` and tag `v0.0.0-test.1`.
2. When the workflow finishes, check that the prerelease has:
   - both archives, their `.sha256` files and both `.minisig` files;
   - signatures that pass `minisign -V -p hosts/anima/release-key.pub -m <archive>`,
     with trusted comments of the form `anima 0.0.0-test.1 <target> file:<archive>`.
3. Download `anima-aarch64-apple-darwin.tar.gz` and unpack it. In the output of
   `codesign -dv anima`, check that `Identifier=dev.animaos.anima` appears.
4. Run the shell installer from the release page:
   `curl --proto '=https' --tlsv1.2 -LsSf https://github.com/G9000/animaos/releases/download/v0.0.0-test.1/anima-installer.sh | sh`.
   Check that `anima --version` prints `anima 0.0.0-test.1`.
5. Delete the prerelease and its tag (`git push origin :refs/tags/v0.0.0-test.1`),
   then the scratch branch.

## First published update

`anima update` ignores prereleases, so the dry release cannot test it. The first two
stable releases can. Use a spare Windows account or a virtual machine without an
existing Anima. The [local rehearsal](../task-eval/everyday/pilot/windows-update.md)
covers the updater itself.

Portable build:

1. Before the first release, check that `release-key.pub` holds the real public key. A
   build with the placeholder can never update itself.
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
