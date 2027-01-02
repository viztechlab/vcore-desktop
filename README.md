<p align="center">
  <img src="ui/public/assets/brand/icon-192.png" alt="VCORE Cowork Desktop" width="84" />
</p>

<h1 align="center">VCORE Cowork Desktop</h1>

<p align="center">
  <strong>The All-in-One Local AI Harness</strong><br />
  Multi-CLI Agent Runtime &middot; Remote MCP Connector &middot; 5-Channel Media Proxy &middot; Database Studio &middot; Living Pixel Rooms &middot; Team Cowork &middot; VCORE Pilot
</p>

<p align="center">
  <a href="https://github.com/viztechlab/vcore-desktop/releases/latest">
    <img src="https://img.shields.io/github/v/release/viztechlab/vcore-desktop?label=Release&color=2563EB&style=flat-square" alt="Latest Release" />
  </a>
  <a href="https://github.com/viztechlab/vcore-desktop/releases">
    <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D6?style=flat-square&logo=windows" alt="Platform: Windows 10/11" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-10B981?style=flat-square" alt="License: MIT" />
  </a>
  <img src="https://img.shields.io/badge/Stack-Rust%20%2B%20Tauri%202%20%2B%20React%2019-6366F1?style=flat-square" alt="Rust + Tauri 2 + React 19" />
  <img src="https://img.shields.io/badge/Protocol-MCP%20Streamable%20HTTP%20%2B%20ACP-0EA5E9?style=flat-square" alt="MCP Streamable HTTP + ACP" />
</p>

<p align="center">
  <a href="#1-all-in-one-agent-harness">Agent Harness</a> &middot;
  <a href="#2-remote-mcp-connector">Remote MCP</a> &middot;
  <a href="#3-5-channel-multimodal-media-proxy">Media Proxy</a> &middot;
  <a href="#4-database-studio">Database Studio</a> &middot;
  <a href="#5-living-pixel-rooms-office-cinema--37-console-arcade">Pixel Rooms</a> &middot;
  <a href="#6-multi-user-cowork--remote-pairing">Team Cowork</a> &middot;
  <a href="#7-zero-leak-resource-sharing--studio-hub">Sharing &amp; Studio</a> &middot;
  <a href="#8-vcore-pilot">VCORE Pilot</a> &middot;
  <a href="#download--auto-updates">Download</a>
</p>

<p align="center">
  <img src="docs/images/hero-banner.jpg" alt="VCORE Cowork Desktop - All-in-One Local AI Harness" width="100%" />
</p>

---

## Why VCORE? One Local Harness Instead of Ten Disconnected Tools

**VCORE Cowork Desktop** is a native, local-first **Rust + Tauri 2** desktop application that unifies your entire AI engineering, data, automation, and team collaboration workflow into one fast, self-hosted workspace backed by local SQLite.

| What You Usually Juggle | How VCORE Unifies It |
| --- | --- |
| Separate terminal tabs for Claude Code, Codex, Gemini CLI, Copilot, OpenCode, and API chats | **One unified harness** with a native Rust agent loop + **10+ built-in CLI agents** (`Native`, `VCORE MCP`, and `Hybrid` modes) and warm ACP session pooling |
| Web AI subscriptions (Claude.ai, ChatGPT, Gemini, Grok) trapped without local files or MCPs | **Remote MCP Connector** exposes local workspace tools + upstream MCPs over OAuth 2.1 HTTPS (`/mcp`) with desktop approval gates |
| Text-only or coding LLMs that cannot read screenshots, PDFs, audio, or video | **5-Channel Multimodal Media Proxy** routes images, PDFs, audio, video, and image generation through specialist proxy models with run-level hash caching |
| Standalone SQL clients + manual schema inspection + separate BI charts | **Database Studio** connects to 6 DB families with ER diagrams, schema diff, BI dashboards, backup/restore, and **20 dedicated `sql_*` AI tools** |
| Isolated solo AI chats with no shared presence or team hangout | **Living Pixel Rooms** (Office, Cinema Hall, 37-console Retro Arcade) + **LAN Host/Join Team Channels** + **Zero-Leak Resource Sharing** |
| Fragile OS macros or separate voice/computer-use wrappers | **VCORE Pilot** floating companion orb with Windows UIA, pixel-diff verification, local Whisper voice, input guards, and review overlays |

