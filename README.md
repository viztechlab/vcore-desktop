# VCORE Cowork Desktop

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D6.svg)](https://github.com/viztechlab/vcore-desktop/releases)
[![Latest Release](https://img.shields.io/github/v/release/viztechlab/vcore-desktop?label=Release)](https://github.com/viztechlab/vcore-desktop/releases/latest)

Native desktop client for **VCORE Cowork** - a Rust workspace serving an [Axum](https://github.com/tokio-rs/axum) API and a React/Vite UI inside a [Tauri 2](https://tauri.app/) shell. It brings the AI Cowork experience (multi-agent threads, team channels, rooms with a pixel working-area engine, workspace tools, skills/MCP, remote workspaces, a desktop Pilot companion) to a local, self-hosted desktop app.

MIT Licensed. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party components.

## Download & auto-updates

Prebuilt Windows packages are published on [GitHub Releases](https://github.com/viztechlab/vcore-desktop/releases):

- **Installer** (`VCORE-Cowork-Desktop-Setup-<version>.exe`) - per-user NSIS setup (no admin required), installs into `%LOCALAPPDATA%\Programs\VCORE Cowork Desktop`.
- **Portable** (`VCORE-Cowork-Desktop-Portable-<version>.zip`) - extract anywhere and run `vcore-cowork-desktop.exe`; all data stays inside `<exe folder>\data`.

The desktop app automatically checks GitHub Releases for newer versions matching its install mode (`Installer` or `Portable`), verifies SHA-256 checksums before applying, and updates in place without touching your data. You can also trigger checks manually from the **VC menu -> Check for Updates** or **Settings -> Storage & Updates**.

## Features

- **AI Cowork threads** - adaptive-drip streaming, tool calls with diffs, thinking blocks, turn folding, checkpoints/undo, forks, attachments (images, PDF, audio, video - natively or via a configured media proxy), context usage and compaction, unread indicators, mark read/unread, my-space notes and multi-profile support.
- **Rooms & Working Areas** - persistent pixel-art rooms (General office, team rooms, cinema, gaming/arcade, personal spaces), seated assistants that walk to their desks, live chat bubbles, follow camera, seats dock, per-room shared files, music player with shared room clock, screen sharing and owner-only `/clear`.
- **Team channels** - shared multi-user channels with a team roster, leader coordination, owner mode, tasks, voice, shared files, team media rail and remote (host/join) operation between desktops.
- **VCORE Pilot** - desktop companion orb (`crates/vcore-pilot`, `ui/src/pilot`): screen capture and pixel-diff verification, UI automation, native input, continuous and live voice, local Whisper transcription, window-aware tasks, review overlay and workflows.
- **Automations & Artifacts** - cron/event/manual automations (`AutomationsPanel`, workflow/shell/prompt/code actions), hosted artifact runtime over a bundled Node + SQLite (`resources/artifacts`, `ArtifactsPanel`) and GitHub-style publishing.
- **Voice & Audio** - live voice mode, continuous voice, Whisper models, Kokoro/Edge/local TTS, shared Voice & Audio settings for Chat and Pilot.
- **Pairing gateway** - HTTPS pairing between this desktop host and paired web/mobile clients with real-time Socket.IO sync.
- **Avatar Studio** - pixel avatar editor (body families, adaptive colour groups, auto shading, random) plus AI palette generation.
- **Studio hub** - assistants, skills (with the built-in antislop and Taste Skill 2.6 packs, plus GitHub/folder import), MCP servers, Vault credentials, workflows, automations, artifacts and channels.
- **Workspace tools** - file explorer and preview, terminal/PTY, Git, browser automation and CDP browser, remote workspaces, background processes, OCR/media conversion and Office document tooling.
- **Presence** - status, manual presence and status messages shared across the app.

## Tech stack

| Layer | Technology |
| --- | --- |
| Desktop shell | Tauri 2 (`src-tauri/`), Rust 2021 |
| Backend | Rust workspace - Axum 0.7, SQLx (SQLite), Tokio, Socket.IO, `rustls` |
| AI runtime | `vcore-llm`, `vcore-agent` (tool loop, MCP, media proxy, compaction), `vcore-tools`, `vcore-pilot` |
| Frontend | React 19, Vite 8, Tailwind CSS 4, CodeMirror 6, TypeScript 5.8 |
| Storage | SQLite (WAL) under the app data directory; migrations in `crates/vcore-db/migrations/` |

## Repository layout

```
VCORE DESKTOP/
  crates/
    vcore-core/       # shared config, model catalog, types
    vcore-db/         # SQLite pool + migrations + seed
    vcore-llm/        # LLM providers (OpenAI Chat/Responses, Anthropic, ...), media encoding
    vcore-tools/      # tool implementations (fs, shell, ...)
    vcore-agent/      # agent runner: tool loop, media proxy, compaction
    vcore-terminal/   # PTY / terminal sessions
    vcore-git/        # git operations
    vcore-remote/     # remote workspace (host/join) transport
    vcore-office/     # Office document generation helpers
    vcore-mcp/        # MCP client/server plumbing
    vcore-workflow/   # workflow engine
    vcore-pilot/      # desktop Pilot: capture, input, UIA, whisper, live voice, workflows
    vcore-server/     # Axum API server (modular route files under src/)
  src-tauri/          # Tauri desktop app shell and bundling config
  ui/                 # React + Vite frontend (src/components, src/rooms, src/pilot, ...)
  resources/          # Bundled artifact templates/runtime and remote-workspace builder snapshot
  skills/             # Built-in skill packs (antislop*, design-taste-frontend, taste-copywriting) embedded into the server
  .skills/            # Project-level skills used by coding agents
  docs/               # Architecture, parity and feature notes
  scripts/            # Toolchain bootstrap, cargo wrapper, dev/build helpers
  design/             # Static UI mockups
```

## Prerequisites

- **Windows 10/11** (the desktop bundle and `scripts/*.ps1` target Windows; Linux/macOS builds are not scripted here).
- **Rust + MinGW-w64 GNU toolchain** - easiest via `powershell -ExecutionPolicy Bypass -File scripts\setup-rust.ps1`, which finds a system toolchain or installs one into a space-free folder and persists `VCORE_TOOLS_DIR`.
- **Node.js 24.10+** with npm (for `ui/`; the Tauri build bundles `node.exe` for the artifact runtime, which needs `node:sqlite` backup support).

> GNU `gcc`/`ld` cannot link when its own install path contains spaces, and Cargo's `windres` breaks when the workspace path contains spaces. `scripts\cargo-env.ps1` handles both: it wraps `cargo`, picks a usable toolchain and switches `CARGO_TARGET_DIR` to a space-free directory (e.g. `%LOCALAPPDATA%\vcore-desktop-target`). Always run Cargo through it instead of a bare `cargo`.

## Quick start

```powershell
# 1. One-time: all development dependencies
#    Checks Node.js 24.10+ (installs LTS via winget when missing), ensures Rust + MinGW,
#    runs `npm ci` in ui/, stages the bundled OpenCode CLI, and reports optional NSIS.
powershell -ExecutionPolicy Bypass -File scripts\setup-dev.ps1

# 2a. Desktop dev (Vite on :5173 + Tauri window with HMR)
powershell -ExecutionPolicy Bypass -File scripts\dev-quick.ps1 -Target desktop

# 2b. Browser dev (Vite on :5173 + vcore-server on :8788, open http://localhost:5173)
powershell -ExecutionPolicy Bypass -File scripts\dev-quick.ps1 -Target browser
```

Both modes are also exposed as VS Code / VCORE tasks (`dev: quick desktop`, `dev: quick browser`) in `.vscode/tasks.json`.

Quick tasks start Vite and Cargo in parallel and launch the app once both are ready. Cargo checks for Rust changes on every run. Leave the task running for UI hot reload. Press Ctrl+C to stop both processes before switching modes. The launch time printed in the terminal excludes app initialization.

Quick tasks reuse staged EmulatorJS files while the inputs and outputs are unchanged. Delete `ui/.vite/emulator-files.json` to force a refresh. Production builds always stage the catalogue.

## Build, test and verify

```powershell
# Encoding/mojibake lint (all tracked text must be BOM-less UTF-8, LF; *.ps1/*.bat/*.cmd stay CRLF)
python scripts/check-encoding.py          # exit 1 on mojibake/invalid UTF-8/C1/BOM/CRLF/trailing whitespace/curly dash (em/en dash banned, use '-')
python scripts/check-encoding.py --fix    # auto-fix BOM/CRLF/trailing whitespace/curly dashes only (never mojibake)

# Rust check / tests (server has the API + unit tests)
powershell -ExecutionPolicy Bypass -File scripts\cargo-env.ps1 check -p vcore-server
powershell -ExecutionPolicy Bypass -File scripts\cargo-env.ps1 test  -p vcore-server

# Frontend typecheck + production bundle
cd ui
npx tsc --noEmit
npm run build
cd ..

# UI unit tests (rooms.test.cjs needs a debug server: see the notes in docs/COWORK_TOOL_PARITY.md)
node ui/tests/rooms.test.cjs

# Full release: UI build + workspace tests + optimized desktop exe + NSIS installer
#   -> dist\VCORE-Cowork-Desktop-Setup-<version>.exe  (per-user, no admin, NSIS MUI2)
powershell -ExecutionPolicy Bypass -File scripts\build-installer.ps1

# Portable package (folder + zip, no installer / registry / admin)
#   -> dist\VCORE-Cowork-Desktop-Portable-<version>\.zip
powershell -ExecutionPolicy Bypass -File scripts\build-portable.ps1

# Full GitHub Release bundle (Installer .exe + Portable .zip + latest.json with SHA-256)
#   Add -Publish to create and upload the GitHub Release via gh CLI
powershell -ExecutionPolicy Bypass -File scripts\build-release.ps1 -SkipTests
```

`build-installer.ps1` / `build-portable.ps1` accept `-SkipUiBuild`, `-SkipTests` (installer only) and `-SkipRustBuild` to reuse an existing `ui/dist` or release binary.

Release output: `%LOCALAPPDATA%\vcore-desktop-target\release\vcore-cowork-desktop.exe` (a linker warning about "multiple non-default manifests" is benign; if a previous exe is still running, Cargo writes a timestamped copy instead).

### Installer vs portable

- **Installer** (`dist\VCORE-Cowork-Desktop-Setup-<ver>.exe`): NSIS Modern UI 2, installs per-user to `%LOCALAPPDATA%\Programs\VCORE Cowork Desktop` (no UAC), Start Menu + Desktop shortcuts, uninstall entry under `HKCU\...\Uninstall\com.vcore.cowork.desktop`. User data stays in `%LOCALAPPDATA%\VCORE\CoworkDesktop` (chats, DB, profiles) and `%LOCALAPPDATA%\com.vcore.cowork.desktop` (WebView2 cache).
- **Portable** (`dist\VCORE-Cowork-Desktop-Portable-<ver>.zip`): extract anywhere and run `vcore-cowork-desktop.exe`. It ships a `portable.flag` file next to the exe; when present (or `VCORE_PORTABLE=1`), `profiles::portable_data_root()` puts everything in `<exe folder>\data` (SQLite DB, logs, tray prefs, named profiles, WebView2 cache) and the app uses ports `8798/8799/8800` plus `_portable` single-instance mutexes, so it runs side by side with an installed copy. No registry writes except the notification AppUserModelID / launch-at-login keys you opt into.

The debug server binary used for local API testing lives at `%LOCALAPPDATA%\vcore-desktop-target\debug\vcore-server.exe`.

## Configuration

| Variable | Purpose |
| --- | --- |
| `VCORE_DATA_DIR` | Data directory (SQLite database, uploads, workspaces). Defaults to the app data folder. |
| `VCORE_PORT` | API port for a standalone `vcore-server` (default `8788`). |
| `VCORE_MASTER_KEY` | Master key used to encrypt stored credentials/config (per data directory). |
| `VCORE_TOOLS_DIR` | Override location of the Rust + MinGW toolchain found by `scripts\cargo-env.ps1`. |
| `VCORE_UPDATE_FEED_URL` | Override the auto-updater manifest URL (defaults to public GitHub Releases `latest.json`). |

Local live-testing recipe (copied data dir, debug server on a spare port + Vite) is documented in [AGENTS.md](AGENTS.md).

## Documentation

- [AGENTS.md](AGENTS.md) - engineering guardrails: architecture conventions, modal/dialog rules, theming rules, room/panel conventions and live-verification recipe.
- [docs/COWORK_TOOL_PARITY.md](docs/COWORK_TOOL_PARITY.md) - feature-by-feature parity notes against the Cowork web app (what matches, what intentionally differs, and where the traps are).
- [docs/WORKING-AREAS.md](docs/WORKING-AREAS.md) - working-area/room scene engine and layout format.
- [docs/TEAM-REMOTE.md](docs/TEAM-REMOTE.md) - team channels and host/join operation across desktops.
- [docs/DESKTOP_PERFORMANCE.md](docs/DESKTOP_PERFORMANCE.md) - desktop memory benchmark and how to reproduce it.

## Acknowledgments

VCORE Cowork Desktop is an independent Rust + Tauri implementation. Its behaviour was developed alongside several open-source projects, and we thank their authors:

- **[OpenCode](https://github.com/anomalyco/opencode)** - agent-loop concepts used as behavioural references (provider-native model retries and backoff, context compaction, tool-output pruning, subagent depth handling, and overflow recovery).
- **[OpenChamber](https://github.com/btriapitsyn/openchamber)** - reference for the desktop tool catalog and background-process behaviour.
- **[AionUI](https://github.com/iOfficeAI/AionUi)** - referenced for team-tool behaviour.
- **[OpenSky](https://github.com/RebornQ/opensky)** - reference implementation studied for the Windows Pilot companion (desktop control, local commands, consent and capture).
- **[models.dev](https://models.dev)** - the bundled `crates/vcore-core/catalog/provider-models.json` is a trimmed snapshot of the models.dev catalog (MIT), with per-provider logo files credited in place.

Bundled and on-demand third-party components with their own licenses - including **OpenCode CLI** (MIT, staged at build time), **ONLYOFFICE Document Server / `onlyoffice-x2t-wasm`** (GNU AGPLv3, downloaded on demand when enabling the Office editor), **OfficeCLI** (Apache-2.0, optional CLI), the Taste Skill 2.6 and web-quality-skills packs, OFL fonts, EmulatorJS/libretro cores (MIT/GPL-family), and the audio-capturer DLL in the remote-workspace builder - are inventoried in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Routine npm/Cargo dependencies are listed there by family; run `cargo about` / your lockfile audit for the full per-package inventory.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). In short: read `AGENTS.md` first, keep UI copy in English, use themed controls, verify with the checks above, and keep commits small and focused.

## Security

See [SECURITY.md](SECURITY.md). Never commit `.env*`, SQLite databases, uploaded files, tokens or machine-specific paths.

## License

[MIT](LICENSE) © 2026 VCORE
