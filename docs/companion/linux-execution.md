# Running local commands on Linux

Anima can run foreground and background commands, interactive terminals and Agent Client Protocol (ACP) programs on a Linux daemon that passes the checks below. The [host execution settings](runtime-security.md#execution-defaults), [agent grants](runtime-capabilities.md#agent-permissions) and approvals still apply. Approval of a single command does not grant an interactive terminal.

## Check the daemon host

On the Linux system that will run the daemon, use the same account as the daemon and run the standalone check.

```sh
anima --check-terminal
```

For a developer build, use `anima-daemon --check-terminal`. The check takes no arguments, opens no profile and starts no network service. It uses the same containment checks as a real terminal, opens a PTY at `/` with a fixed program and input, verifies a distinct reply, then requests Stop. A zero exit status and `treeGone=true` confirm the exchange and cleanup. This checks the host only. Each agent still needs its own grants and approvals.

If the check exits with an error, review the requirements below. If Stop could not confirm cleanup, investigate before retrying.

- Run the daemon as a regular user with matching real and effective user and group IDs. Root launches are refused.
- The kernel and local security policy must allow unprivileged user, PID and mount namespaces, a private procfs mount, child information in procfs, and the `pidfd_open` and `pidfd_send_signal` system calls. A container or distribution security profile may restrict these features.
- The daemon uses the system copies of `/usr/bin/setpriv`, `/usr/bin/unshare`, `/usr/bin/dash`, `/usr/bin/sleep` and `/usr/bin/true`. All must be root-owned regular executables without setuid or setgid bits. The helpers and their parent directories must be protected from group and other writes. The util-linux tools must support the options used by the daemon, including [mapping the current user and killing the child on launcher exit](https://man7.org/linux/man-pages/man1/unshare.1.html).
- Interactive programs also need a functioning PTY. A program must be installed in the daemon's environment and reachable through the approved command and working directory.

The first capability check runs a fixed probe with an empty environment. The daemon caches the result until restart. Each actual launch still checks its helpers and process identity. If a required check fails, the requested program stays closed. Restart the daemon after changing the host configuration. Avoid granting the daemon administrator rights or relaxing a machine-wide security profile to make the probe pass.

## What Stop covers

The approved program runs as the daemon's user in a private PID namespace with a dedicated init process. The daemon checks the user and group IDs, absence of effective and permitted capabilities, and the no-new-privileges flag. It holds a [PID file descriptor](https://man7.org/linux/man-pages/man2/pidfd_open.2.html) for that init. Before releasing a bound shell command the daemon rechecks the launch identity and cancellation state.

Stop targets the pinned init. Linux [terminates the namespace's remaining processes when init exits](https://man7.org/linux/man-pages/man7/pid_namespaces.7.html), including descendants that started another terminal session. The daemon waits for the launcher and checks the init handle before confirming cleanup. A terminal or ACP receipt identifies this mechanism as `pid_namespace`. Check `treeGone` on Stop. Investigate an unconfirmed outcome before retrying.

Published background jobs and app or ACP sessions can outlive a conversation. Use the appropriate job or session Stop control to retire them. Only the owning agent can read or control its jobs. Removing launch authority or deleting the agent cancels pending launches and requests retirement of its affected sessions. The operating system may still be finishing cleanup when a permission update returns.

The working directory is a starting location. A command can access files, network services and other resources available to the account. Stopping a process cannot undo files it wrote or work it requested from another service. Use a dedicated account or isolated machine when that separation matters.

## Other hosts

Windows uses Job Objects and ConPTY. The Linux terminal check exits with an unsupported status on Windows.

Native macOS currently refuses these launches because an ordinary process group cannot retain a detached descendant. To use a Linux VM on a Mac, install Anima and the required command-line programs in the guest. Share only the intended workspace. Run `anima --check-terminal` **inside the guest** as a regular user. If it succeeds, run the daemon there under the same account. Commands and terminal sessions run in the guest. This does not provide control of the Mac desktop.

## Verify a Linux checkout

From the repository root, run the focused test suites with Bun, Rust and Node available. The environment switch makes missing namespace support a failure in the Linux terminal tests.

```sh
ANIMA_TEST_REQUIRE_PID_NAMESPACE=1 bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- cargo test --locked -p anima-process -p anima-acp
bun tools/workspace-dev/scripts/run-rust-daemon-tests.ts --locked --lib tools::process::
```
