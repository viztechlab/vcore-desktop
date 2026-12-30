# Remote Workspaces, Portable EXE & Agents

UI path: **Settings → Remote Workspaces** (also the DPCORE web page **AI Cowork → Remote workspaces**).

## Connect a folder

- Windows HTTPS runs the portable client on the LAN. Under **Generate agent → Windows desktop app**, build the EXE, run it on the target PC, paste the workspace token, keep HTTPS on port 8787 and click **Start sharing**. Closing minimizes to tray. Use **Start with Windows** for persistent sharing. Keep the name vcore-workspace.exe for verified updates and rollback. Chromium and conversion binaries unpack on first use.
- Linux SSH needs Python 3 for files, Git, terminal, background jobs and HTTP. Install the optional agent for Chromium and TypeScript. No inbound agent port is needed.
- Test the connection. In a chat or project, choose the remote machine and browse to a folder. Use relative file paths. Never substitute desktop paths when offline.
- Network and browser tools accept via=auto, local or remote. Use local for the desktop browser. Keep credentials out of remote requests. Generated images use the desktop provider and save to the selected folder.
- For builds and tests use terminal_run background=true. When blocked, end your response. Completion resumes the session automatically. Interactive shells have separate IDs.
- If a Windows patch or TypeScript operation is unsupported, update the client and test again. Re-read conflicted files before editing.

## Remote workspace settings tool

Area `remote-workspaces` (`list`, `get`, `create`, `update`, `delete`, `test`). Fields: `name`, `transport` (`exe`|`ssh`), `baseUrl` (e.g. `https://192.168.1.20:8787`), `token` (write-only; a created token is returned once as `plainToken`), `sshHost`, `sshPort`, `sshUsername`, `sshAuth` (password/key, write-only), `sshHostKey` (pin/pin on trust), `sshAuthType`.

- `create` returns `workspace` (secrets redacted) plus `plainToken`; show the token to the user once so they can paste it into the EXE, or omit `token` and let VCORE generate it.
- `test` probes the EXE health endpoint or SSH agent and reports latency, version/capabilities, or a clear error.
- Use `update` with `sshHostKey` (or UI **Trust host key**) after verifying the fingerprint on first SSH connection.

## SSH agents

- **Generate agent** targets: `linux-agent`, `windows-agent`, `windows-workspace`, or `all`. The computer running VCORE Desktop (the build host) needs **Node.js 22 LTS or newer + npm** on PATH (download: https://nodejs.org/en/download; Windows: `winget install OpenJS.NodeJS.LTS`). The build scripts, agent sources and conversion worker sources are bundled in the app; on first use they are staged to `<VCORE data dir>/remote-workspace-builder` and their npm dependencies are installed there automatically (internet required; root build tools + the remote-workspace packages, and Electron for the Windows desktop target). No DPCORE/VCORE checkout or `VCORE_DPCORE_SOURCE` is required. The portable Node bundled into the SSH agent is only the target runtime and is not used to run the build. Settings → Remote Workspaces → Generate agent performs a preflight check and shows a Download Node.js button/link when Node or npm is missing.
- Linux bundle includes Node + headless Chromium + OfficeCLI + ripgrep + conversion worker; Windows agent is a zip; Windows workspace builds the portable EXE.
- Installing/upgrading over SSH preserves token, roots and port; an already newer/healthy Linux agent is not downgraded. Old agent dir is backed up and restored if install fails.

## Troubleshooting

- **Self-signed HTTPS warning** is expected on LAN IPs; the EXE certificate is generated per machine. Ensure the Base URL uses `https://` unless TLS was explicitly disabled (`tls:false` / `--no-tls`).
- **Offline**: confirm the app/server is running, the PC allows inbound TCP on the chosen port, token matches, and auto-start value points at the real EXE. On SSH rows, check host reachability and key/auth.
- **Generate agent fails**: make sure Node.js 22 LTS+ and npm are on PATH, the computer has internet access for the first-run dependency install, and check the build job log in the panel. The builder source itself is bundled with the app; if it is missing, reinstall VCORE Cowork Desktop.
- **Token rotation**: use **Regenerate token** in the UI, then paste the new token into the client (or `vcore-workspace.exe` config panel).