---

## Feature Showcase

### 1. All-in-One Agent Harness

<p align="center">
  <img src="docs/images/all-in-one-harness.jpg" alt="VCORE All-in-One Multi-CLI Agent Harness" width="100%" />
</p>

Run VCORE's **native Rust agent runtime** alongside every major coding CLI and direct model provider from one interface - with full streaming diffs, thinking blocks, checkpoints/undo, thread forks, and context compaction.

- **10+ Built-in CLI Agents + Direct APIs:** First-class support for **Antigravity CLI**, **Claude Code**, **OpenAI Codex CLI**, **GitHub Copilot CLI**, **Gemini CLI**, **OpenCode ACP**, **Cursor CLI**, **Kiro CLI**, **Qwen Code CLI**, and **Cline CLI**, plus direct **OpenAI**, **Anthropic**, **Google**, **Ollama**, **OpenAI-compatible**, and **Orchestrator** backends.
- **3 Execution Modes (`Native` / `VCORE MCP` / `Hybrid`):** Let a CLI use its own tools, lock it to VCORE's workspace & permission bridge, or combine both. For **remote workspaces**, non-Antigravity CLIs run locally in `VCORE MCP` or `Hybrid` mode via `vcore_remote` with **zero remote CLI installation**.
- **Warm ACP Session Pool & Watermark Resume:** Consecutive turns resume upstream sessions (`--conversation`, `--resume`, `codex exec resume`) and reuse pooled ACP processes (10-minute idle reaper, mid-thread `session/set_model`) so prompt caches stay hot instead of replaying from turn 1.
- **Git Worktree Isolation & Writable Subagents:** Spawn isolated detached checkouts per writable subagent, inspect the unified diff in **Preview Merge** (digest-verified), and apply clean patches without touching your main working tree prematurely.
- **Automatic Verification, LSP Diagnostics & Model Lab:** Configure automatic foreground test verification loops (`npm test`, `cargo test`), get built-in **JS/TS** and external **Rust / Python / Go / C++** LSP diagnostics on edits, race 2-4 models side-by-side in **Model Benchmark Lab**, and track USD costs per run.

---

### 2. Remote MCP Connector

<p align="center">
  <img src="docs/images/remote-mcp-connector.jpg" alt="VCORE Remote MCP Connector Architecture" width="100%" />
</p>

Already paying for **Claude web, ChatGPT, Gemini web, or Grok** and want to put that extra subscription quota to work on your real local codebase?

- **One HTTPS Endpoint (`https://<tunnel>/mcp`):** Exposes VCORE's built-in workspace tools (files, search, Git, terminal) **and** all of your active upstream MCP servers over standard **MCP Streamable HTTP**.
- **Standards-Compliant OAuth 2.1 + Bearer Auth:** Full **PKCE + Dynamic Client Registration + RFC 9728 / RFC 8414 discovery** with a **6-digit VCORE PIN** browser approval flow, plus optional static Bearer tokens for scripts and custom clients.
- **Built-in Tunnel Providers:** Rides on the same gateway as Device Pairing - pick **Cloudflare Quick Tunnel**, **Cloudflare Named Tunnel** (browser login or Zero Trust token), **Microsoft Dev Tunnels**, **Tailscale Funnel**, **ngrok**, **LAN**, or a custom reverse proxy.
- **Desktop Approval Gates & Instant Revocation:** Bind requests to a specific thread or workspace, enforce your permission policy (`Ask`, `Auto`, `Allow`, `Read-Only`), approve sensitive tool calls live on your PC (`Allow Once` / `Allow Always` / `Deny`), and revoke any connected client in one click.

