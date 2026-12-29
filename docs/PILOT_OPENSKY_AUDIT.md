# VCORE Copilot on Windows compared with OpenSky 0.9.17

Reference checkout `X:\Projects\opensky` at `987c88b`. VCORE paths refer to the working tree including the new Pilot files. This review covers Windows desktop control, local commands, AI, Live, consent and capture. The original audit below describes the pre-fix implementation. Line numbers in those findings refer to that snapshot.

## Changes and verification

- Local scroll now uses 600 by default and 200 for a small move or follow-up. The engine matches local commands before resolving a model. A failed explicit provider selection stops the AI path. Successful local steps update workflow drafts after execution.
- Windows reproduced a wrong-pane scroll. A stationary cursor over Send ended up over another pane after activation. The engine now checks the pointer before handoff, awaits foreground capture, verifies the restored target, and uses the original pane when possible. It keeps deliberate local pointer targeting across displays. AI checks vertical motion around the wheel and pauses on insufficient evidence.
- One Window Only uses a separate Win32 PrintWindow path with identity and bounds checks, no desktop fallback, and no pointer fallback. Use Page Up or Page Down instead of the wheel in this mode. Unsupported applications may return a blank window. The engine rejects uniformly blank captures. Full monitor capture remains available in unrestricted mode.
- The approval path rechecks keyboard focus, control identity and relevant image patches. Cancellation is checked during Unicode typing, before direct invocation and after the wheel settling delay. Windows can still complete an event already dispatched before Stop.
- Live uses 16 kHz input for Gemini, 24 kHz for OpenAI and 24 kHz output. Gemini receives periodic frames. OpenAI receives frames when speech commits, with typed requests and after actions. An epoch identifies the microphone session. Late disconnects cannot remove a newer handle. Both paths split a subsequent click after a screen change.
- The recorder reports an error on missing or failed FFmpeg. The UI no longer describes a still image as a recording.

### Reproduce on Windows

Run the native test on an interactive, idle desktop. It creates a disposable WinForms window, moves the pointer, simulates a topmost Pilot button, tests scrolling, checks selected-window pixels, and restores the cursor. The optional video check requires ffmpeg and ffprobe on PATH. It records a 160 by 120 region within the fixture for one second and removes the file.

```powershell
powershell -ExecutionPolicy Bypass -NoProfile -File scripts\cargo-env.ps1 test -p vcore-pilot --lib
$env:VCORE_TEST_PILOT_VIDEO = '1'
powershell -ExecutionPolicy Bypass -NoProfile -File scripts\cargo-env.ps1 test -p vcore-pilot --test windows_input -- --ignored --nocapture
Remove-Item Env:VCORE_TEST_PILOT_VIDEO
Push-Location ui
npx tsc --noEmit
npm run build
Pop-Location
git checkout -- ui/tsconfig.tsbuildinfo
node --test ui/tests/pilot.test.cjs
powershell -ExecutionPolicy Bypass -NoProfile -File scripts\cargo-env.ps1 check -p vcore-server -p vcore-cowork-desktop
```

The native test observed left offsets 600, 800, 600 and an independent right offset of 600. Returning from the test bar advanced only the left pane to 1200. FFprobe found one video stream lasting 1.05 seconds. The Chrome test drives the production UI bundle with a fake microphone, simulated speaker data and a local Socket.IO server. Rust tests use loopback WebSockets for both Live providers. No provider credentials, real microphone or cloud desktop frames were used.

**Remaining verification limits.** These checks do not exercise a packaged Tauri session with paid providers, physical mixed-DPI monitors, elevated apps, every Windows accessibility implementation or an actual microphone and speakers. Scroll detection is conservative when all content is replaced in one jump or a list has repetitive rows. This comparison covers the audited Windows behaviors, not every feature in OpenSky.

## Original findings before remediation

## Scroll diagnosis

Both implementations send a Win32 wheel delta of `-dy`. Positive dy means down. See VCORE `crates/vcore-pilot/src/input.rs:305` and OpenSky `app/native.js:456`. Changing the sign would reverse the direction.

| Command | VCORE dy | OpenSky dy |
|---|---:|---:|
| scroll down | 480 | 600 |
| scroll up a little | -240 | -200 |
| a little more after scrolling down within 15 seconds | 260 | 200 |
| scroll down again | No local regex match | 600 |

Compare `local_commands.rs:314,463` with OpenSky `app/shortcuts.js:60` and `app/commands.js:248`. The amount difference alone does not explain a stationary pane.

