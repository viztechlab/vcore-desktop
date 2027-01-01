# Desktop memory benchmark

## What changed

Balanced is the default in Settings → Preferences → Performance. It requests a low WebView2 memory target while minimized or after 60 seconds away. Memory Saver shortens the delay to five seconds, caps Office scene pixel density and reduces badge refresh rates. Performance keeps normal refresh and memory targets. The main renderer never suspends. Active calls, screen sharing, shared playback, recording and streaming replies keep its normal target. Background terminal processes remain on the server.

The resource panel takes an on-demand snapshot of private working sets. It does not count independent apps or the task runner. The benchmark includes all WebView2 children found by Windows, including crash helpers that the WebView2 API may omit.

## Results on the development PC

Baseline revision 35aa101 and the optimized working tree used Windows Tauri debug builds with custom-protocol and production UI bundles, a fresh test profile per launch, and default settings. WebView2 was attached through Playwright CDP in both cases. Each entry is the median of three Windows private working set samples in MiB, summed over the Rust host and its WebView2 process tree. The comparison uses the mean of two launch medians.

| Scenario | Before runs | After runs | Mean before | Mean after | Reduction |
| --- | --- | --- | ---: | ---: | ---: |
| Fresh empty chat | 179.9 / 179.7 | 175.0 / 177.1 | 179.8 | 176.1 | 2.1% |
| 600 synthetic messages | 341.2 / 364.0 | 236.4 / 236.4 | 352.6 | 236.4 | 33.0% |
| Same chat minimized | 262.7 / 274.5 | 176.3 / 181.8 | 268.6 | 179.1 | 33.3% |

The loaded chat had 36,567 DOM elements before and 5,750 after. All 600 anchors remained addressable, with 13 historical or tail rows mounted at the measured position. Optimized runs reported Windows minimization and an active visual idle marker. The first baseline used the Tauri minimize command alone. Later samples additionally checked Windows minimization.

Treat the small startup difference as inconclusive. These short runs measure the combined changes on one PC. They do not establish long-running leak behavior, release-build memory, dedicated GPU memory, or performance during live meetings. The workload uses formatted text with no models, Office documents or attachments. Neither profile contained real user chats.

## Reproduce

Build the UI and desktop with custom-protocol first. Run from the repo root on Windows with test profile 9 and port 18789 available.

```powershell
node scripts/benchmark-desktop.cjs
```

The harness starts the debug executable under the normal VCORE cargo target. Set BENCH_EXE to override this. Each run writes a fresh profile and results.json under .vcore/perf-<run>. Set PERF_SMOKE=1 for a post-measurement restore and scroll test, local WebRTC loopback using generated frames and a silent track, and a short background terminal job. These checks do not require microphone or display capture permission.

## Verification

A separate repeat with the saved harness measured 176.9 / 232.9 / 177.6 MiB for the three stages. Windows can return a helper HWND from MainWindowHandle after minimization. The harness pins a visible titled window owned by the benchmark process before minimizing and checks IsIconic. Restoring returned the app to normal visual mode, and messages 0, 300 and 599 rendered after scrolling.

During the additional minimized test the receiving peer's counters rose from 103 to 378 audio packets and 10 to 66 video packets. A background PowerShell job completed and its expected output was retrieved. This validates synthetic local RTP delivery, not a microphone or screen capture on physical devices. A separate browser test with mocked IPC verified the live-work memory guard, measurement UI, LRU eviction and manual release.

## Transcript and media storage

- On startup, desktop and standalone servers move legacy channel payloads and chunks into channel-files/<first two hash characters>/<sha256> inside the data directory. Each reference changes in a transaction after file verification. Failed migrations can resume on restart. Moving at least 1 MiB triggers a VACUUM attempt. Allow temporary free space for both the files and database rewrite.
- Keep channel-files together with a stopped database when copying a profile. Use the portable database backup tool for a single file. It embeds media in the snapshot. Copying only the running database can lose media and uncheckpointed writes. Do not share one file directory between independent databases. Startup cleanup checks queued detached chunks after a one-day grace period.
- Inspect storage reports logical byte counts and reusable SQLite pages. Duplicate chunks, indexes, WAL and filesystem overhead make physical usage different. Run totals use the latest cumulative snapshot per thread and run. Missing prices are unknown.
- New agent writes compact repeated tool fields and selectively compress large values. API reads and replay expand them. Existing uncompressed history remains valid. Preserve both formats in future readers and exports.
- Run node --experimental-strip-types ui/scripts/transcript-cache.test.mjs for simulated sync at 100, 1000 and 10000 messages. This checks payload counts, not rendering latency. The migration_and_backup_roundtrip test accepts VCORE_STORAGE_TEST_COPY pointing to a disposable database copy only. Never point it at a live profile.

## Normalized message parts and history measurements

Migration 52 keeps foreign keys and writes on cowork_messages. Read logical rows from cowork_transcript, including for forks, replay, exports, search indexing and crash repair. Reading body columns on the physical header returns placeholders. Ordered text, tool, attachment and reasoning data live in cowork_message_parts. Metadata unrelated to reasoning stays on the header. Never write the parts directly. Header triggers own replacement, FTS and revision tracking. Keep the explicit rowid in the view for same-time ordering.

The chat uses a bounded latest-message window. The server checks one extra revision for older history, then looks up only missing rows by primary key. The window grows as users scroll. A fully expanded chat still exchanges all revision pairs on refresh. Reopening an expanded chat in the same app session preserves its window.

### Reproduction

Build vcore-server and ui/dist, install the UI test dependencies and use the bundled OpenCode 2.7.0 executable. Run from the repository root with Python and Chrome. Set VCORE_BENCH_EXE to test another server build. The harness creates disposable profiles, seeds SQLite directly and starts loopback servers. Fixtures are user messages of roughly 500 ASCII characters. No inference, remote tools or model billing are involved.

- Run python scripts/benchmark-history.py for HTTP request through JSON decoding and layout on a shared page. Three warm-ups precede 20 samples. Both endpoints return the newest 20 or 100 rows. Validate order and content indices on every request.
- Set VCORE_NATIVE_UI=1 for a separate run to load each app's own web UI. Each size uses a fresh browser. Discard one warm-up then measure five reloads until the latest message text appears in the chat DOM or OpenCode canvas accessibility tree. This includes UI initialization. It excludes server cold start, pairing and native window creation.
- Set only VCORE_HISTORY_SMOKE=1 to exercise the production VCORE UI against a disposable 1000-message thread. Verify the initial requests stay bounded and Load all works during history expansion.

### Local comparison after the primary-key lookup change

Windows, headless Chrome, VCORE debug server with production UI, bundled OpenCode 2.7.0. All entries are medians in milliseconds from one run with no compilation in progress. The two layout columns use a shared renderer. Reload uses each product's own web app.

| Messages | VCORE 20 | OpenCode 20 | VCORE 100 | OpenCode 100 | VCORE reload | OpenCode reload |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 6.7 | 7.0 | 13.1 | 10.0 | 227 | 1513 |
| 1000 | 7.0 | 7.3 | 13.5 | 9.1 | 228 | 1494 |
| 10000 | 6.6 | 6.4 | 14.0 | 9.5 | 228 | 1457 |

At 10000 messages the 20-row layout p95 was 8.0 ms for VCORE and 7.9 ms for OpenCode. VCORE returned 17466 bytes versus 12106 bytes. At 100 rows the responses were 87146 and 59546 bytes. Reload timings depend on the browser, DOM versus canvas accessibility updates and each app's initialization. They do not establish general performance parity. Repeat on release binaries and with tool-heavy sessions before drawing conclusions about other workloads.