---

### 3. 5-Channel Multimodal Media Proxy

<p align="center">
  <img src="docs/images/multimodal-media-proxy.jpg" alt="VCORE 5-Channel Multimodal Media Proxy" width="100%" />
</p>

Never compromise between your favorite reasoning/coding model and multimodal input again. VCORE intercepts media attachments before each LLM call and routes them cleanly through per-modality proxy backends:

- **Vision Proxy (Images & UI Mockups):** Uses an adaptive dual-mode analyzer - automatically outputting either a structured visual description or a **developer-ready UI/design spec** (component hierarchy, layout structure, exact HEX colors, typography, spacing, and verbatim text) so any text-only coding LLM can rebuild mockups accurately.
- **PDF Proxy:** Extracts document structure, headings, verbatim body text, Markdown tables, and figure descriptions for models without native PDF input.
- **Audio Proxy:** Produces `[MM:SS]` timestamped, speaker-diarized transcriptions and non-speech audio cues.
- **Video Proxy:** Generates chronological `[MM:SS]` scene logs covering on-screen actions, verbatim OCR text, and spoken dialogue.
- **Image Gen Proxy:** Delegates image generation requests to a dedicated image-capable backend from any chat model.
- **Process-Wide Hash Caching & App-Wide Reach:** Successful proxy analyses are hash-cached so multi-step agent loops describe each attachment once - and your Vision Proxy works seamlessly across **Chat**, **Avatar Studio**, and **VCORE Pilot**.

---

### 4. Database Studio

<p align="center">
  <img src="docs/images/database-studio.jpg" alt="VCORE Database Studio" width="100%" />
</p>

A full native SQL IDE built directly into **VCORE AI Studio -> Database**, backed by pooled Rust connections (`PgPool`, `MySqlPool`, persistent Windows .NET SQL Server/ODBC worker) and an AI assistant with **20 dedicated `sql_*` tools**.

- **6 Engine Families:**
  - **SQLite** (active local profile DB, WAL-safe online editable working copies, or arbitrary `.db` files)
  - **PostgreSQL family** (PostgreSQL, CockroachDB, Redshift, YugabyteDB, Aurora PostgreSQL, Neon, Supabase)
  - **MySQL family** (MySQL, MariaDB, TiDB, Aurora MySQL, SingleStore)
  - **SQL Server & Azure SQL** (Windows or SQL authentication)
  - **Microsoft Access** (`.accdb` / `.mdb` 64-bit DSN-less ODBC / ACE OLE DB)
  - **Windows ODBC** (64-bit system/user DSNs)
- **Visual Schema & Data Power Tools:** Compact virtualized grid (up to 50,000 rows/page + **500,000-row streaming export** to CSV/JSON/JSONL/SQL), **Interactive ER Diagram** (draggable cards, Bezier FK arrows, 1-hop focus, SVG export), **Structural Schema Diff** with reviewable migration SQL, **Table Designer**, **Smart Import Wizard** (CSV/JSON/JSONL/multi-sheet Excel), **BI Charts & Dashboards**, **Execution Plan View**, **Activity Monitor**, and **Quick Search (`Ctrl+P` / `Ctrl+K`)**.
- **Native Backup & Restore Manager:** 3-tab manager (**Backup / Restore / History**) supporting native SQL Server `BACKUP/RESTORE DATABASE`, `pg_dump`/`pg_restore`, `mysqldump`/`mysql` (with pure-Rust SQL fallback), WAL-safe SQLite online backups, and atomic Access backups.
- **Enterprise-Safe Connectivity:** AES-256-GCM encrypted passwords, OpenSSH bastion **SSH Tunnels**, `LOCAL / DEV / STAGING / PROD` environment warning accents, bind parameters, manual **`Begin TX / Commit / Rollback`** sessions, and staged inline cell editing with SQL preview.
- **20 Scoped `sql_*` AI Tools:** Strictly isolated to Database Studio (never leaked into regular chats) - read/analyze (`sql_schema`, `sql_columns`, `sql_relationships`, `sql_indexes`, `sql_explain`, `sql_review`, `sql_validate`, `sql_table_stats`, ...) and edit/run (`sql_create_tab`, `sql_update_tab`, `sql_edit_tab`, `sql_execute`).

