# VCORE Cowork Desktop — Architecture & Implementation Plan

> **Goal:** Build **VCORE Cowork Desktop** in `C:\Projects\VCORE DESKTOP` as a standalone, high-performance, zero-setup, auto-updatable **Rust + Tauri v2** desktop agent harness with **100% feature parity** with VCORE's AI Cowork (excluding ERP-specific modules), supporting **LOCAL**, **HOST** (multi-user over LAN / hostname / public IP / domain), and **JOIN** modes, a reworked desktop harness UI, a **native internal desktop browser**, and full preservation of the **Desktop Agent & Linux SSH Agent browser** pipeline.

---

## 1. Tech Stack & Architectural Foundation

| Layer | VCORE (Current) | VCORE Cowork Desktop (Target) | Why |
| :--- | :--- | :--- | :--- |
| **Desktop Shell** | Web browser + ERP Chrome | **Tauri v2** (Rust + OS WebView2 / WKWebView / WebKitGTK) | Lean installer (~35–50 MB vs ~325 MB Electron), low idle RAM, native multi-window, tray, OS notifications, **child WebView browser**, and built-in signed auto-updater. |
| **Core Backend** | NestJS (Node.js) + Socket.IO | **Rust** (`tokio` + `axum` + `socketioxide` + `tokio-tungstenite`) embedded in the desktop binary | Single binary runs both UI host and multi-user server; minimal RAM, native async I/O, zero Node runtime prerequisite for core app. `socketioxide` is wire-compatible with `socket.io-client`. |
| **Database** | SQL Server + Prisma | **Embedded SQLite (WAL mode)** via `sqlx` *(+ optional Postgres feature flag)* | Zero-setup install-and-run; 100% of Cowork's 44 tables + 6 core tables port cleanly (zero stored procs/views/triggers in VCORE). |
| **UI Frontend** | Next.js 16 (SSR + ERP shell) | **Vite + React 19 + TypeScript + Tailwind CSS v4** SPA | Reuses battle-tested Cowork editors (CodeMirror 6, `@pierre/diffs`, `xterm.js`, ONLYOFFICE WASM, Panel Rail, Markdown/Mermaid, Scene Studio, EmulatorJS) while replacing Next.js & ERP shell with a true desktop harness. |
| **Local Workspace Engine** | Server-jailed Node FS / no local PTY | **Native Rust Engine**: `portable-pty`, `ignore`/`grep` (in-process Ripgrep), `notify` FS watcher, `git` CLI | Instant search, real native PTY terminals on local workspaces, OS file-watcher live updates. |
| **Media & SFU (Voice/Screens/Browser RTC)** | Node `mediasoup` + `ffmpeg` | **Rust `mediasoup` crate** (official C++ worker wrapper) + managed `ffmpeg` | Exact same WebRTC SFU protocol (`mediasoup-client` on frontend stays 100% compatible). |
| **Internal Browser (NEW)** | Server-side Playwright JPEG/RTC only | **Native Embedded Child WebView** (Tauri v2 multi-webview) + optional CDP bridge | 60/120fps native browsing, real clipboard/audio/DRM, zero streaming CPU/bandwidth overhead on local PC. |
| **Agent / Linux Browser (PRESERVED)** | Playwright/Patchright on EXE/SSH → WS/RTC | **Preserved 100%**: Rust raw WS `FramePacer` proxy + `mediasoup` WebRTC relay + wire-compatible Desktop/Linux agent protocol | Existing `vcore-workspace` & Linux SSH agents (and headless/stealth Chromium) continue working seamlessly. |

---

## 2. Operating Modes: `LOCAL`, `HOST`, and `JOIN`

The single Rust binary operates in three cleanly separated modes (switchable from the welcome screen, titlebar Mode Pill, or Settings):

1. **`LOCAL` Mode (Default on First Launch — Zero Setup)**
   - Embedded Rust server binds strictly to `127.0.0.1:<port>` with a per-launch random bearer token passed via Tauri IPC.
   - Auto-provisions a single local admin profile (`is_admin = true`) — **zero login wall**, install and immediately use.
   - Full Coding Profile on local workspaces (native `portable-pty` terminal, `run_command`, `process_*`, `run_task`, `git`, `lsp`, native internal browser).
   - Can still connect to remote Linux SSH servers or other Desktop Agents.

