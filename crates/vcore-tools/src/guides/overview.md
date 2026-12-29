# VCORE Desktop overview

VCORE Cowork Desktop is a local-first workspace app (Rust/Tauri shell + embedded Rust server + SQLite). Settings are split into pages under **Settings** and **VCORE AI Studio**:

- **Settings**: AI Backends, Notifications, Downloads, Profile, Avatars, Users & Access, Remote Workspaces, Mode & Network, Storage & Updates.
- **VCORE AI Studio**: Assistants, Skills, MCP, Credentials Vault, Workflows, Scheduled Tasks, Artifacts, External Channels.
- **Chat**: the assistant can read this guide on demand and edit supported settings with `vcore_settings`.

## How to help safely

1. Call `vcore_setup_guide` with `action:"read"` only for the topic you need; avoid reading every section.
2. Ask for missing values (provider type, model, API key, host/port) instead of guessing.
3. Use `vcore_settings` to inspect current state before changing it. Secrets (API keys, SMTP passwords, remote tokens, SSH auth) are write-only: they are never returned; outputs only say whether one is saved.
4. After a change, summarize what changed. Never echo a secret back in the reply.
5. If a setting is not supported by `vcore_settings`, explain the exact UI path from the relevant guide section.

## Section map

- `ai-backends` - providers, OAuth, models, fallbacks, multimodal/image generation.
- `remote-workspaces` - Windows portable client, SSH agents, local agent generation, cache/start-up behavior.
- `notifications-email` - desktop notification categories and SMTP email.
- `downloads` - per-device Save As folder.
- `profile-users` - profile fields and local user accounts.
- `mode-network` - LOCAL / HOST / JOIN modes and Team port.
- `studio-extensions` - assistants, skills, MCP, vault, workflows, scheduler, artifacts, channels.
- `storage-updates` - WAL maintenance, updater, data/cache paths.
- `troubleshooting` - common failures and fixes.