1. **Local input follows the pointer.** Both support this. VCORE leaves x and y empty. Clicking Send or finishing a voice recording can leave the pointer over the bar. The wheel may reach that window. VCORE checks the foreground app but does not check which window is under the pointer. OpenSky checks both. Test Enter and Send separately before attributing the symptom to focus. Preserve intentional local scrolling on another monitor.
2. **Focus capture races bar activation.** In `src-tauri/src/pilot.rs:62,109,146` the HTTP request is spawned before showing the bar, with no wait for completion. In `engine.rs:189–203` a self-owned foreground window leaves the previous handle unchanged and the handoff ignores failure. The engine selects a display before handoff at lines 529, 570 and 618. This also affects typing and Numbers. Capture the external target before activation, verify its identity and resolve the display from that target. Pause on unexpected focus changes.
3. **AI targeting differs.** OpenSky `app/main.js:2715` handles a pointer outside the shared display for an untargeted AI scroll. VCORE `engine.rs:914` uses the current pointer whenever either coordinate is missing. Validation accepts one coordinate alone. The endpoint 1000 maps to origin plus width or height, one pixel outside a half-open display. Require paired coordinates, clamp to the last pixel and validate the target after the 90 ms settle. Avoid restoring the old cursor over a user's movement.
4. **Delivery is distinct from movement.** VCORE records success after SendInput accepts the event. AI scroll uses the same local helper and updates the local follow-up even after an AI action. Only clicks get a change check at `engine.rs:1855–1887`. OpenSky also says “Scroll sent” locally, but checks AI scroll direction near the target in `app/controls/outcome.js` and `app/controls/guard.js:1381,1728`. A stationary pane should stop repeat attempts. Keep local commands offline and avoid adding screen capture just to check local scroll.
5. **A local command can fail before matching.** `crates/vcore-server/src/pilot_routes.rs:218–227` resolves a backend before `engine.rs:565` matches commands. An unavailable explicitly selected local model can return an error first. Resolve the backend only on the AI path, including the explicit fallback for pointing.

## Other capability gaps

Priorities reflect risk. P0 concerns privacy or unintended input. P1 affects core behavior. P2 affects fidelity.

| Priority | Evidence in VCORE | Expected behavior and regression check |
|---|---|---|
| P0 | **One window only**. The setting is serialized but unused by the engine. The command stores a pin at `engine.rs:846`. Full monitor pixels enter the model request at 1322 and 1372 before the pin check at 1611. The local path bypasses that check. Starting Live calls Stop, clearing the pin. | OpenSky ACT-17. Enforce scope before and after every capture and before input. Block unsupported actions and Live while pinned. Until isolated capture exists, refuse scoped sharing. Use a mock provider and an unrelated window with a unique marker to verify no outside pixels or titles leave the machine. |
| P0 | **Provider selection**. A missing explicit provider ID falls through to another active backend in `pilot_routes.rs:101–143`. Live also skips capability filtering for a matched explicit ID. | Disable the chosen backend and check that requests stop before sharing anything. Require an explicit switch. Retain automatic selection only for users who chose it. |
| P0 | **Approval and Stop**. After approval `engine.rs:1706` compares a patch only if a prior frame and x/y exist. A capture error skips the check. Typing in `input.rs:523` has no cancellation or focus checks between characters. The wheel can still fire during cancellation after the settle starts. | OpenSky BAR-3, ASK-10 and STOP-1. Verify window and field identity after review. Cancel during slow click, scroll settle and long typing into a disposable editor. Assert zero further input after cancellation. |
| P1 | **Live voice and screen**. `PilotBar.tsx:241` starts a session, but nothing calls `pilotApi.sendLiveAudio`. The bar hides input while Live is active. Gemini sends frames in `live.rs:141`. The OpenAI branch ignores fresh PNGs at 311. The Live setting does not gate session startup. | Test both transports with synthetic audio and frames. Verify outbound mic chunks, inbound playback and that Stop terminates streaming. |
| P1 | **Live disconnect**. `engine.rs:453–476` clears the UI flag but retains the Live handle. Lines 507–513 ignore send failure and return before local matching. | Simulate disconnect then submit “scroll down” without pressing Stop. Clear only the disconnected session's handle and handle failed sends explicitly. |
| P1 | **AI and Live use different safeguards**. The normal loop splits before a subsequent click at `engine.rs:1568`. Live passes the full batch with no observation at 434. | Replay scroll then click through both transports. Require a fresh observation before the click. |
| P1 | **Recording**. If FFmpeg is absent or fails, `capture.rs:490–500` saves one PNG after waiting. `engine.rs:989` describes it as a saved recording. | OpenSky REC-1. Verify a playable silent video of requested duration or report recording unavailable. |
| P2 | **Workflow learning**. `engine.rs:880–905` appends a template before native execution. | Reject a failed step and confirm it is absent from the learned workflow. |

## Verification and next tests

- VCORE `powershell -ExecutionPolicy Bypass -NoProfile -File scripts\cargo-env.ps1 test -p vcore-pilot --lib` passed 5/5. Tests cover parsing, batch validation, costs, pixel differences and workflow binding. None drives a real Windows pane.
- OpenSky `node --test test/action-outcomes.test.js test/control-guard.test.js test/core.test.js` passed 89/89 with NODE_PATH pointing to VCORE's existing ui/node_modules for ws. These test the reference only.
- For native reproduction use a disposable page with two independently scrollable panes and a wheel event log. Record the foreground HWND, window under the cursor, display, dy and both scroll offsets. Exclude titles, screenshots and typed content from logs. Compare Enter with pointer over pane A, Send, voice finish, boundary scrolling, Ctrl held, 125% scaling and a second monitor at negative X. Distinguish no event, wrong recipient and an event at a boundary. Repeat after a Live disconnect and with a missing local model.
