# Contributing to VCORE Cowork Desktop

Thanks for helping improve the desktop app. This repository is a single Rust workspace plus the React/Vite UI in `ui/`.

## Before you start

1. Read [AGENTS.md](AGENTS.md) - it is the single source of truth for conventions and guardrails in this repo (dialog/backdrop rules, themed controls, room/panel conventions, build commands).
2. Read the relevant note in [docs/](docs/) when touching parity / rooms / working areas / team channels.

## Development workflow

```powershell
# Toolchain once
powershell -ExecutionPolicy Bypass -File scripts\setup-rust.ps1

# UI dependencies (Node 24.10+ - the Tauri build bundles node.exe for the artifact runtime)
cd ui && npm ci && cd ..

# Dev (desktop Tauri window with HMR, or browser + standalone server)
powershell -ExecutionPolicy Bypass -File scripts\dev-quick.ps1 -Target desktop
powershell -ExecutionPolicy Bypass -File scripts\dev-quick.ps1 -Target browser
```

Run Cargo through `scripts\cargo-env.ps1` (it resolves a usable Rust/MinGW toolchain and a space-free target dir):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\cargo-env.ps1 check -p vcore-server
powershell -ExecutionPolicy Bypass -File scripts\cargo-env.ps1 test  -p vcore-server
```

## Checklist before opening a PR

- **Encoding & dash lint:** `python scripts/check-encoding.py` exits 0 (UTF-8 without BOM, LF line endings except `*.ps1/*.bat/*.cmd`, no mojibake, no em/en dashes).
- **Rust:** `cargo-env.ps1 check -p <crate>` and `cargo-env.ps1 test -p vcore-server` pass without new warnings.
- **UI:** `cd ui && npx tsc --noEmit && npm run build` is clean. Restore `ui/tsconfig.tsbuildinfo` if the build touched it (`git checkout -- ui/tsconfig.tsbuildinfo`).
- **UI tests:** `node ui/tests/pilot.test.cjs`, `node ui/tests/voice-interrupt.test.cjs`, `node ui/tests/rooms.test.cjs` (the rooms suite needs a debug server and disposable data dirs - see the notes in `docs/COWORK_TOOL_PARITY.md`).
- **Behaviour changes** are covered by a unit test where practical (server routes, room/team actions, agent loop) and verified live for UI work - see the live verification recipe in `AGENTS.md`.
- **Docs:** update [docs/COWORK_TOOL_PARITY.md](docs/COWORK_TOOL_PARITY.md) when a room/chat/agent behaviour changes or differs from Cowork web, and `AGENTS.md` when you record a non-obvious trap.
- **No stray files:** no `.vcore/` temp artifacts, SQLite databases, builds or local toolchains in the diff.

## Coding conventions (highlights)

- **English only:** UI copy, errors, toasts, placeholders, code comments, commit messages and every file under `docs/` (and `AGENTS.md` / `README.md`) are written in **English**. Indonesian is only allowed as intentional test input or language-detection data (voice command phrases, transcript fixtures and similar assertions). Record the rule in `AGENTS.md` when you touch conventions.
- Use themed controls only: `Combobox` (no native `<select>`), `useBackdropDismiss` for every modal/popover that closes on backdrop click.
- Runtime behaviour of the desktop app should follow Cowork web where practical; record intentional differences in `docs/COWORK_TOOL_PARITY.md`.
- Avoid machine-specific absolute paths in code and docs.

## Commits

- Keep commits small and focused on one concern; write a short imperative subject (`feat(scope): ...`, `fix(scope): ...`, `docs: ...`).
- Do not commit unless the change is verified; never commit secrets, tokens or local data directories.
- Do not push unless you have been asked to, or you are working on your own fork/branch.
