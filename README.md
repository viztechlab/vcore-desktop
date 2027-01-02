<p align="center">
  <img src="ui/public/assets/brand/icon-192.png" alt="VCORE Cowork Desktop" width="84" />
</p>

<h1 align="center">VCORE Cowork Desktop</h1>

<p align="center">
  <strong>Your team. Your agents.</strong><br />
  A local-first workspace where people and AI agents chat, write code, and ship together.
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
  <a href="#1-team-channels">Team Channels</a> &middot;
  <a href="#2-agent-harness">Agent Harness</a> &middot;
  <a href="#3-media-proxy">Media Proxy</a> &middot;
  <a href="#4-automations">Automations</a> &middot;
  <a href="#5-vcore-pilot">Pilot</a> &middot;
  <a href="#6-database-studio">Database Studio</a> &middot;
  <a href="#7-remote-mcp">Remote MCP</a> &middot;
  <a href="#8-working-area">Working Area</a> &middot;
  <a href="#9-cinema">Cinema</a> &middot;
  <a href="#10-gaming-room">Gaming Room</a> &middot;
  <a href="#under-the-hood">Under the Hood</a> &middot;
  <a href="#download-auto-updates">Download</a>
</p>

<p align="center">
  <img src="docs/images/hero-banner.webp" alt="VCORE Cowork Desktop - General room with the team and AI assistants at their desks; Coder is Working on a delegated Checkout.tsx fix while its thread shows the delegation exchange" width="100%" />
</p>

<p align="center">
  <a href="https://viztechlab.net/"><strong>viztechlab.net</strong></a> - watch the 91-second guided showreel and explore every chapter below in the live product tour.
</p>

---

## Why VCORE instead of another harness?

Most AI harnesses give you one thing well and a pile of glue code for everything else. VCORE is built as one local-first system: a native Rust server and SQLite storage **on your machine**, a single workspace for people, assistants, code, data, and automation - and no cloud account in the middle.

| | Typical AI harness / chat zoo | VCORE Cowork Desktop |
| --- | --- | --- |
| **Where work runs** | Cloud tabs, hosted sessions, or a terminal you babysit | Native Rust + Tauri 2 app on Windows - local-first, SQLite on disk, your files never leave unless you choose a cloud model |
| **Models & CLIs** | One vendor at a time; copy-paste between Claude, Codex, Gemini, Copilot and API chats | 10+ built-in CLI agents (Antigravity, Claude Code, Codex, Copilot, OpenCode ACP, Cursor, Kiro, Qwen, Cline) **plus** direct APIs (OpenAI, Anthropic, Google, Ollama, any OpenAI-compatible endpoint, Orchestrator) in one picker, warm ACP session pooling, and `Native` / `VCORE MCP` / `Hybrid` execution modes |
| **Media input** | Text-only model? You lose the screenshot, PDF, audio and video | **6-route media proxy**: keep your favorite text model and fan PDF, vision, audio, video input, video gen, and image gen out to specialist models in parallel, then merge everything back into one thread |
| **Web AI subscriptions** | Claude/ChatGPT/Gemini web quotas sit idle, sealed away from your codebase | **Remote MCP Connector** exposes your local workspace tools + upstream MCPs over HTTPS with OAuth 2.1, desktop approvals, and one-click revocation - web clients edit your real files with your permission |
| **Review loop** | Logs shuttled between chat tabs and terminals | Isolated **Git worktrees per subagent**, one combined diff in **Preview Merge**, apply reviewed changes in place, verification loops and LSP diagnostics before merge |
| **Team work** | Solo chats; sharing means screenshots and paste | **LAN Host/Join team channels** with crowned Leader agent, per-member permissions, live screen share, voice, shared music, Kanban delegation - plus phone/browser pairing |
| **Data work** | Separate SQL client, manual schema spelunking, export gymnastics | Full **Database Studio** IDE (6 engine families, ER diagrams, schema diff, BI charts, Backup & Restore, streaming exports) with 20 scoped `sql_*` AI tools that only exist inside it |
| **Sharing resources** | Share API keys by hand (and regret it) | **Zero-leak sharing**: share backends, groups, assistants, skills, MCP servers, workflows, and artifacts to everyone or named teammates - recipients use them without ever seeing your keys |

### By the numbers

| | |
| --- | --- |
| **100%** | Local-first Rust server & local SQLite storage on your machine |
| **24+** | Built-in specialist assistants for code, office, and UI |
| **8+** | Model providers & per-media proxy routes in one workspace |
| **0** | Cloud lock-in - bring local Ollama models or your own keys |

---

