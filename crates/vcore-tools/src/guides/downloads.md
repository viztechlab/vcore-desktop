# Downloads

UI path: **Settings → Downloads**.

- **Ask where to save each download** (default **on**): every download opens the native Save As dialog immediately, starting in this folder, then saves with a visible progress card (percent, bytes, speed, Cancel) in the bottom-right activity stack. The location prompt never waits for the file body to download/encode.
- **Progress, cancel & safe writes**: all desktop download paths (Explorer/Preview API files, chat/workspace links, generated CSVs/artifacts, agent bundles) stream in 2 MB chunks into a hidden `.vcore-part-*` file, show a DownloadCenter card, and only rename it into place after the expected byte count matches. Cancel or failure deletes the part file and leaves any existing target untouched. Completed cards stay briefly and can be dismissed.
- Turn **Ask** off to save directly into the configured folder without a dialog (or the system Downloads folder if empty). If a file with that name exists, Rust picks `name (1).ext`, `name (2).ext`, … so nothing is overwritten silently.
- **Download folder** (per device): starting folder for Save As, or destination when Ask is off. Leave the field **empty** to use the operating system's default Downloads folder (shown in grey).
- In the desktop app, `Browse...` opens the native folder picker; `Default` clears the override. In a plain browser the OS/browser download folder is used.
- Stored in app prefs (`desktop_prefs` keys `downloadDir` and `askDownloadLocation`, mirrored to localStorage `vcore.downloadDir` / `vcore.downloadAsk`), so it applies across windows and can be edited by the assistant.
- Use `vcore_settings` area `downloads`:
  - `get` → `{ "dir": "...", "ask": true, "usesSystemDefault": false }`
  - `update` / `set` with `{ "dir": "C:\\Users\\you\\Downloads\\VCORE" }` (empty clears), `{ "ask": false }` (or both). `ask` must be boolean; default is `true`.
- Prefer an absolute folder path on a writable drive.
