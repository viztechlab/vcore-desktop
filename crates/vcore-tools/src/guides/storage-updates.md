# Storage, Maintenance & Updates

## Settings → Storage & Updates

- **Run WAL sweep** checkpoints the embedded SQLite WAL and reports database size, WAL mode, rooms/avatars/shares counts. Use `vcore_settings` area `maintenance`: `get` returns status; `run` (or `action:"run"`) performs the sweep.
- **Check Updates** queries the Tauri updater / configured manifest and shows the current app version vs the latest manifest version. Updates are installed by the desktop updater flow; ask the user to confirm restart.
- **Agent artifacts / builds**: generated remote agents live in `<VCORE data dir>/remote-agents`; agent build jobs report progress/log in the Remote Workspaces panel. `vcore-workspace.exe` artifacts are not bundled in the VCORE Desktop release.

## Data locations (defaults)

- VCORE Desktop data dir: `%LOCALAPPDATA%\VCORE\CoworkDesktop\data` (override with `VCORE_DATA_DIR`).
- Database: `<data dir>\cowork.db` (+ `-wal`, `-shm`); DB path override `VCORE_DB_PATH`; private API default `127.0.0.1:8788` (`VCORE_PORT`).
- `vcore-workspace.exe` config: `%APPDATA%\vcore-workspace\config.json` (packaged app); portable EXE cache: `%LOCALAPPDATA%\VCORE\Workspace\<version>-<digest>`; update staging: `<exe dir>\.vcore-update` next to installed `vcore-workspace.exe`.
- Secrets (provider keys, SMTP password, remote tokens, OAuth) are encrypted at rest with a key derived from `VCORE_MASTER_KEY` or the default per-data-dir derivation. Back up the whole data dir if moving installations.

## Housekeeping

- Keep only one copy of the installed `vcore-workspace.exe` (stable name); old `.bak` and caches are swept after healthy starts.
- SQLite WAL is safe for live copy; for a guaranteed-consistent manual backup, run the sweep first or copy while the app is closed.