2. **`HOST` Mode (Multi-User Server + Full Desktop Client)**
   - Starts the embedded Rust server on `0.0.0.0:<port>` (default `8788`, configurable) alongside the host user's own desktop UI.
   - **Connectivity:**
     - **LAN / Hostname:** Advertises LAN IPs, machine hostname, and optional mDNS (`_vcore-cowork._tcp.local`).
     - **Public IP / Domain:** Auto-generated self-signed TLS cert (SAN = localhost + hostname + LAN IPs), custom PEM cert/key, or reverse-proxy mode (`X-Forwarded-For` / `X-Forwarded-Proto`).
     - **WebRTC / Voice / Screen Share:** Configurable `announced_ip` + UDP port range (`41000–41200`) with built-in Firewall/Network Check diagnostics.
   - **Multi-User Auth & Accounts:** Host admin can create accounts, toggle open/invite-only registration, manage lightweight `groups`, issue copyable 7-day `one_time_tokens` invite links, and revoke sessions (`auth_invalidated_at`). JWT access tokens + rotating refresh tokens with family replay detection.
   - **Host Security Invariants (from `docs/contributing/local-workspace-isolation.md`):** Non-admin guests on HOST-owned local workspaces get `LOCAL_DROP_TOOLS`, dual containment (lexical + `canonicalize`/`realpath`), path scrubbing, and `summary`-level tool projection over separate Socket rooms (`thread:{id}` vs `thread:{id}:detail`).

3. **`JOIN` Mode (Client Connecting to a Remote HOST)**
   - Connects to any `HOST` URL (`https://192.168.1.50:8788`, `https://workstation.local:8788`, `https://cowork.domain.com`), saving multiple host profiles with credentials in OS Keyring (`keyring` crate) and TOFU cert fingerprint pinning for self-signed LAN certs.
   - **1-Click Local Agent Registration:** While in `JOIN` mode, a guest can toggle *"Expose Local Folder to this Host"*, spinning up the built-in Rust workspace agent on their PC and pairing automatically with the remote HOST.

---

## 3. Dual Browser Architecture (Internal Desktop Browser + Agent/Linux Browser)

- **Lane A — Internal Desktop Browser (NEW):** Tauri v2 `Window::add_child` (`WebviewBuilder`) matched to the Browser panel's bounding rect (or popped out into its own `WebviewWindow`). Multi-tab native WebView2/WKWebView, address bar, back/forward/reload, DevTools, persistent cookies, real OS clipboard/audio/DRM, plus optional WebView2 `--remote-debugging-port` CDP collaboration with the local AI `browser` tool.
- **Lane B — Desktop Agent & Linux Agent Browser (PRESERVED 100%):** Wire-compatible `/ai-cowork/threads/:id/browser/*` REST routes and `/ai-cowork/browser/ws` raw WebSocket proxy with Rust `FramePacer` (`MAX_BUFFERED_BYTES = 256 KB`, latest-wins drop, NTP clock-skew compensation), tapping JPEG (`0xFF 0xD8`) + PCM (`0x56`) frames into Rust `mediasoup` WebRTC VP8/Opus `PlainTransport`, encrypted per-thread `storageState`, `workspace://` virtual origin, and stealth Patchright + Xvfb support.

---

## 4. Feature Parity Matrix (100% Cowork, Minus ERP)