---

### 5. Living Pixel Rooms: Office, Cinema & 37-Console Arcade

<p align="center">
  <img src="docs/images/living-pixel-rooms.jpg" alt="VCORE Living Pixel Rooms - Office, Cinema Hall, and Retro Arcade" width="100%" />
</p>

Turn your local AI workspace into a living pixel-art studio where assistants and teammates actually inhabit the room alongside you:

- **Pixel Office & Working Areas:** Persistent pixel-art rooms (General Office, Team Rooms, Personal Spaces) with seated AI assistants walking to their desks, live paper speech bubbles, follow camera, **Seats dock**, per-room shared files, synced music player, screen sharing, and the same full-power compact `ChatStage` in a resizable side panel.
- **Working Area & Multi-Floor Editor:** Design custom layouts in **Canvas Studio**, paint with custom 32px PNG/WebP sprite sheets in **Custom Layout**, stack **Multi-Floor Buildings** (up to 10 floors / 100 desks), or let **AI Assist** redesign your floor plan from text or image references.
- **Avatar Studio:** Customize human or robot pixel characters with adaptive color palettes, auto shading, randomizer, and **AI palette generation** (including vision reference image input).
- **Cinema Hall:** Gather teammates in a tiered velvet-seat watch-party theater with dimmed house lights, curtains, synchronized stage screen sharing, live speech bubbles, and click-a-seat direct messaging.
- **Retro Gaming & Arcade Room:** Built-in **EmulatorJS / libretro** engine supporting **37 classic consoles & arcade systems** (NES, SNES, N64, PlayStation, Sega Saturn, Sega CD, Mega Drive, Game Boy / GBC / GBA, Nintendo DS, Neo Geo, Arcade FBNeo & MAME 2003+, PC Engine, Atari 2600-Jaguar, Amiga, Commodore 64, and more) with host ROM library scanning, quick save states, physical controller & on-screen virtual gamepad support, and couch multiplayer/spectating.

---

### 6. Multi-User Cowork & Remote Pairing

<p align="center">
  <img src="docs/images/team-cowork-pairing.jpg" alt="VCORE Multi-User Cowork and Remote Pairing" width="100%" />
</p>

Collaborate with human teammates and AI agents across machines without handing your source code to a third-party cloud:

- **LAN Host / Join Team Channels (`:8790` TLS):** Enable Host mode to share a live workspace folder over a locally generated TLS certificate using one-time 30-minute invite codes. Assign granular permissions per member (**Viewer**, **Editor**, or **Editor + full host terminal**), assemble multi-assistant rosters with a crowned **Leader** agent, use conflict-aware live file editing, upload unlimited-size staged attachments, join LAN voice/screen share, and listen together via a synchronized **Music queue**.
- **Remote Device Pairing Gateway:** Access your desktop's full VCORE UI, API, and real-time Socket.IO stream from any phone, tablet, or remote browser by redeeming a short-lived **6-digit pairing code** (HttpOnly `vcore_pair` cookie) over LAN, Cloudflare Tunnel, Dev Tunnels, Tailscale Funnel, or ngrok.
- **Remote Workspaces & Desktop as Agent:** Connect directly to **Linux SSH** servers (automatically adopting existing `~/.vcore-agent` installs from the Cowork web ecosystem without disruption) or **Windows HTTPS Agents** - or pair another VCORE desktop as a private remote workspace agent.

---

### 7. Zero-Leak Resource Sharing & Studio Hub

