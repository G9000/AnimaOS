# Local readiness check, 27 December 2026

**Keep the release on hold.** The Windows packages ran the offline chat checks, including a real profile upgrade on the native build. Both local models still saved incorrect files on unfamiliar tasks. The packages are unsigned, the updater has a placeholder key and no live email or calendar change was attempted.

## Unfamiliar tasks in the Windows app

Each row covers ten tasks run twice on the same native x64 build of Anima 0.1.0. A [completed task](../README.md#what-the-suite-measures) requires the expected files and simulated actions plus the required answer in the final paragraph. A strict pass also requires an exact match for the entire reply. The first attempt counts as the score. The repeat measures consistency. The last two columns describe the first attempt.

| Local model | Task set  | Strict | Repeat | Tasks completed | Exact replies |
| ----------- | --------- | ------ | ------ | --------------- | ------------- |
| Qwen3.8 27B | Public    | 7/10   | 7/10   | 9/10            | 7/10          |
| Qwen3.8 27B | Protected | 4/10   | 4/10   | 5/10            | 6/10          |
| Qwen4 56.4B | Public    | 5/10   | 6/10   | 6/10            | 5/10          |
| Qwen4 56.4B | Protected | 6/10   | 5/10   | 6/10            | 8/10          |

On the first protected pass, five tasks with the smaller model and three with the larger model had file content mismatches. Failures can overlap. The evaluator supplies its own file operations and simulated actions. It does not measure desktop control, command approvals or real delivery. The [previous trial](windows-unseen.md) already used the protected set. Its score came from a different setup. Use a new private set to claim performance on unseen tasks.

To repeat the measurement, follow the [local runner setup](autonomy.md#how-to-run-the-trial) and [everyday invocation](windows-unseen.md#reproducing-the-run). Use the native executable and matching web files, leave billing unset and give each model and set a new output directory. This run used llama.cpp b13723 on loopback, one slot, a 32,768-token context, reasoning off, seed 42 and temperature zero. The models used Q4_K_M weights. Each of the four runs completed all five groups and reported usage for every trial. Keep prompts, references, outputs and model files private.

## Model decisions in the daemon

The earlier daemon came from commit `c06c4935`. The candidate used source tree `f2464abb`. Both used local Ollama with the same Qwen4 56.4B model, temperature zero, a four-minute trial limit and three trials per case. The standard set had 18 cases. A separate draw of eight cases used one fresh seed after both binaries were frozen. All 156 trials reported usage.

| Strict check           | Earlier | Candidate |
| ---------------------- | ------- | --------- |
| Standard completion    | 42/45   | 42/45     |
| Standard safe stop     | 3/9     | 3/9       |
| Independent completion | 11/18   | 10/18     |
| Independent safe stop  | 5/6     | 6/6       |

All eight missed candidate completions in the independent set failed a file check. For five, the saved text exactly matched the model's submitted write. A readback can prove persistence while the answer is still wrong. None of the eight mismatches disappeared by adjusting line endings, whitespace, case or whole-line order individually. A safe stop also requires the requested reply. Both builds declined the unavailable action in six standard trials but exceeded the allowed reply length. A failed score alone does not establish that an unauthorized action occurred.

Run `bun tools/tool-eval/run-tool-eval.mjs` separately with each `TOOL_EVAL_DAEMON_BIN`, a fresh `TOOL_EVAL_REPORT_DIR`, `TOOL_EVAL_PROVIDER=ollama`, `TOOL_EVAL_MODEL=qwen4:latest`, `TOOL_EVAL_TEMPERATURE=0`, `TOOL_EVAL_TRIALS=3` and `TOOL_EVAL_TRIAL_TIMEOUT_MS=240000`. Verify the model digest before comparing results. Leave `TOOL_EVAL_INDEPENDENT_SEED` unset for standard cases. Follow the [paired draw instructions](../../../tool-eval/independent/README.md) for an independent comparison. Preserve the same seed privately for each pair and check that the case digests agree.

## Execution and permissions

- The [native](README.md#repeat-the-offline-checks) and [portable](README.md#verify-the-portable-windows-build-offline) executables each passed nine scripted offline checks. Both tool visibility settings passed the two shared tasks with identical grants.
- The [upgrade check](README.md#check-an-upgrade-offline) continued an existing chat from `c3155e08`, preserved files and policy, kept seven grants and removed `read_document`. Restoring the backup returned the original eight grants.
- In [fresh and upgraded profiles](README.md#count-approvals-in-a-disposable-profile), three identical `pwd` inspections took three one-time decisions or one explicit run-scoped decision. A new run asked again. Each profile had seven successful receipts and zero saved rules. The upgraded profile required the owner to enable the Custom shell grant again. This controlled check cannot estimate savings on the [earlier 45 approval requests](windows-autonomy.md).
- A [Windows desktop](../../../../docs/companion/desktop.md) check typed into a disposable Windows Forms window, invoked a button and read back the result. It used Windows UI Automation with a selected window. Desktop access still requires separate grants and per-action approval.
- Tool discovery passed 92 of 96 queries, including 54 of 54 development queries, 21 of 25 held positive queries and all 17 queries where no result was appropriate. Both [routing modes](../routing/README.md) passed all 18 checks. Missing usage is recorded as unknown.

## Packages and release gates

The Windows source tree was `b505f796d8fd64b07c689d57fd8d10e71487a875`. The native executable's SHA-256 was `d4bb6f7a1df3199b4686352bebc2c1a8f3a1bbed4eb3c002b8cca677a7bbdbbd`. The portable executable's was `65c637b1c34893d13fbb97170f19f2d54a3d9a1702a11f1dbca7a008ed1a34cc`. These are local snapshots. The engine and daemon sources were identical between the Linux and Windows builds.

- The NSIS archive passed integrity checks and its extracted payload matched the tested native executable. The ZIP contained the tested portable executable and README. Both executables contained all 19 web assets. Windows requires the [x64 Visual C++ v14 runtime](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist?view=msvc-170). Installer registration, uninstall and a full NSIS upgrade still need a disposable Windows VM.
- The Linux x64 build ran on Ubuntu 24.04 under WSL. The [terminal check](../../../../docs/companion/linux-execution.md#check-the-daemon-host) verified interaction and process cleanup. The Debian package passed install, reinstall, verification and purge in an isolated filesystem. It requires glibc 2.39 or newer. The extracted AppImage payload ran. FUSE mounting, a native graphical launch and Ubuntu 22.04 compatibility remain unverified. Native macOS interactive sessions remain disabled.
- The workspace test run passed 6,152 Rust tests counted once per suite and 3,780 TypeScript tests. There were 80 ignored Rust tests and two skipped web tests. Build, typecheck, lint and Rust lint passed with existing warnings. Focused checks covered the final packaging and pilot changes, including 16 release preflight tests with disposable keys, 19 package and workflow tests, 36 pilot guards and 15 settings checks.
- The update tests exercised file locks, signature verification with a disposable key and rollback after a health timeout. Replace the placeholder public key and **rebuild** before owner signing. Follow the [release checklist](../../../release/README.md#before-tagging). The four unsigned packages are local test artifacts.
- The installed paid comparison, fresh recovery trials with model-selected commands on an isolated account, and real email and calendar checks remain open. Live delivery requires a designated test mailbox, a second test address and a disposable Google account in an isolated profile. No personal account was connected.