### Preserved 100%
- **Chat, Threads & Collaboration:** `ai`, `team`, `direct`, `room`, external channels; Reply, Forward (up to 50), 15-min Edit, soft Delete, DM archive & `/clear`, Fork, Projects, Pins, Archives, Minimap Anchor Rail & search.
- **Agent Loop & LLMs:** OpenAI Chat Completions, OpenAI Responses & `openai_codex`, Anthropic Messages (interleaved thinking + prompt caching), Gemini, OpenRouter, Azure OpenAI, Ollama/custom, Orchestrator multi-model subagents; 35+ `ai_thinking_profiles`, fallback chains, modality proxies, retry backoff, steering, per-tool-call stop, auto & manual `/compact`, strict `stable system` vs `volatile` prompt cache split, `usage_json` & Context Panel.
- **Server ACP Agents:** `ServerAcp` (JSON-RPC 2.0 over stdio + loopback Streamable HTTP MCP bridge + stdio shim) for `agy` and extensible ACP v1 CLIs.
- **~136 Non-ERP Tools:** 3-tier catalog (`core`/`situated`/`rare`) + `tool_search`, per-assistant Local/Remote `tool_policy_json`, `repairToolInput`, Permission Gate (`allow`/`ask`/`deny` + `permissionAlways` + doom-loop), Agent/Ask/Plan modes (user-only Approve bar), `question` wizard, `todowrite` (+ resurrection guard), `task` subagents, `swarm`, `thread_*`, `team_*`, `vcore_skill_*`/`vcore_mcp_*`/`vcore_assistant_*`.
- **Workspace, Coding & Preview:** Explorer (`notify`), in-process Ripgrep `glob`/`grep`, async ZIP downloads, File-Change summary + Git Checkpoints undo/revert, Preview Column (CodeMirror 6, `@pierre/diffs`, Markdown, Mermaid, PDF/Media, ONLYOFFICE WASM editor, native multi-window Pop-out), Source Control (Git + SVG commit graph + GitHub OAuth/PAT), LSP, Multi-tab `xterm.js` PTY Terminal + `.vscode/tasks.json` / `.vcore/tasks.json` runner.
- **Knowledge, Memory & Render:** DB-backed Notes, Todos (`@dnd-kit`), Multi-Plan markdown editor, Memory/Instructions, `vcore_render` sandboxed inline HTML cards.
- **Assistants, Skills, MCP & Credentials:** 24 built-in Assistants, 39 built-in Skills (minus `vrpt-report`) + `/skill <cmd>` + `.skills/<name>/`, MCP (`http`/`sse`/`stdio` admin-only + fallback chains + OAuth2/PKCE + 150+ official templates + OpenAPI REST-bridge), per-user encrypted Credentials Vault (`{cred.<code>.<field>}` + host pinning + redaction).
- **Workflows, Artifacts, Channels & Scheduled:** Visual DAG Workflows (versions/rollback, dry-run, live trace, KV state, `call_workflow`), Artifacts (`html`/`node` dev/live slots, SQLite `data_entry`, release/rollback, `/a/<alias>`), Cron Scheduled Tasks, External Channels (Telegram, Slack, WhatsApp, Discord + pairing).
- **Virtual Office, Voice, Audio, Cinema & Gaming:** Pixel-art Virtual Office (`cowork_rooms`, `agent_working_areas`, `agent_avatars`, NORMAL & TEAM rooms, co-hosts, private `@assistant` echoes, Team Work meeting table), Rust `mediasoup` SFU Voice Chat & Shared Screens (simulcast + PiP), Room Audio DJ + PC-sound broadcast, 24-seat Cinema, Retro Gaming (EmulatorJS WASM + WebRTC stream + 8-port controller relay + saves).
- **Office, Motion, Media & Remote Agents:** `officecli` + JS fallback, 22-engine `file_conversion`, deck pipelines (`codex-ppt`, `image-to-editable-ppt`, `ppt-html`), `motion_render` / `motion_media` / HyperFrames Studio, `generate_image`/`generate_video`, Python AppContainer sandbox, Desktop Agent & Linux SSH Agent (`russh`/SFTP/tunnel + remote audit logs), Maintenance, Sharing (`everyone`/`user`/`group`), Presence & OS Notifications.

### Excluded (ERP-Only)
- Report Designer (`report_*` 16 tools, `reporting-assistant`, `vrpt-report` skill, `reports` table)
- Floating ERP Page Assistant (`page_*` 17 tools, `vcore_doc_*`, `vcore_action`, `page-assistant/*`)
- ERP AI Agent Pipeline Designer (`pipeline_*` 17 tools, `agent-assistant`, `agent_configs`, `ai_datasources`)
- ERP LMS Course Assistant (`lms_*` 15 tools, `lms-course-assistant/*`)
- ERP Database Studio (`sql_*` 28 tools, `db_schema`/`db_sample`, `database-studio/chats`)
- ERP RBAC & Chrome (`menus`, `roles`, `role_menus`, `special_permissions`, LDAP, `layout-shell.tsx`)

---

## 5. Cargo Workspace & Crate Layout

