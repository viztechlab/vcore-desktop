# VCORE Cowork Desktop — Phased Implementation Roadmap

> **Objective:** Deliver a standalone, zero-setup, high-performance **Rust + Tauri v2** desktop agent harness with an **Antigravity Monochrome + OpenChamber** UI/UX and **100% VCORE Cowork parity** (excluding ERP-only modules), plus a **Native Internal Desktop Browser** and preserved **Desktop / Linux SSH Agent Browsers**.

---

## Phase 0 — Foundation, Embedded DB, Server Core & Desktop UI Shell (Active)
- **Rust Workspace (`Cargo.toml`, `.cargo/config.toml`):** GNU/MinGW-w64 toolchain (`rustc 1.99.1`, `gcc 16.2.0`), `scripts/cargo-env.ps1`.
- **`crates/vcore-core`:** Config & mode model (`LOCAL`, `HOST`, `JOIN`), AES-256-GCM crypto, dual lexical+canonicalize path containment + `scrub_fs_paths`, UUIDv7, shared DTOs.
- **`crates/vcore-db`:** Embedded SQLite (`sqlx`, WAL mode, `foreign_keys = ON`) migrating all **53 tables** (44 Cowork + 3 visual + 6 core identity/AI tables) with SQLite partial unique indexes preserving MSSQL NULL uniqueness semantics, plus idempotent zero-setup seeding (default local admin + all **24 built-in assistants**).
- **`crates/vcore-server`:** Axum REST + `socketioxide` `/cowork` gateway + Tower CORS/Tracing, mode switching (`LOCAL` `127.0.0.1` vs `HOST` `0.0.0.0`), initial Host Admin setup, auth login, assistants/threads/providers/users endpoints.
- **`ui/` (Vite + React 19 + TypeScript + Tailwind v4):** Antigravity Monochrome Dark/Light shell, VCORE Cowork sidebar icon toolbar, 3 interactive drag splitters, 24-assistant New Session Hero Launcher wired live to `vcore-server`, Centered Chat + Left Minimap/Search rail, 10-surface Right Rail, Settings/Mode switcher.
- **Verification Gate:** `cargo test --workspace` green + `ui` production `vite build` green.

## Phase 1 — Tauri v2 Shell, Multi-Provider LLM Engine & Core Agent Loop
- **`src-tauri/`:** Native Tauri v2 desktop wrapper auto-starting embedded `vcore-server`, system tray, single-instance lock, OS Keyring credential storage, native OS notifications, custom window controls.
- **`crates/vcore-llm`:** Unified SSE streaming & wire protocol adapters:
  - OpenAI Chat Completions, OpenAI Responses & `openai_codex` (OAuth + quota), Anthropic Messages (interleaved thinking + `cache_control` prefix breakpoints), Google Gemini, Azure OpenAI, OpenRouter, Ollama/custom, and Multi-Model **Orchestrator** (`coordinator`/`research`/`coder`/`browser`/`verifier`).
  - Seeded **35+ `ai_thinking_profiles`**, fallback chains, modality proxies, exponential backoff retries.
- **`crates/vcore-agent`:** Streaming tool-calling loop (up to 200 iterations / unlimited for admin), 3-tier tool catalog (`core`/`situated`/`rare`) + `tool_search`, `repairToolInput`, OpenCode-style permission gate + `permissionAlways` + doom-loop detection, Agent/Ask/Plan modes (user-only Approve bar), interactive `question` wizard, `todowrite` (+ resurrection guard), `task` subagents, `swarm`, `thread_*` dispatch, auto/manual `/compact`, strict `stable system` vs `volatile` cache split, `usage_json`.
- **Core `crates/vcore-tools`:** Native FS CRUD, in-process Ripgrep (`ignore`+`grep`), `edit`/`apply_patch`, `webfetch`/`websearch`/`http_request`, Knowledge (`note_*`/`todo_*`/`plan_*`), `memory_*`, `vcore_render`, `preview_open`.
- **UI:** Decomposed virtualized Chat Canvas (`@tanstack/react-virtual`), Markdown + Mermaid + `RenderPageCard` sandboxed iframe, Context & Knowledge panels.
- **Verification Gate:** End-to-end streaming chat with tool execution, Plan mode approval, and multi-user HOST↔JOIN chat over LAN.

