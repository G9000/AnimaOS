# Install Anima

Anima runs locally and opens its console in your browser. The desktop packages
include the Rust host and the production console. Rust and Bun are needed only
when building from source.

| Computer                     | Package                         | Installation                                                                                                                                                                              |
| ---------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows x64                  | `anima_<version>_x64-setup.exe` | Run the setup wizard, then open **Anima** from Start. Installs for your Windows account without administrator permission.                                                                 |
| Linux x64                    | `.deb`                          | Open with your package manager, or use `sudo apt install ./<package>.deb`. Open **Anima** from the application menu.                                                                      |
| Linux x64                    | `.AppImage`                     | Keep it in a permanent folder, allow execution (`chmod +x <file>.AppImage`), and open it. AppImage support may require your distribution's FUSE compatibility package or extraction mode. |
| macOS Apple Silicon or Intel | Matching architecture `.dmg`    | Open the disk image, drag **Anima** to Applications, eject the image, and open Anima.                                                                                                     |

A graphical desktop and browser are required. Linux currently has no tray icon.
Windows ARM and Linux ARM packages are not configured in this release pipeline.

**Windows** requires the
[Microsoft Visual C++ v14 Redistributable for x64](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist?view=msvc-170)
for both the installed app and the portable ZIP. If Windows reports a missing
`MSVCP140` or `VCRUNTIME140` DLL, install or repair that prerequisite.

**Linux** library requirements depend on the build host. Check the selected
Debian package with `dpkg-deb -f ./<package>.deb Depends` before installation.
The local Ubuntu 24.04 packages require glibc 2.39 or newer. An AppImage also
uses the host's glibc.

Local review packages are unsigned. The Windows update service requires a
signed installer and an enabled release channel. Public macOS distribution
requires Developer ID signing and notarization. Linux and macOS installation
still need verification on those platforms.

## First launch

Open Anima normally. It prepares a local `anima-workspace` folder in your home
directory and private host settings under `~/.animaos-swarm`, starts the local
runtime, and opens browser onboarding. Setup has two steps: choose a folder and
its permissions, then a model. Use a local Ollama or vLLM server, your ChatGPT plan
or an API key. **Create workspace** first asks that model for one short reply. If it
cannot answer, setup says why, keeps your choices and creates nothing. Setup does
not import shell credentials or turn on login startup.

Scheduled work runs only while Anima is running. To have it come back after you
restart the computer, turn on **Start at login**: in the console, in the tray menu
(Windows and macOS), or with `anima autostart on`. It is off until you turn it on,
all three change the same setting, and changing it does not interrupt running work.

After you open Anima once, you can bookmark the console in that browser profile.
Anima remembers it for 30 days and renews access during use. If you clear site
data, change profiles or return after it expires, open Anima from the tray.
Other tabs at the same address reconnect automatically. To sign out of those
tabs, choose **Settings → System → Forget this browser**.

Opening Anima again reuses the same runtime and saved configuration. If startup
fails, a desktop error dialog explains the failure; your workspace is preserved.
Settings, credentials, logs, and runtime data remain local to your account. Treat
the private host folder and your chosen workspace as personal data when backing up.

## Updates and removal

### Windows x64

Install a signed Anima setup wizard once to receive updates from that channel.
An existing unsigned installation or local review build needs this initial
manual upgrade. Preview builds have `-preview.N` in their version and follow
successful builds of `main`. Stable builds receive only approved stable
releases. To switch channels, install a newer signed package for that channel.

Anima checks at startup and every 15 minutes. When a newer installer passes
the download, publisher and version checks, choose **Restart to update** or
**Remind me later**. The reminder hides that version for 24 hours in the
current browser. A newer version can still appear. The tray and Settings
remain available. Active tasks finish before Anima restarts. You can cancel
while it waits. Reload the console when you're ready to pick up the new UI.

To check on Anima from a terminal, run `anima doctor`. It shows its health,
what it used, what it can use and what it is doing. Use `anima doctor --plain`
in scripts.

To control updates from the installed program, run `anima check-update`,
`anima status`, then `anima update` when the version you want is ready.
Use `anima config set updates.check false` for manual checks only. On Windows
use the installed `anima.exe` if a developer command also has the name `anima`.

If a replacement fails to start, the helper attempts to restore the previous
package and its matching local data files. If power is lost during setup or
recovery, follow the recovery message before opening those files. See
[Windows recovery](../../tools/release/README.md#windows-recovery).
Alternate profiles and external database configurations require a manual upgrade.

### Manual upgrades and removal

Finish active work and quit Anima before installing a newer package of the same
format. The Windows installer refuses to continue while Anima is running, including
silent installs. It retains an enabled login startup preference during upgrades.
Windows version downgrades are refused.

The portable archive updater is separate. Manual installation has no automatic
rollback. Back up your profile and workspace before a manual upgrade.

On Windows, remove Anima through **Installed apps**. On Debian-based Linux, use
your package manager. For an AppImage or macOS app, remove the application file.
Before removing a Linux or macOS application, turn off **Start at login** in Anima.
Removing the program preserves `~/.animaos-swarm`, your credentials, and all chosen
workspaces. Back them up separately if you intend to move computers.

## Build from source

Follow [Native desktop installers](../../tools/release/README.md#native-desktop-installers)
for the pinned packaging tool, build prerequisites, and `bun run --filter anima package`.
Packages appear in `target/native-installers/`. Release jobs build each package on
its native operating system; a Windows machine does not validate Linux/macOS apps.

For isolated testing, the absolute `ANIMA_HOME` environment variable selects an
alternate profile home. Its private settings live at
`ANIMA_HOME/.animaos-swarm`, and its default workspace is
`ANIMA_HOME/anima-workspace`. This profile inherits through child processes.
Login startup changes are disabled for alternate profiles; launch them explicitly.
Ordinary installed use does not need this variable.