```text
C:\Projects\VCORE DESKTOP\
├── Cargo.toml                  # Workspace root
├── crates/
│   ├── vcore-core/             # Shared types, DTOs, UUIDv7, AES-256-GCM crypto, path containment
│   ├── vcore-db/               # SQLite (sqlx WAL) schema (53 tables) + embedded JSON seeds
│   ├── vcore-llm/              # Multi-provider SSE (OpenAI Chat/Responses/Codex, Anthropic, Gemini, Orchestrator, Thinking Profiles)
│   ├── vcore-agent/            # Agent loop, 3-tier tool catalog, tool_search, repair, permissions, plan/ask/agent, compaction, subagents, swarm
│   ├── vcore-tools/            # Native Rust tools (FS, Ripgrep, Git, portable-pty, HTTP, Knowledge, Memory, OfficeCLI, Python sandbox, Motion, Conversion)
│   ├── vcore-mcp/              # MCP client (stdio/SSE/Streamable HTTP), OAuth2/PKCE, REST-bridge, Server ACP (agy + ACP v1)
│   ├── vcore-remote/           # Desktop/Linux SSH agent manager (russh/SFTP/tunnel, exeFetch, FramePacer WS proxies, embedded client agent)
│   ├── vcore-media/            # Rust `mediasoup` SFU (Voice, Shared Screens, Browser RTC), Room Audio, Cinema & Gaming state
│   ├── vcore-workflow/         # Visual DAG engine, versioning, KV state, Cron scheduler, Artifacts dev/live supervisor, Channels (TG/Slack/WA/Discord)
│   └── vcore-server/           # Axum REST API (7 controllers), `socketioxide` `/cowork` gateway, Auth/JWT/Invites, TLS & mDNS HOST listener
├── src-tauri/                  # Tauri v2 desktop app (embeds vcore-server, LOCAL/HOST/JOIN controller, Child WebView browser, Tray, OS Keyring, Auto-Updater)
└── ui/                         # Vite + React 19 + TypeScript + Tailwind v4 frontend
```

### Key DB Porting Rules (MSSQL → SQLite WAL)
- **NULL Uniqueness Trap:** Port all filtered unique indexes as SQLite partial unique indexes (`CREATE UNIQUE INDEX ... WHERE ...`), AND add partial unique indexes for `NULL` built-in/global rows on `agent_avatars(name) WHERE owner_id IS NULL`, `agent_working_areas(code) WHERE owner_id IS NULL`, and `cowork_share_grants(resource_type, resource_id, subject_type) WHERE subject_id IS NULL`.
- **Concurrency & Types:** Enable `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`, replace `sp_getapplock` with in-process per-key `tokio::sync::Mutex`, `UNIQUEIDENTIFIER` → `TEXT` (UUIDv7), `NVARCHAR(Max)` → `TEXT`, `BIT` → `INTEGER`, `DATALENGTH()/2` → `COALESCE(LENGTH(content), 0)`.

---

## 6. Packaging, Installer, Auto-Updater & Roadmap

- **Installers:** Tauri NSIS `.exe` (per-user, zero setup, immediate launch) + `.msi` (Windows), `.dmg` (macOS), `.AppImage`/`.deb` (Linux).
- **Auto-Updater (`tauri-plugin-updater`):** Signed Ed25519 + `latest.json` feed, plus optional LAN host mirror in `HOST` mode so `JOIN` clients stay synced.
- **Managed External Tools:** Keep base installer lean (~35–50 MB) while auto-detecting or 1-click downloading optional heavy runtimes (`ffmpeg`, `officecli`, `chromium`, Python sandbox) into `%LOCALAPPDATA%\vcore-desktop\bin\`.
- **Phases:**
  - **Phase 0:** Toolchain, Cargo/Tauri/Vite skeleton, SQLite DB + embedded seeds, `vcore-server`, `LOCAL`/`HOST`/`JOIN` switcher, Desktop Harness shell.
  - **Phase 1:** Core Chat, Multi-provider `vcore-llm`, `vcore-agent`, core `vcore-tools`, decomposed Chat UI + OpenChamber Right Rail.
  - **Phase 2:** Local coding suite (`portable-pty`, Explorer, Git + checkpoints, CodeMirror/Diffs/ONLYOFFICE WASM, LSP), **Internal Desktop Browser (Child WebView + CDP)**, and **Desktop/Linux SSH Agent (`vcore-remote` + `FramePacer` + 1-Click Local Agent in JOIN)**.
  - **Phase 3:** Assistants, Skills, MCP (OAuth2/PKCE + 150+ templates), Server ACP, Visual Workflows, Artifacts, Cron Scheduler, External Channels.
  - **Phase 4:** Virtual Office Rooms, Rust `mediasoup` SFU (Voice/Screens/Browser RTC), Room Audio, Cinema, Retro Gaming, OfficeCLI + 22-engine conversion + Motion/Studio + Python sandbox, Maintenance & Sharing.
  - **Phase 5:** Installer signing, `tauri-plugin-updater`, Managed Tool Downloader, cold-start (<1s) & RAM (<120 MB) tuning.