## Phase 2 — Local Coding Suite, Dual Browser & Desktop/Linux Remote Agents
- **Native Coding Suite:**
  - `portable-pty` multi-tab `xterm.js` Terminal with OSC 133/7 hooks + `.vscode/tasks.json` / `.vcore/tasks.json` Run Task runner (`${input:...}` prompts, elapsed timers, process-tree `Stop`).
  - `notify` FS watcher Explorer, Ripgrep Search panel, Git Source Control (`git` CLI + checkpoints in `.git-store` + SVG commit lane graph + GitHub OAuth/PAT), Preview Column (CodeMirror 6, `@pierre/diffs`, ONLYOFFICE 9.4 WASM editor, native Tauri multi-window Pop-out), TS/JS LSP.
- **Lane A — Internal Desktop Browser (NEW):** Tauri v2 child `WebviewBuilder` matched to panel bounds + multi-tab strip + DevTools + optional WebView2 `--remote-debugging-port` CDP bridge for the AI `browser` tool.
- **Lane B — Desktop & Linux SSH Agents (`crates/vcore-remote`, PRESERVED 100%):**
  - Pure Rust `russh` + `russh-sftp` port-forwarding tunnels, Linux agent deploy/update, Desktop EXE LAN HTTPS (`self-signed` TOFU), `FramePacer` 256 KB raw WS proxies (`/ai-cowork/browser/ws`, `/ai-cowork/terminal/ws`), encrypted `browser-state`, and **1-Click Local Agent** mode for `JOIN` clients.
- **Verification Gate:** Local PTY + Run Task works offline; Native WebView2 browser + remote Linux SSH Playwright browser both stream and accept AI/user control.

## Phase 3 — Extensibility: Assistants, Skills, MCP, ACP, Workflows, Artifacts & Channels
- **Assistants & Skills:** Full editors, `.skills/<name>/` asset materializer, 39 built-in skills (minus ERP `vrpt-report`), `/skill <cmd>` triggers.
- **`crates/vcore-mcp`:** `stdio`/`SSE`/`Streamable HTTP` MCP client, RFC 9728/8414/7591 OAuth2/PKCE discovery, 150+ official templates, OpenAPI REST-bridge, fallback rules, per-user Credentials Vault (`{cred.<code>.<field>}` w/ host-pinning & output redaction).
- **Server ACP:** `ServerAcp` (JSON-RPC 2.0 over stdio + loopback Streamable HTTP MCP bridge + stdio shim) for `agy` and extensible ACP v1 CLIs.
- **`crates/vcore-workflow`:** Visual DAG designer + Rust topological runner + versioning + KV state + Cron Scheduler (`cowork_scheduled_tasks`), Artifacts (`html`/`node` dev/live slots, SQLite `data_entry`, `/a/<alias>`), External Channels (Telegram, Slack, WhatsApp, Discord + pairing).
- **Verification Gate:** MCP OAuth flow, workflow DAG dry-run & live run, and artifact dev/live release cycle verified.

## Phase 4 — Virtual Office, Voice/Screen SFU, Media, OfficeCLI & Gaming
- **`crates/vcore-media`:** Official Rust `mediasoup` SFU for 25-peer Voice Chat, Shared Screens (up to 8 VP8 simulcast + PiP), and Browser WebRTC VP8+Opus relay.
- **Virtual Office Rooms:** Scene Studio, `NORMAL` & `TEAM` rooms, Working Area Creator, Pixel Avatar Generator (`agent_avatars`), private `@assistant` echoes, Team Work meeting table, Room Audio DJ + PC-sound broadcast, 24-seat Cinema, Retro Gaming (EmulatorJS WASM + 60fps WebRTC + 8-port controller relay).
- **Document & Media Engines:** `officecli` tools + JS fallbacks, 22-engine `file_conversion`, deck pipelines (`codex-ppt`, `image-to-editable-ppt`, `ppt-html`), `motion_render` / `motion_media` / HyperFrames Studio, `generate_image`/`generate_video`, Python AppContainer sandbox.
- **Maintenance & Sharing:** Disk/retention maintenance sweeps, `cowork_share_grants` (`everyone`/`user`/`group`).
- **Verification Gate:** Multi-user LAN Voice/Screen SFU + Office Rooms + OfficeCLI/Motion pipelines verified.

## Phase 5 — Installers, Signed Auto-Updater & Performance Tuning
- **Installers:** Tauri NSIS `.exe` / `.msi` (Windows), `.dmg` (macOS), `.AppImage`/`.deb` (Linux).
- **Auto-Updater:** `tauri-plugin-updater` with Ed25519 signing + `latest.json` feed + LAN Host update mirror for `JOIN` clients.
- **Managed Tool Downloader:** Auto-detect + 1-click download for optional heavy binaries (`ffmpeg`, `officecli`, `chromium`, Python sandbox).
- **Benchmarks:** Cold start < 1s, idle RAM < 120 MB, 60fps streaming UI.