<p align="center">
  <img src="docs/images/studio-sharing-hub.jpg" alt="VCORE Zero-Leak Workspace Sharing and Studio Hub" width="100%" />
</p>

Configure your AI stack once on Host and share it safely across your entire team - plus automate everything from **VCORE AI Studio**:

- **Zero-Leak Workspace Sharing:** Toggle sharing to **Everyone in VCORE Workspace** or **Named Teammates** for **AI Backends**, **Provider Groups**, **Custom Assistants**, **Skills**, **MCP Servers**, **DAG Workflows**, and **Hosted Artifacts**. Recipients can use shared resources directly in Host & team workspaces without ever viewing raw API keys or modifying your originals.
- **Skills & Slash Playbooks:** Reusable `/skill` playbooks and auto-injected workspace rules. Ships with built-in **Antislop** quality packs and **Taste Skill 2.6**, plus one-click GitHub and local folder import.
- **Credentials Vault:** AES-256-GCM encrypted secrets injected safely as `{cred.<code>.token}` placeholders **only** for allowlisted destination hostnames.
- **Visual DAG Workflows & Cron/Event Automations:** Build visual multi-node workflows (triggers, LLM/agent steps, conditional branches, shell commands) and schedule `prompt`, `shell`, `workflow`, or sandboxed `node:vm` JS `code` actions on cron schedules, intervals, one-shot timers, or agent lifecycle events (`agent.run.finished`, etc.).
- **Hosted Artifacts (Dev -> Live):** Build full HTML + Node + SQLite interactive web apps right inside VCORE, iterate in Dev, publish to Live, and export/import portable `.json` source bundles.
- **External Chat Channels & Persistent Memory:** Bridge **Telegram, Slack, Discord, and WhatsApp** bots into Cowork threads via isolated webhook tokens, and keep lasting AI context across layered memory files (`user-instructions`, `preferences`, `lessons`, `session`, todos, plans, and automatic `AGENTS.md` / `CLAUDE.md` discovery).

---

### 8. VCORE Pilot

<p align="center">
  <img src="docs/images/vcore-pilot.jpg" alt="VCORE Pilot - Voice-First Desktop Companion" width="100%" />
</p>

Meet **VCORE Pilot** - a floating desktop companion orb that sees your Windows screen, understands your voice, and operates native desktop apps with verifiable safety:

- **Screen Vision & Windows UI Automation (UIA):** Captures windows and combines vision models (including your configured **Vision Proxy** or local vision model) with native Windows UIA inspection for accurate targeting.
- **Pixel-Diff Verification & Safe Input Guard:** Verifies screen state changes after native mouse/keyboard actions via pixel-diff checks, protects you with an input guard, and surfaces a live **Review Overlay** and cost tracker.
- **Live & Continuous Voice:** Talk hands-free using local **Whisper** transcription and **Kokoro / Edge / local TTS**, sharing unified Voice & Audio settings between Chat and Pilot.
- **Window-Aware Tasks & Repeatable Workflows:** Run targeted tasks against specific windows and save multi-step desktop routines as reusable Pilot workflows.

---

### 9. Built-in Workspace & Productivity Suite

| Capability | Details |
| --- | --- |
| **Office Suite** | Inline preview and authoring for `.docx`, `.xlsx`, and `.pptx` via on-demand **ONLYOFFICE Document Server (`onlyoffice-x2t-wasm`)** and optional **OfficeCLI** |
| **Built-in Browser & CDP** | Embedded WebView2 browser panel plus headless/CDP browser automation tools |
| **Terminal, Git & Explorer** | Native PTY terminal sessions, interactive Git panel (stage, diff, commit, remotes, worktrees), file explorer with live preview, and OCR/media conversion |
| **Multi-Profile Isolation** | Run isolated color-coded profiles (Work, Personal, Testing) simultaneously with separate SQLite databases, settings, and automatic non-colliding ports |
| **Presence & Notifications** | Shared manual presence & status messages (with auto-expiry), desktop notifications, and optional SMTP email alerts |

