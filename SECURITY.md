# Security and private reporting

## Reporting a concern

Open the [repository Security tab](https://github.com/G9000/AnimaOS/security).
If **Report a vulnerability** is available, use it to contact the maintainers
privately. If it is unavailable and you have no verified private contact, ask
the maintainers for a private channel. A public request for contact should
contain no details about the issue.

In private, include the affected version or commit, platform, installation
method, expected behavior and observed impact. Describe which permissions
were granted and whether the host ran locally or on another machine. Remove
personal data, access tokens, owner links, prompts and file contents from any
examples. Keep live profiles, backups, databases and signing material private.

If a credential was exposed, revoke it at the provider and review recent
activity. Disconnect affected integrations until you can verify their access.
Preserve a private record of the affected version and time window.

## Scope

Include the daemon, supervisor, clients, connectors, packages, release tooling
and deployment configuration. Give the exact build when reporting an older
version. This project has no published backport schedule. Check the
[runtime security guide](docs/companion/runtime-security.md) for the boundaries
between owner sessions, approval rules and tool access.

## Maintaining the checks

- Review both root lockfiles. Run `bun audit --audit-level=low` and
  `cargo audit --deny unsound --deny yanked`. Record maintenance notices
  separately and trace them to their direct dependencies. Review the
  [Windows custody patches](packages/vendor/win-custody/PATCHES.md) against
  the upstream checksum and run the Windows tests when changing the fork.
- Verify scoped overrides and [local patches](patches/) with a frozen install
  and the affected package tests. Remove each workaround when its parent
  dependency supports the fixed version directly.
- When updating CI or release tooling, verify action commits against upstream
  releases and refresh image digests from the publisher. Update the release
  generator and its generated workflow together. Run
  `bun test tools/release/workflows.test.mjs deploy/vps/contracts.test.ts`.
- Compare the CI artifact named `locked-components-<commit>` with the expected
  inputs. Run `bun tools/release/locked-components.mjs` for the same CycloneDX
  JSON locally. It covers the root locks, including optional and build tools.
  Archive hashes identify the registry downloads. Local patch hashes are
  separate. The Windows fork digest covers its manifest and Rust sources.
  Inspect packaged files and image layers separately before release.
- Before distribution, follow the [release checks](tools/release/README.md)
  for the selected channel. Verify signatures, hashes and the upgrade path
  against the exact build. Keep credentials out of artifacts and test logs.
