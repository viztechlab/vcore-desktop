# Mode & Network

UI path: **Settings → Mode & Network**.

- **LOCAL** — single-user embedded SQLite WAL; no login wall; private workspaces stay on this device.
- **HOST** — hosts invited Team channels over a separate TLS listener (default Team port 8790, valid 1024–65535); private chats remain local. The Team address is shown in Settings as `<LAN-IP>:<port>`.
- **JOIN** — connects to a host using `hostIp:port` (e.g. `192.168.1.8:8790`, optional `https://` prefix is accepted by the parser); personal/local files stay local. `host_initialized` reports whether an admin with a password exists.
- `mdnsEnabled` toggles LAN discovery.

Use `vcore_settings` area `mode`:
- `get` returns `mode`, `port`, `bindAddr`, `hostInitialized`, `mdnsEnabled`, `joinUrl`, `lanAddresses`.
- `update` / `set` data may contain `mode` (`local`|`host`|`join`), `port`, `joinUrl`, `mdnsEnabled`. Omitted fields keep current values.
- Switching mode or port reconfigures the Team TLS listener and may briefly drop active Team connections. Do not switch away from a mode while people are relying on it without telling the user.
- Team port must differ from the private API port (8788) and be free; if binding fails, choose another port in 1024–65535.