---

## Download & Auto-Updates

Prebuilt Windows 10/11 packages are published on **[GitHub Releases](https://github.com/viztechlab/vcore-desktop/releases)**:

| Package | File Pattern | Best For |
| --- | --- | --- |
| **Installer (NSIS)** | `VCORE-Cowork-Desktop-Setup-<version>.exe` | Per-user install to `%LOCALAPPDATA%\Programs\VCORE Cowork Desktop` (no admin / UAC required), Start Menu & Desktop shortcuts; data stored in `%LOCALAPPDATA%\VCORE\CoworkDesktop` |
| **Portable (ZIP)** | `VCORE-Cowork-Desktop-Portable-<version>.zip` | Extract anywhere and run `vcore-cowork-desktop.exe`; ships `portable.flag` so all DBs, profiles, logs, and WebView2 cache stay in `<exe folder>\data` on separate ports (`8798/8799/8800`), running side-by-side with an installed copy |

The app automatically checks GitHub Releases for updates matching your install mode (`Installer` or `Portable`), verifies **SHA-256 checksums** before applying, and updates in place without touching your data. You can also check manually via **VC menu -> Check for Updates** or **Settings -> Storage & Updates**.

---

## Architecture & Tech Stack

| Layer | Technology |
| --- | --- |
| **Desktop Shell** | Tauri 2 (`src-tauri/`), Rust 2021, Windows Job Object lifecycle management |
| **Backend Server** | Rust workspace - Axum 0.7, SQLx (SQLite WAL), Tokio, Socket.IO, `rustls`, OAuth 2.1 / MCP Streamable HTTP |
| **AI & Pilot Runtime** | `vcore-llm`, `vcore-agent` (tool loop, 5-channel media proxy, compaction, worktrees), `vcore-tools`, `vcore-mcp` (MCP + ACP), `vcore-workflow`, `vcore-pilot` |
| **Frontend UI** | React 19, Vite 8, Tailwind CSS 4, CodeMirror 6, TypeScript, EmulatorJS |
| **Local Storage** | SQLite (WAL) with versioned migrations in `crates/vcore-db/migrations/` and AES-256-GCM encrypted secrets |

<details>
<summary><strong>Explore Repository Layout</strong></summary>

```text
VCORE-DESKTOP/
  crates/
    vcore-core/       # shared config, model catalog, crypto, types
    vcore-db/         # SQLite pool + migrations + seed
    vcore-llm/        # LLM providers (OpenAI, Anthropic, Google, Ollama, ACP, CLI adapters), media encoding
    vcore-tools/      # built-in tool implementations (fs, shell, git, browser, office, ...)
    vcore-agent/      # agent runner: tool loop, 5-channel media proxy, compaction, worktree subagents
    vcore-terminal/   # PTY / terminal sessions
    vcore-git/        # git operations
    vcore-remote/     # remote workspace (host/join, SSH, HTTPS agent) transport
    vcore-office/     # rooms, avatars, workspace shares, Office helpers
    vcore-mcp/        # MCP client/server, ACP plumbing, official catalog, vault
    vcore-workflow/   # visual DAG workflow engine
    vcore-pilot/      # desktop Pilot: capture, input, UIA, pixel-diff, whisper, live voice, workflows
    vcore-server/     # Axum API server (MCP connector, pairing, database_studio, arcade, studio, automations, ...)
  src-tauri/          # Tauri 2 desktop shell, self-updater, multi-profile manager, bundling config
  ui/                 # React 19 + Vite frontend (components, rooms, pilot, database, ...)
  resources/          # Bundled artifact templates/runtime and remote-workspace builder snapshot
  skills/             # Built-in skill packs (antislop*, design-taste-frontend, taste-copywriting)
  docs/               # Architecture guides, parity notes, and README showcase graphics
  scripts/            # Toolchain bootstrap, cargo wrapper, dev/build/release helpers
  design/             # Brand icons, avatars, and static UI mockups
```

</details>

---

## Quick Start (Build from Source)

### Prerequisites

- **Windows 10/11** (the desktop bundle and `scripts/*.ps1` target Windows).
- **Rust + MinGW-w64 GNU toolchain** - automated via `powershell -ExecutionPolicy Bypass -File scripts\setup-rust.ps1`, which locates or installs a toolchain in a space-free folder and sets `VCORE_TOOLS_DIR`.
- **Node.js 24.10+** with npm (for `ui/` and the bundled `node:sqlite` artifact runtime).

> [!NOTE]
> GNU `gcc`/`ld` cannot link when its install path contains spaces, and Cargo's `windres` breaks when the workspace path contains spaces. Always invoke Cargo via `scripts\cargo-env.ps1` instead of bare `cargo` - it picks a clean toolchain and points `CARGO_TARGET_DIR` to a space-free path (`%LOCALAPPDATA%\vcore-desktop-target`).

### One-Time Setup & Dev Launch

```powershell
# 1. One-time setup: checks Node.js 24.10+, Rust + MinGW, runs npm ci in ui/,
#    stages bundled OpenCode CLI, and checks optional NSIS
powershell -ExecutionPolicy Bypass -File scripts\setup-dev.ps1

# 2a. Desktop dev (Vite on :5173 + Tauri window with HMR)
powershell -ExecutionPolicy Bypass -File scripts\dev-quick.ps1 -Target desktop

# 2b. Browser dev (Vite on :5173 + vcore-server on :8788, open http://localhost:5173)
powershell -ExecutionPolicy Bypass -File scripts\dev-quick.ps1 -Target browser
```

Both modes are also exposed as VS Code tasks (`dev: quick desktop`, `dev: quick browser`) in `.vscode/tasks.json`. Quick tasks reuse staged EmulatorJS files while inputs are unchanged (delete `ui/.vite/emulator-files.json` to force a refresh; production builds always stage the full catalog).

<details>
<summary><strong>Build, Test, Packaging &amp; Environment Variables</strong></summary>

### Verification & Release Commands

```powershell
# Encoding / mojibake / dash lint (BOM-less UTF-8, LF; *.ps1/*.bat/*.cmd stay CRLF; ASCII '-' only)
python scripts/check-encoding.py
python scripts/check-encoding.py --fix

# Rust check & tests
powershell -ExecutionPolicy Bypass -File scripts\cargo-env.ps1 check -p vcore-server
powershell -ExecutionPolicy Bypass -File scripts\cargo-env.ps1 test  -p vcore-server

# Frontend lint, typecheck & production build
cd ui
npm run lint
npx tsc --noEmit
npm run build
cd ..

# UI unit tests (rooms.test.cjs needs a debug server; see docs/COWORK_TOOL_PARITY.md)
node ui/tests/rooms.test.cjs

# Full NSIS per-user installer -> dist\VCORE-Cowork-Desktop-Setup-<version>.exe
powershell -ExecutionPolicy Bypass -File scripts\build-installer.ps1

# Portable package -> dist\VCORE-Cowork-Desktop-Portable-<version>.zip
powershell -ExecutionPolicy Bypass -File scripts\build-portable.ps1

# Full GitHub Release bundle (Installer + Portable + latest.json with SHA-256)
# Add -Publish to create and upload via gh CLI
powershell -ExecutionPolicy Bypass -File scripts\build-release.ps1 -SkipTests
```

`build-installer.ps1` and `build-portable.ps1` support `-SkipUiBuild`, `-SkipTests` (installer only), and `-SkipRustBuild`. Release binaries output to `%LOCALAPPDATA%\vcore-desktop-target\release\vcore-cowork-desktop.exe`; debug server lives at `%LOCALAPPDATA%\vcore-desktop-target\debug\vcore-server.exe`.

### Configuration Environment Variables

| Variable | Purpose |
| --- | --- |
| `VCORE_DATA_DIR` | Data directory (SQLite database, uploads, workspaces). Defaults to the app data folder. |
| `VCORE_PORT` | API port for standalone `vcore-server` (default `8788`). |
| `VCORE_MASTER_KEY` | Master key used to encrypt stored credentials/config (per data directory). |
| `VCORE_TOOLS_DIR` | Override location of the Rust + MinGW toolchain found by `scripts\cargo-env.ps1`. |
| `VCORE_UPDATE_FEED_URL` | Override the auto-updater manifest URL (defaults to public GitHub Releases `latest.json`). |

</details>

---

## Documentation

- [AGENTS.md](AGENTS.md) - engineering guardrails, architecture conventions, modal/theming rules, room/panel specs, and live-verification recipe.
- [docs/AGENT_HARNESS.md](docs/AGENT_HARNESS.md) - native agent runs, CLI execution modes, ACP session pooling, worktree subagents, verification, and LSP setup.
- [docs/DATABASE_STUDIO.md](docs/DATABASE_STUDIO.md) - SQL IDE, 6 database transports, ER diagrams, backup/restore, BI dashboards, and 20 `sql_*` tools.
- [docs/WORKING-AREAS.md](docs/WORKING-AREAS.md) - working-area scene engine, custom sprite sheets, AI floor design, and multi-floor buildings.
- [docs/TEAM-REMOTE.md](docs/TEAM-REMOTE.md) - LAN Host/Join team channels, access rights, remote workspaces (SSH & Windows agent), and notifications.
- [docs/COWORK_TOOL_PARITY.md](docs/COWORK_TOOL_PARITY.md) - feature-by-feature parity notes against the Cowork web app.
- [docs/DESKTOP_PERFORMANCE.md](docs/DESKTOP_PERFORMANCE.md) - desktop memory benchmark and reproduction guide.

---

## Acknowledgments

VCORE Cowork Desktop is an independent Rust + Tauri implementation. Its behavior was developed alongside several open-source projects, and we thank their authors:

- **[OpenCode](https://github.com/anomalyco/opencode)** - agent-loop concepts used as behavioral references (provider-native retries and backoff, context compaction, tool-output pruning, subagent depth handling, and overflow recovery).
- **[OpenChamber](https://github.com/btriapitsyn/openchamber)** - reference for the desktop tool catalog and background-process behavior.
- **[AionUI](https://github.com/iOfficeAI/AionUi)** - referenced for team-tool behavior.
- **[OpenSky](https://github.com/RebornQ/opensky)** - reference implementation studied for the Windows Pilot companion (desktop control, local commands, consent, and capture).
- **[models.dev](https://models.dev)** - the bundled `crates/vcore-core/catalog/provider-models.json` is a trimmed snapshot of the models.dev catalog (MIT), with per-provider logo files credited in place.

Bundled and on-demand third-party components with their own licenses - including **OpenCode CLI** (MIT, staged at build time), **ONLYOFFICE Document Server / `onlyoffice-x2t-wasm`** (GNU AGPLv3, downloaded on demand when enabling the Office editor), **OfficeCLI** (Apache-2.0, optional CLI), the Taste Skill 2.6 and web-quality-skills packs, OFL fonts, EmulatorJS/libretro cores (MIT/GPL-family), and the audio-capturer DLL in the remote-workspace builder - are inventoried in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Routine npm/Cargo dependencies are listed there by family; run `cargo about` or your lockfile audit for the full per-package inventory.

## Contributing & Security

- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md). Read [AGENTS.md](AGENTS.md) first, keep all UI and docs copy in English, use themed controls, pass `python scripts/check-encoding.py`, and keep commits focused.
- **Security:** See [SECURITY.md](SECURITY.md). Never commit `.env*`, SQLite databases, uploaded files, tokens, or machine-specific paths.

## License

[MIT](LICENSE) &copy; 2026 VCORE. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party component notices.
