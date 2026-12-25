# Local filesystem and terminal custody additions

This is the crates.io `win-custody` **0.1.1** source, without a package or
dependency version change. Upstream repository:
https://github.com/115dkk/Win-Custody.rs

- Upstream Git revision (published `.cargo_vcs_info.json`):
  `4a98fe6af9a798af92adb14b8ee53ced514fddee`
- Published upstream crate SHA-256:
  `e9f78c23db90914be58d60cb31a9f4c608cc344f55fc7aa8879937ba308eada3`
- Both upstream `LICENSE-MIT` and `LICENSE-APACHE`, copyright notices, and
  source documentation are retained unchanged.
- Cargo extraction markers and the dependency's standalone lockfile are omitted.

Two implementation changes are in `src/security.rs`:

1. `SecurityDescriptor::create_directory(&self, path: &Path) -> io::Result<()>`
   calls `CreateDirectoryW` with this descriptor in `SECURITY_ATTRIBUTES` during
   initial creation. It does not modify an existing directory, reset an ACL,
   provision parents, or choose a security policy. The caller retains parent
   custody and validates the returned filesystem object.
2. `ObjectSecurityDescriptor::query_file_handle(handle: &impl AsHandle)
-> io::Result<Self>` calls `GetSecurityInfo` with `SE_FILE_OBJECT` and
   `OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION`, using the retained
   handle. Existing bounded descriptor/SID/ACL parsing and allocation ownership
   remain unchanged.

Two more support terminal programs. The first is in `src/console.rs` and `src/launch.rs`:

3. `PseudoConsole` owns one `CreatePseudoConsole` handle and closes it once.
   `Launch::pseudo_console(&console)` passes it to the child as
   `PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE`. The child is still created suspended,
   so `spawn_in_job` puts it in the job before its first instruction. A console
   launch refuses standard or inherited handles, and clears this process's
   inherited "ignore Ctrl+C" flag so typed Ctrl+C reaches the child. This
   enables the `Win32_System_Console` feature of the existing `windows-sys`
   dependency.
4. `Job::retire` in `src/job.rs` ends a job and proves it. It limits the job to
   its current processes, opens each one, terminates the job and waits for every
   handle to signal. A zero active count alone can be reported while a process
   is still completing a write.

Focused dependency-local tests cover console launches in a job, initial
descriptor ownership/protection, retained-handle queries, and refusal to modify
existing paths. The host separately tests parent custody and its strict
private-child policy. Unsafe calls remain in this crate's Win32 modules with
explicit safety comments; the workspace's unsafe-code prohibition is unchanged.
