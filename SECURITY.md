# Security Policy

VCORE Cowork Desktop is a local-first AI workspace application. It stores conversations, credentials and workspace files on the machine running the app and talks to LLM providers and remote workspaces you configure.

## Reporting a vulnerability

Please **do not** open a public issue for security problems. Report them privately via [GitHub Private Security Advisories](https://github.com/viztechlab/vcore-desktop/security/advisories/new) with:

- a short description of the issue and affected component (crate / route / UI surface),
- reproduction steps or a proof of concept,
- the app version / commit hash.

We will acknowledge the report and coordinate a fix and disclosure timeline with you.

## Release & update integrity

- Official Windows Installer and Portable packages are published on [GitHub Releases](https://github.com/viztechlab/vcore-desktop/releases) alongside a `latest.json` manifest containing SHA-256 checksums.
- The desktop auto-updater verifies the SHA-256 digest of every downloaded package before applying it and aborts immediately on mismatch.

## Handling secrets and local data

- Never commit `.env*`, SQLite databases (`*.db*`), `.vcore/`, `storage/`, tokens, keys or exported credentials.
- Credentials and API keys entered in the app are stored encrypted with the data directory's master key (`VCORE_MASTER_KEY`); anything under the data directory should be treated as sensitive.
- Remote workspace / host-join access is authenticated per connection; only share join tickets or host links with people you trust.
- When sharing logs or diagnostics, redact API keys, tokens, file paths and conversation content.

## Supported versions

The project is under active development (`0.1.x`). Security fixes are applied to the current `main` branch; please test against the latest commit before reporting.