## Feature Showcase

The sections below mirror the interactive tour at [viztechlab.net](https://viztechlab.net). The animated GIFs were recorded from the live product tour on that site; the hero image is a still from the same tour.

### 1. Team Channels

<p align="center">
  <img src="docs/images/collaboration.gif" alt="VCORE team channel with teammates and AI assistants, live screen share, and Kanban delegation" width="100%" />
</p>

Bring people and agents into the same conversation. Create a team channel with teammates and AI assistants, inspect a live shared screen, send a screenshot to VCORE AI, and track delegated tasks on the Kanban board.

- **One channel for humans + assistants:** crowned **Leader** agent coordinates the roster; mention an assistant with `@` and it replies in turn using the sending computer's model and credentials.
- **Live screen share & screenshots-to-AI:** spot the bug together on screen, then send the screenshot straight to the leader agent for analysis.
- **Delegation board:** fan work out to subagents and watch tasks return - the channel, the code, and the review stay in one place.
- **Granular member permissions:** Viewer, Editor, or Editor + full host terminal - granted per member, revocable when the work is done.
- **Shared everything, safely:** unlimited staged attachments, conflict-aware live file editing, LAN voice + screen share, and a synchronized music queue.

---

### 2. Agent Harness

<p align="center">
  <img src="docs/images/agent-harness.gif" alt="VCORE agent harness - isolated Git worktrees reviewed as one combined diff in Preview Merge" width="100%" />
</p>

Two checkouts. One review. Give each coding agent a Git worktree, inspect the combined patch, then decide what to apply. Compare models in Benchmark Lab before the next run.

- **Native Rust agent loop** with streaming diffs, thinking blocks, checkpoints/undo, thread forks, context compaction, and replayable recorded steps.
- **10+ built-in CLI agents + direct APIs:** Antigravity CLI, Claude Code, OpenAI Codex CLI, GitHub Copilot CLI, OpenCode ACP, Cursor CLI, Kiro CLI, Qwen Code CLI, and Cline CLI, plus OpenAI, Anthropic, Google, Ollama, OpenAI-compatible, and Orchestrator backends.
- **3 execution modes (`Native` / `VCORE MCP` / `Hybrid`):** let a CLI use its own tools, lock it to VCORE's workspace & permission bridge, or combine both. On remote workspaces, non-Antigravity CLIs run locally via `vcore_remote` with **zero remote CLI installation**.
- **Warm ACP session pool & watermark resume:** consecutive turns resume upstream sessions (`--conversation`, `--resume`, `codex exec resume`) and reuse pooled ACP processes (10-minute idle reaper, mid-thread `session/set_model`) so prompt caches stay hot instead of replaying from turn 1.
- **Git worktree isolation for writable subagents:** spawn detached checkouts, preview the unified diff in **Preview Merge** (digest-verified), and apply clean patches without touching your main working tree prematurely.
- **Verification before merge:** automatic foreground test loops (`npm test`, `cargo test`), built-in **JS/TS** and external **Rust / Python / Go / C++** LSP diagnostics on edits, edit-then-verify retries, model cost tracking per run, and a **Model Benchmark Lab** to race 2-4 models side-by-side.

---

### 3. Media Proxy

<p align="center">
  <img src="docs/images/media-proxy-demo.gif" alt="VCORE parallel media routing - DeepSeek fans PDF, video, vision, audio, and image tasks out to specialist models and merges the results back" width="100%" />
</p>

<p align="center">
  <sub>Recorded from the live tour at <a href="https://viztechlab.net/#proxy-lab">viztechlab.net</a> - six specialist routes fan out in parallel and merge back into the main model.</sub>
</p>

Choose a model for each job. DeepSeek fans out PDF, video, vision, audio, and image tasks to specialists in parallel, or choose a route below. Stay on your favorite text model while specialists handle media:

- **PDF proxy** (Claude): headings, verbatim body text, Markdown tables, and figure descriptions for models without native PDF input.
- **Vision proxy** (GPT): structured visual descriptions or developer-ready UI/design specs - component hierarchy, layout, exact HEX colors, typography, spacing, and verbatim text - so any text-only coding LLM can rebuild mockups accurately.
- **Audio proxy** (Muse): `[MM:SS]` timestamped, speaker-diarized transcriptions plus non-speech audio cues.
- **Video input proxy** (Gemini): chronological `[MM:SS]` scene logs with on-screen actions, verbatim OCR, and spoken dialogue.
- **Video gen** (Veo) and **image gen** (GPT): delegate generation to dedicated backends from any chat model.
- **Process-wide hash caching:** each attachment is analyzed once even across multi-step agent loops - and the Vision Proxy works across **Chat**, **Avatar Studio**, and **VCORE Pilot**.

---

### 4. Automations

<p align="center">
  <img src="docs/images/automations.gif" alt="VCORE Workflow Studio - visual DAG automation with run trace for a daily checkout health check" width="100%" />
</p>

Catch the next regression. Schedule a daily checkout test summary, connect the report to an AI prompt, inspect the run trace, and share the workflow with a teammate.

- **Visual DAG workflows:** triggers, LLM/agent steps, conditional branches, HTTP calls, shell commands, and logic/data nodes on one canvas.
- **Four action types:** `prompt`, `shell`, `workflow`, and sandboxed `node:vm` JS `code` actions.
- **Flexible triggers:** cron schedules, fixed intervals, one-shot timers, and agent lifecycle events (`agent.run.finished`, workflow completion, manual runs, webhook-style events).
- **Run history & traces:** every scheduled execution is inspectable step-by-step, with concurrency control and missed-slot handling in the automation engine.

---

### 5. VCORE Pilot

<p align="center">
  <img src="docs/images/vcore-pilot.gif" alt="VCORE Pilot controlling YouTube in the browser and handing a coding task into VCORE Desktop by voice" width="100%" />
</p>

Across every app. Control YouTube, draft an email to a teammate, and hand off a coding task straight into VCORE Desktop by voice - all from the floating Pilot orb.

- **Screen vision + Windows UI Automation (UIA):** captures windows and combines vision models (including your configured Vision Proxy or a local vision model) with native UIA inspection for accurate targeting.
- **Pixel-diff verification & input guard:** screen state is verified after native mouse/keyboard actions, with a live **Review Overlay** and cost tracker before anything risky lands.
- **Live & continuous voice:** local **Whisper** transcription plus **Kokoro / Edge / local TTS**, sharing unified Voice & Audio settings between Chat and Pilot.
- **Window-aware tasks & workflows:** target a specific window, or save multi-step desktop routines as reusable Pilot workflows.
- **Zero-friction handoff:** finish a Pilot task by handing the coding run straight into a VCORE Cowork thread.

---

### 6. Database Studio

<p align="center">
  <img src="docs/images/database-studio.gif" alt="VCORE Database Studio - SQL query with results turned into a BI chart" width="100%" />
</p>

Follow the money. Ask your data a question, review the SQL, run it on sample orders, and turn the results into a chart.

A full native SQL IDE built into **VCORE AI Studio -> Database**, backed by pooled Rust connections and an AI assistant with **20 dedicated `sql_*` tools** that exist only inside Database Studio and never leak into regular chats:

- **6 engine families:** SQLite (active profile DB, WAL-safe online editable copies, arbitrary `.db` files), PostgreSQL family (PostgreSQL, CockroachDB, Redshift, YugabyteDB, Aurora PostgreSQL, Neon, Supabase), MySQL family (MySQL, MariaDB, TiDB, Aurora MySQL, SingleStore), SQL Server & Azure SQL (Windows or SQL auth), Microsoft Access (`.accdb` / `.mdb`, DSN-less 64-bit ODBC / ACE OLE DB), and generic Windows ODBC.
- **Visual schema & data power tools:** compact virtualized grid (up to 50,000 rows/page + **500,000-row streaming export** to CSV/JSON/JSONL/SQL), interactive **ER diagram** (draggable cards, FK arrows, 1-hop focus, SVG export), structural **schema diff** with reviewable migration SQL, **Table Designer**, **Smart Import Wizard** (CSV/JSON/JSONL/multi-sheet Excel), **BI charts & dashboards**, **Execution Plan view**, **Activity Monitor**, and **Quick Search (`Ctrl+P` / `Ctrl+K`)**.
- **Native Backup & Restore manager:** 3-tab manager (**Backup / Restore / History**) with SQL Server `BACKUP/RESTORE DATABASE`, `pg_dump`/`pg_restore`, `mysqldump`/`mysql` (pure-Rust fallback included), WAL-safe SQLite backups, and atomic Access backups - plus safe pre-restore copies.
- **Enterprise-safe connectivity:** AES-256-GCM encrypted passwords, OpenSSH bastion **SSH tunnels**, `LOCAL / DEV / STAGING / PROD` environment warning accents, bind parameters, manual **`Begin TX / Commit / Rollback`** sessions, and staged inline cell editing with SQL preview.

---

### 7. Remote MCP

<p align="center">
  <img src="docs/images/remote-mcp.gif" alt="Remote MCP Connector - Gemini in the browser reads, edits, and tests files inside local VCORE Desktop over HTTPS MCP" width="100%" />
</p>

Edit locally from Web AI. Ask Gemini in the browser to fix a bug and watch it read files, apply patches, and run tests inside your local VCORE Desktop over HTTPS MCP.

Already paying for **Claude web, ChatGPT, Gemini web, or Grok** and want that quota working on your real local codebase?

- **One HTTPS endpoint (`https://<tunnel>/mcp`):** exposes VCORE's built-in workspace tools (files, search, Git, terminal) **and** all your active upstream MCP servers over standard **MCP Streamable HTTP**.
- **Standards-compliant OAuth 2.1 + bearer auth:** PKCE + Dynamic Client Registration + RFC 9728 / RFC 8414 discovery, a **6-digit VCORE PIN** browser approval flow, plus optional static bearer tokens for scripts and custom clients.
- **Built-in tunnel providers:** rides the same gateway as device pairing - **Cloudflare Quick/Named Tunnel**, **Microsoft Dev Tunnels**, **Tailscale Funnel**, **ngrok**, LAN, or a custom reverse proxy.
- **Desktop approval gates & instant revocation:** scope each session to one project/workspace, enforce your permission policy (`Ask`, `Auto`, `Allow`, `Read-Only`), approve sensitive tool calls live on your PC (`Allow Once` / `Allow Always` / `Deny`), and revoke any connected client in one click.

---

### 8. Working Area

<p align="center">
  <img src="docs/images/working-area.gif" alt="VCORE Working Area - pixel team room with seated AI assistants, live chat bubbles, and the compact ChatStage panel" width="100%" />
</p>

Create your avatar. Step inside. Customize your pixel avatar, enter the Working Area, assign tasks to AI assistants, and chat with teammates on your server.

- **Living pixel rooms:** persistent office rooms where assistants walk to their desks, show paper speech bubbles, and work beside you - with follow camera, a **Seats dock**, per-room shared files, and a synced music player.
- **Same chat, resizable panel:** the room's side panel renders the full compact `ChatStage` (thread picker, files overlay, all tools) - rooms never grow a second, lesser chat UI.
- **Working Area & Multi-Floor Editor:** design layouts in Canvas Studio, paint with custom 32px PNG/WebP sprite sheets, stack **multi-floor buildings** (up to 10 floors / 100 desks), or let **AI Assist** redesign a floor plan from text or image references.
- **Avatar Studio:** human or robot pixel characters with adaptive color palettes, auto shading, a randomizer, and **AI palette generation** (vision reference images supported).

---

### 9. Cinema

<p align="center">
  <img src="docs/images/cinema.gif" alt="VCORE Cinema Hall - tiered velvet-seat watch-party theater with a shared screen" width="100%" />
</p>

Save me a seat. Share your screen, chat from your seat, and watch together in a full tiered theater - dimmed house lights, curtains, synchronized stage screen sharing, live speech bubbles, and click-a-seat direct messaging.

---

### 10. Gaming Room

<p align="center">
  <img src="docs/images/gaming-room.gif" alt="VCORE Gaming Room - multi-console game library and couch multiplayer on the room TV (Midnight Arcade)" width="100%" />
</p>

One more round. Browse the multi-console game library, claim a controller slot, and chat with friends while playing on the TV.

- **37 classic consoles & arcade systems** via the built-in **EmulatorJS / libretro** engine (NES, SNES, N64, PlayStation, Sega Saturn, Sega CD, Mega Drive, Game Boy / GBC / GBA, Nintendo DS, Neo Geo, FBNeo & MAME 2003+, PC Engine, Atari 2600-Jaguar, Amiga, Commodore 64, and more).
- Host ROM library scanning with persistent disk cache, **quick save states**, physical controllers plus an on-screen virtual pad, and couch multiplayer / spectating in the shared room.

---

### Built-in Workspace & Productivity Suite

| Capability | Details |
| --- | --- |
| **Office Suite** | Inline preview and authoring for `.docx`, `.xlsx`, and `.pptx` via on-demand **ONLYOFFICE Document Server (`onlyoffice-x2t-wasm`)** and optional **OfficeCLI** |
| **Built-in Browser & CDP** | Embedded WebView2 browser panel plus headless/CDP browser automation tools and screencast streaming for paired clients |
| **Terminal, Git & Explorer** | Native PTY terminal sessions, interactive Git panel (stage, diff, commit, remotes, worktrees, branch delete), file explorer with live preview, and OCR/media conversion |
| **Multi-Profile Isolation** | Run isolated color-coded profiles (Work, Personal, Testing) simultaneously with separate SQLite databases, settings, and automatic non-colliding ports |
| **Presence & Notifications** | Shared manual presence & status messages (with auto-expiry), desktop notifications, and optional SMTP email alerts |

---

## Under the Hood

<p align="center">
  <img src="docs/images/database-studio.gif" alt="VCORE under the hood - local-first Rust server, SQLite storage, and encrypted credentials" width="100%" />
</p>

| Layer | Technology |
| --- | --- |
| **Desktop Shell** | Tauri 2 (`src-tauri/`), Rust 2021, Windows Job Object lifecycle management |
| **Backend Server** | Rust workspace - Axum 0.7, SQLx (SQLite WAL), Tokio, Socket.IO, `rustls`, OAuth 2.1 / MCP Streamable HTTP |
| **AI & Pilot Runtime** | `vcore-llm`, `vcore-agent` (tool loop, 6-route media proxy, compaction, worktrees), `vcore-tools`, `vcore-mcp` (MCP + ACP), `vcore-pilot` (UIA, pixel-diff, Whisper) |
| **Frontend UI** | React 19, Vite 8, Tailwind CSS 4, CodeMirror 6, TypeScript, EmulatorJS |
| **Local Storage** | SQLite (WAL) with versioned migrations in `crates/vcore-db/migrations/` and AES-256-GCM encrypted secrets |

Seven principles the site calls out, and the app actually ships:

1. **Local first** - your machine, your call. Rust server + local SQLite; choose a local Ollama model or connect a cloud provider, and cloud requests send only the relevant context to that provider.
2. **Team access** - host a workspace and invite teammates; talk in a channel, switch to DMs, join voice/screen share, and manage shared audio together. Grant fine-grained access to assistants, skills, backends, provider groups, MCP servers, artifacts, and workflows.
3. **Pairing** - work on a remote project from your desktop, or pair a phone/browser to follow a thread away from your desk (6-digit pairing code, LAN/tunnel saturated, per-host read/edit/command permissions).
4. **Remote MCP** - connect a compatible MCP client over HTTPS, scope it to a project, review requests on the desktop, revoke when done.
5. **Handoff** - run a coding CLI or the native agent, keep decisions in task notes and project knowledge, replay recorded steps, and hand off summaries; Git changes, terminal output, and browser previews sit alongside the chat.
6. **Budgets** - set a test command to run after edits, review language diagnostics, compare reported usage across runs, and configure step, tool, time, and token limits for native agents.
7. **Triggers** - bridge Telegram, Discord, Slack, or WhatsApp into Cowork threads; schedule prompts, scripts, shell commands, or workflows (or fire them on events) and inspect every run in automation history.

<details>
<summary><strong>Explore Repository Layout</strong></summary>

```text
VCORE-DESKTOP/
  crates/
    vcore-core/       # shared config, model catalog, crypto, types
    vcore-db/         # SQLite pool + migrations + seed
    vcore-llm/        # LLM providers (OpenAI, Anthropic, Google, Ollama, ACP, CLI adapters), media encoding
    vcore-tools/      # built-in tool implementations (fs, shell, git, browser, office, ...)
    vcore-agent/      # agent runner: tool loop, 6-route media proxy, compaction, worktree subagents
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

## Download & Auto-Updates

Prebuilt Windows 10/11 packages are published on **[GitHub Releases](https://github.com/viztechlab/vcore-desktop/releases)**:

| Package | File Pattern | Best For |
| --- | --- | --- |
| **Installer (NSIS)** | `VCORE-Cowork-Desktop-Setup-<version>.exe` | Per-user install to `%LOCALAPPDATA%\Programs\VCORE Cowork Desktop` (no admin / UAC required), Start Menu & Desktop shortcuts; data stored in `%LOCALAPPDATA%\VCORE\CoworkDesktop` |
| **Portable (ZIP)** | `VCORE-Cowork-Desktop-Portable-<version>.zip` | Extract anywhere and run `vcore-cowork-desktop.exe`; ships `portable.flag` so all DBs, profiles, logs, and WebView2 cache stay in `<exe folder>\data` on separate ports (`8798/8799/8800`), running side-by-side with an installed copy |

The app automatically checks GitHub Releases for updates matching your install mode (`Installer` or `Portable`), verifies **SHA-256 checksums** before applying, and updates in place without touching your data. You can also check manually via **VC menu -> Check for Updates** or **Settings -> Storage & Updates**.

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

- [viztechlab.net](https://viztechlab.net) - the live product tour: 91-second showreel, guided chapters, room explorer, and downloads.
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
