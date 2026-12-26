# Windows update and rollback rehearsal · 26 December 2026

**The published-release check stays open.** No release exists, so this rehearsal updated between two local builds from a private loopback feed. It found three faults in the updater. All three are fixed, with a regression test each. Nothing was published.

## What was isolated

The setup installer (`-setup.exe`) was **not run**. It writes the uninstall entry, login entry and shortcuts of the signed-in Windows account, and it stops for any running `anima.exe`. None of that can be redirected, and Windows Sandbox was not enabled on this computer. An installer build has no built-in updater, so its update is a second run of the setup program.

The portable build was tested as the real release executable. Each run had its own program folder, home, data, temporary folder, ports and credential namespace. Autostart, tray, dialogs and browser opening were off.

The updater's server names, release key and trust roots are compiled in and have no override. We added none. The rehearsal builds, made in throwaway checkouts, carried an uncommitted patch: a distinct version number, a throwaway release key, one extra throwaway certificate authority, and GitHub's two host names pointed at loopback. HTTPS, certificate, host, checksum, signature and signed-version checks all stayed on. These builds are not release candidates.

## Builds

All are Windows x64 portable release builds with the bundled console. "Fixed" adds the updater changes described below.

| Build            | Revision                                                                                     | Version | Data format | Executable SHA-256                                                 |
| ---------------- | -------------------------------------------------------------------------------------------- | ------- | ----------: | ------------------------------------------------------------------ |
| Old              | [6ea3620d](https://github.com/G9000/AnimaOS/commit/6ea3620d57cf8ca75f00d20f6d6e12c704a61813) | 0.1.0   |          34 | `a3dccc727eb8fc45452ab1ae1f41360372dea9166db8e1e5faf726d232f2e6e8` |
| Old, fixed       | 6ea3620d                                                                                     | 0.1.0   |          34 | `cc69407c522f3592bf43f39f1d9cb4c8c7c9cee11ca9757b4501b7fba86ab628` |
| Old, same format | [c3155e08](https://github.com/G9000/AnimaOS/commit/c3155e08e7bf226b266444f3e731ac4edfee58e3) | 0.1.0   |          35 | `7aa18b839205bf5127dff98e5d9ade09fd41b2ecc3f02396bc69a2e9bfffcfea` |
| New              | [a4322ddd](https://github.com/G9000/AnimaOS/commit/a4322ddd)                                 | 0.2.0   |          35 | `5ac2186e580c45eecc557f31d3d0f30951408c79415da8a6c058144ee20cbc11` |
| New, fixed       | a4322ddd                                                                                     | 0.2.0   |          35 | `ef071d36deec4cd8790f7cd8181e8d013c4073c618742584068059b39560d5d0` |

6ea3620d was added because c3155e08 already uses the same data format as main. Only a format change shows whether a rollback gets usable data back.

Before each update the old version held two chats, changed agent settings, strict permission mode with a blocked pattern, a scheduled task and a connection record. Each check read them back through the API and compared them. The connection record had no credential.

## Results

| Scenario                                                                                                                                        | Before the fixes                                                                                                           | With the fixes                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Update with a data format change (34 to 35)                                                                                                     | Passed. The program file was missing for 252 to 389 ms                                                                     | Passed, never seen missing                                                               |
| Update from c3155e08, no format change                                                                                                          | Not run                                                                                                                    | Passed. A rollback after a crash passed too. This installed copy had the unfixed updater |
| New version cannot take its port                                                                                                                | Rolled back in about 60 s, data intact                                                                                     | Same                                                                                     |
| New version crashes after converting the data                                                                                                   | **Failed.** The old program came back but refused the converted data and could not start                                   | Passed. Old program and old data back, about 60 s                                        |
| Same, installed copy still has the unfixed updater                                                                                              |                                                                                                                            | Passed. The new version does the rollback                                                |
| Correctly signed package whose program exits at once                                                                                            | **Failed.** Nothing ran afterwards and `anima start` failed                                                                | Refused before anything changed. The old server kept running                             |
| Altered archive; altered archive with matching checksum; another signing key; signature of another version; no signature; download cut half way | All six refused. Same server process, program, data and folders                                                            | Same                                                                                     |
| Killed during the download                                                                                                                      | Old version runs, data intact                                                                                              | Same                                                                                     |
| Killed during the install, at several delays                                                                                                    | **Failed.** The program file was missing when killed 150 to 300 ms after the install began (six of eleven kills, two runs) | Passed at eight delays from 0 to 2.5 s. The old or the new version ran, data intact      |
| Killed before the new version was confirmed                                                                                                     | The next start runs and confirms the new version                                                                           | Same                                                                                     |
| Older version opened on converted data                                                                                                          | Format 34 to 35: refuses to start and leaves the data unchanged. c3155e08, same format: runs, data intact                  | Same                                                                                     |
| Owner asks to go back after a successful update                                                                                                 | Not offered                                                                                                                | Not offered                                                                              |

## Faults and fixes

1. **A rollback returned the program but not the data.** The new version now copies the files in `data/` before its server first opens them, and puts them back with the old program. An interrupted rollback is finished at the next start. The files written by the failed version are kept until an update succeeds. Because the new version does this, it also protects people who update from a build without the fix.
2. **A package that cannot start left nothing running.** The rollback lives in the new program, so a program that never starts cannot roll back. The updater now runs the verified program once and checks its version before it stops the old one.
3. **A kill during the swap could leave no program.** The old code renamed the running program away before it moved the new one in. The swap is now a single rename, so either the old or the new program is always there. A kill can leave a staged copy of the program (about 170 MB) beside it. The fixed version deletes such copies once they are an hour old.

## Failed and void runs

The failures marked in the table are faults of the unfixed updater. In addition:

- One build of c3155e08 failed to compile. The three checkouts shared a build cache and Cargo reused crates from another revision. Sources were marked as changed before every later build. The logs show that the other builds had recompiled every workspace crate.
- One run of the kill scenario was void because the script put the old program back on converted data. Two more were void because the script's copy of the data lost the private permissions of the document folder, which the server correctly refused.
- Two runs with the blocked port were void. The script did not close its own connections and hung after the rollback had succeeded. The third run completed. Another scenario could not start because one of these runs still held the feed port. It passed when repeated.
- The ignored health-check rollback test failed once. The computer slept for 20 minutes during the run, which used up the test's 90-second limit. Run alone afterwards, it passed in 66 seconds.

## What this does not show

- A download from GitHub, the release workflow, the real signing key and its placeholder check, or cargo-dist's archives.
- The setup installer's upgrade, refusal of a downgrade, shortcuts and uninstall. The login entry after an update. SmartScreen and antivirus prompts. The tray and console Update buttons.
- A power cut. Kills ended processes only.
- Folders inside `data/` (uploads, document copies, checkpoints, models) and stored credentials. They are not part of the copy, so a future format change there needs its own way back.
- macOS and Linux. The new unit tests run there, but no update was rehearsed.

The steps for the first two published releases are in the [release guide](../../../release/README.md#first-published-update). In the repository, `bun run --filter anima test` repeats the refusals, swap, data copy and interrupted rollback. The slow health-check rollback is the ignored test `portable_update_rolls_back_after_health_timeout`.
