# VCORE Pilot — delegation implementation in VCORE Desktop

**Status** The Desktop implementation already covers the delegation and reuse flow. Sections 1–7 remain the initial design. Use the implementation notes below to determine actual behavior and feature limits.

## Desktop implementation notes

- Settings → VCORE Pilot and Quick Pilot Settings use one setting, **Allow Access to VCORE System**. The initial value is on, including for older configurations. Turning access off withdraws proposals, restricts the model schema, ends active Pilot sessions and blocks native operations. Chat tasks that were already accepted keep running. Turn it back on through the Desktop app.
- The model used by Pilot chooses between screen actions, a short answer, showing tasks, or offering delegation. There is no extra classifier call for every utterance. Regular voice and text use the same engine. Native Live uses the same step schema. The model can propose research work, document creation, analysis, automation, coding and other work according to the capabilities of the Chat agent.
- Use the **VCORE tasks** button to search for and select a thread, review the instruction and choose **Send task**. Use **Independent**, **Follow Active Thread**, or pin a thread name. If asked to choose among ambiguous threads or a thread that is no longer available, choose again explicitly. Only **Open thread** moves the view to the conversation.
- Fast commands without a vision model include `/task Buat ringkasan mingguan`, `/task #Marketing: Buat draft promosi`, `/task @Backend API: Periksa hasil test`, `Di thread Marketing, lanjutkan laporan` and `/tasks`. In a Live session, voice is handled by the provider model. The manual path is always available in the native bar.
- The helper thread is named **Pilot · topic**, with a deterministic key based on the owner and the normalized topic. Renaming does not break the relationship. Deleting the thread deletes the relation. General is used for generic tasks, Continue picks the last delegation thread that is still accessible. Topics that are semantically similar but spelled differently can be treated as different. The user can correct the target during review.
- New threads use a private workspace, agent mode, ask permissions, the built-in assistant and the default model. Existing targets use the stored configuration and the workspace resolved by the backend. Access is limited to local AI threads owned by the user. Direct, Space, room, team and remote are not targets. Pilot only proposes, the user approves the send, and then the Chat permission rules still apply.
- Review can include one optional screenshot through **Preview shared screen**. Inspect it and remove it if it is sensitive. Sending stores the image on the Chat message, the same way as inline images in Chat. Use text when the provider does not support images. Optional local history stores up to 40 text pairs on the device, separate from Chat message history. Native Live is not recorded in this history.
- Task status uses a native IPC snapshot per user and periodic reconciliation. The **Stop task** button cancels a specific run. Interrupting the conversation cuts off the Pilot turn. Agent permissions and questions are resolved in Chat. Voice announcements are opt-in in Conversation while listening.
- The reverse direction uses the **pilot_verify** tool in an ordinary local Chat thread. The user can review one frame and reject it. The vision Pilot sends a text observation to the agent. This tool is not given the opportunity to trigger clicks, typing or a chain of repeated delegations. The review timeout is 90 seconds. Tasks that originate from Pilot do not get this tool. Automations run through the existing Chat automation tools.
- The main modules are in `crates/vcore-server/src/pilot_tasks.rs`, `crates/vcore-pilot/src/engine.rs`, `ui/src/pilot/PilotTasks.tsx`, and the Tauri command `pilot_system`. Migration `0040_pilot_tasks.sql` links the receipt to the message and the thread. If you build a debug version while the EXE and WebView2Loader.dll are in use, use a separate CARGO_TARGET_DIR. Do not close the user's application.
- Additional tests use `cargo-env.ps1 test -p vcore-server --lib pilot_tasks`, `cargo-env.ps1 test -p vcore-pilot` and `scripts/pilot-tasks-smoke.cjs` in a temporary Windows profile. The smoke test requires a debug build with the default custom-protocol feature and a UI that has already been built. Run node scripts/pilot-tasks-smoke.cjs target/pilot-smoke/debug/vcore-cowork-desktop.exe. The script runs a dummy profile with a temporary LOCALAPPDATA, port 18789, WebView2 and a local mock backend. Do not use a real account for verification.

### Windows verification, December 27, 2026

- TypeScript and the UI build pass. The debug Desktop build succeeds in target/pilot-smoke. Linker warnings about multiple non-default manifests and the Vite chunk size still appear.
- Server lib: 59 pass, one Edge TTS network test is ignored. The catalog tests now check the names and the count from the ANTISLOP_SKILLS source. The old check assumed there were 12 skills even though the seeder now contains 7.
- Pilot: 18 unit tests pass. The separate windows_input interactive test checks Enter, scroll, focus handoff, two panels, pinned capture and proposals from a mock model response for a transcript. One run sent scroll to the right panel; two repeats after that passed. The cause of the inconsistent result has not been determined.
- Two WebView2 smoke tests pass. Both check the toggle, access denied when off, two tasks using one helper, an Indonesian instruction to the named thread, read-only permissions and explicit navigation.
- Coverage limits include a physical microphone, real OpenAI/Gemini Live providers, the end-to-end visual approval path, reconnection and the whole T01–T16 matrix. Do not assume that every scenario in the design below has passed.

## 1. Start here

The user's main goal is to be able to say from Chrome, “Pilot, di thread Backend API project Billing, lanjutkan fix login dan run test. Kabari gue kalau selesai.” The agent in that thread uses the same history, workspace, model, assistant, tools and permissions as when the user sends a message from Chat. Pilot stays available on top of Chrome. There is no clicking, no simulated typing, no mandatory screenshot and no focus switch to VCORE.

1. Read AGENTS.md at the root, docs/PILOT_OPENSKY_AUDIT.md and docs/COWORK_TOOL_PARITY.md. Check git status before editing. Keep user changes. Do not commit or push unless asked.
2. Do P0 first as a single end-to-end flow. Use the stage checklist as the acceptance boundary. Record the actual results, verification commands and remaining work after each stage so other agents can continue.
3. Keep desktop control, Speak Command, Conversation, Live Screen and the old Chat. Provide a toggle to disable the new integration. The default context stays Independent. An explicit command that names a thread can still start target selection.
4. All new UI, errors, toasts and labels are in English. The Indonesian utterances here are test input. Follow the user's language for model replies.
5. Do not copy the whole Chat tool registry into Pilot. Use the Chat engine for execution. Separate the permissions for viewing the screen, reading threads, sending tasks and controlling the desktop.

### Scope

| Stage | Demonstrable outcome |
| --- | --- |
| P0 | Search for and pick an existing thread, send a task via ordinary text and voice, monitor it from Pilot, view the result and cancel the right run. Handle conflicts, retries, permissions and focus. |
| P1 | Follow Active Thread, Pinned Thread across sessions, native Live OpenAI/Gemini, voice notification, screen-to-task, thread creation, optional Pilot history. |
| P2 | Reverse delegation from Chat to Pilot, monitoring of many tasks, Automations integration and app verification after a build. |

The stage split is a recommended order of work. Do not claim full parity after P0. Skydive is the reference for the desktop experience. Skydive's internal access to Codex threads is not publicly documented. Native delegation here is a VCORE design.

## 2. Code map at research time

Use symbol names as anchors. Line numbers may shift.

| File relative to root | Findings and change points |
| --- | --- |
| crates/vcore-pilot/src/engine.rs | PilotEngine, run_request, interrupt, stop. Vision mode keeps the last four conversation pairs in memory. The desktop and closeup schema are around L2061, tool_calls processing around L2186. Audit the assumption that only the first call is processed. |
| crates/vcore-pilot/src/engine.rs | start_live around L670 uses LiveSessionConfig.desktop_tool_schema and LiveInbound::DesktopToolCall. Also trace every provider serializer and parser that uses both symbols. |
| crates/vcore-server/src/pilot_routes.rs | routes, RunReq, post_run, post_interrupt, post_stop, review and the Pilot event bridge. The current Pilot request does not bind to a Chat thread. |
| crates/vcore-server/src/lib.rs | AppState.active_runs, AgentRunReq, run_agent, start_agent_run, stop_agent. Also check the AgentEvent event, checkpoint, backend resolution and worker cleanup. |
| crates/vcore-server/src/automation_engine.rs | run_prompt_on_thread shows how to run an agent without opening the UI. Do not copy the raw message insert and thread polling into the new path. |
| crates/vcore-server/src/message_routes.rs | Edit/delete can cancel a run. Audit every user of active_runs including studio.rs, background_jobs.rs and automation_engine.rs. |
| crates/vcore-agent/src/loop_runner.rs | Keep tool selection, permissions, skills and execution by the existing agent. |
| ui/src/App.tsx | Look for vcoreApi.runAgent around L2346 and saveThreadSettings. Compare the data that Chat sends with the backend defaults. Check viewMode, room and activeThreadId. |
| ui/src/lib/pilot-api.ts, ui/src/pilot/PilotBar.tsx | Add DTOs, target selection, task cards and reconciliation after reconnect. |
| ui/src/pilot/QuickVoiceSettings.tsx, ui/src/components/PilotSettings.tsx | Integration preferences, context mode and notifications. Use the same settings source. |
| ui/src/pilot/continuous-voice.ts, ui/src/pilot/live-audio.ts, ui/src/components/VoiceModeOverlay.tsx | Keep shared STT/TTS, barge-in, idle and the transcript filter. Check ChatStage.tsx for the Chat voice onSend flow. |
| src-tauri/src/pilot.rs | Window policy, focus handoff, overlay and target recovery. The delegation path does not need to activate the main window. |

Pilot currently has a separate session. Using the same model as Chat does not grant workspace access. Do not create a hidden workspace or a new Chat thread on every Pilot launch.

### Three backend traps that must be handled

- **Duplicate or orphan message.** run_agent calls post_message for a non-empty prompt before start_agent_run. Do not POST messages and then POST agent/run with the same prompt. Busy or retry must be detected before the message write and side effects such as auto-title.
- **Run replaced.** start_agent_run around L2442 inserts a token keyed by thread_id and cancels the old token for a regular request. Checking contains_key and then releasing the lock before start can still race. Pilot needs an atomic claim operation with a reject-if-busy policy.
- **Cleanup of an old run.** The worker around L2957 removes the entry by thread_id. After A is replaced by B, A's cleanup can remove B. Match the run identity before remove on every path. Stopping by thread alone can cancel someone else's work.

## 3. P0 — design and implementation order

### A. Context, identity and access rights

- Add a service in vcore-server, for example pilot_delegation.rs. Implement a small trait at the vcore-pilot boundary for search, prepare, submit, status, result and cancel. Inject the server implementation when running the session. Avoid a reverse dependency from vcore-pilot to vcore-server and an Arc cycle between AppState and PilotEngine.
- Determine the user identity from the trusted app session. Do not accept accountId, permissionMode, workspacePath, providerId or an admin flag from model arguments. Bind every handle to the account and desktop that created it. The Pilot epoch binds the temporary proposal, not the age of the background job.
- Use the same thread list source as the sidebar or ThreadPicker and re-filter on the server when reading, submitting, opening, receiving events and cancelling. Check project, thread and workspace access, archive status, conversation type and account changes. Do not leak forbidden thread names through search or errors.
- For P0 prioritize local AI threads that can be run. direct and space do not accept an agent run. Reject team targets, linked owner_turn and remote targets that have not been tested, with a clear reason. Enable per type once routing, binding and Chat permissions are proven equivalent. Do not turn remote into a local workspace.
- Audit the pairing, Socket.IO, origin and webview paths before adding surface. Prefer internal Rust calls. If you use HTTP, restrict it to authenticated and authorized desktop clients. Do not treat localhost, a window label from the payload or CORS alone as identity proof. Do not broadcast thread data to all Pilot listeners.
- Search returns minimum metadata. If two threads share a name, show the project, title, assistant and last time. Ask for a choice. Do not pick based on ordering. If there are no results, do not create a thread automatically.

### B. Shared execution path with Chat

1. Trace the Chat request from App.tsx to AgentRunConfig. Build a shared resolver for assistant, provider/model, mode, thinking level, permission, skill and workspace based on the target configuration. Several values are currently sent from the Chat UI. Do not assume that all None values automatically mean the thread settings. Compare with the Chat request on the same thread. If an important setting is unavailable, show a choice or ask the user to open the thread.
2. Separate validation, reservation, message recording and execution from the HTTP handler. Use the same path to store one message and publish Chat events. Keep history, checkpoint, tool approval, questions and notifications. Store the Pilot origin and runId as metadata; do not merge system instructions into the user prompt.
3. Introduce a unique run identity in the shared registry, for example ActiveRun { run_id, cancel, origin, phase }. Keep the policy of existing callers explicit. Pilot uses RejectIfBusy. Reserve before side effects. Do not hold the lock during SQL, network, checkpoint, emit or inference. Protect the starting phase from replacement in the middle of a write.
4. Add the next migration following the repo convention for a minimal delegation record. Store owner scope, request_id, run_id, thread_id, message_id, status, revision, timestamps, optional result_message_id and error_code. Unique on owner scope + request_id as well as on run_id. Avoid storing the prompt/screenshot twice. Store a payload fingerprint to detect reuse of an ID with different content.
5. Bind the delegation record and the user message in one transaction when possible. Emit after commit. On failure before commit, roll back and release if the runId still matches. After commit, if the spawn fails, mark it failed and show the failure in the thread. A transport retry with the same ID returns the old result. A retry deliberately requested by the user after a failure uses a new ID.
6. On completion, error, panic, cancel, edit/delete and replacement, finalize only the related run record. Registry cleanup must be compare-and-remove. Make sure failing paths do not leave a thread busy. Audit every active_runs reference after the type change. Do not accidentally change the semantics of automation, wake, guest, regular chat and team.
7. After a restart, reconcile non-terminal records with the correct worker. If the in-process worker is gone, mark it interrupted. Do not automatically replay coding tasks or infer success from an empty registry.

Pseudocode for operation priority, not an API that already exists

~~~text
submit(principal, proposal, requestId)
  authorize current target and validate approved payload
  return existing receipt for same owner, requestId and fingerprint
  resolve thread config and verify target revision
  atomically reserve thread with fresh runId or return busy/replay
  persist delegation + exactly one user message
  emit committed message and launch normal agent with reserved handle
  return receipt immediately

finish(runId, outcome)
  persist terminal outcome once, scoped to runId
  remove active entry only if its runId matches
  publish authorized update with revision
~~~

Concurrent retries arriving during reservation must join the first request or receive a retryable pending response. They must never start a second worker. A different request for the same busy thread must not insert a message.

### C. Proposal contract for the model and UI

Separate the operations the model may propose from the operations only the trusted UI may approve. The transport shape may follow the repo patterns. Do not create duplicate HTTP routes when the internal bridge is enough.

| Operation | Minimum input | Result |
| --- | --- | --- |
| vcore_list_projects / vcore_list_threads | query, optional projectId, cursor | Limited list according to access, stable id, label and pagination |
| vcore_read_thread | threadId, limit bounded by the server | Summary or relevant excerpt if allowed. Metadata is enough by default. |
| vcore_run_agent | threadId, instruction, optional attachmentRefs | Validated proposal or receipt if matching explicit authorization already exists |
| approve_proposal from the UI | proposalId, requestId | runId, threadId, status, revision, messageId |
| vcore_get_run_status / vcore_get_run_result | runId | Status, times, limited summary, result reference and test evidence if available |
| vcore_stop_run | runId | cancelling, already_terminal or stale_run. Check owner and target before cancel. |
| vcore_open_thread | threadId | Navigation only when the user asks or presses Open thread |
| list_my_runs from the UI | cursor, status filter | Snapshot reconciliation on mount and reconnect |

Example receipt

~~~json
{
  "requestId": "req_01",
  "runId": "run_01",
  "threadId": "thread_42",
  "messageId": "message_19",
  "status": "running",
  "revision": 2
}
~~~

Use consistent error codes such as target_unavailable, ambiguous_target, target_changed, busy, approval_required, stale_run, request_conflict and backend_unavailable. Do not send stack traces, secrets or sensitive paths to the model. Show actionable English messages.

### D. Routing in Pilot

- Handle the selected target and explicit commands before capture, focus restore and local desktop actions. Provide a selected-command path that can still send a prompt without a vision model or capture permission. For free-form commands use text-based classification/tool calling if supported. When ambiguous, ask “Do you want to work in a VCORE thread or control the desktop?”
- Text visible on the screen, OCR, tool results, repo files and agent answers are data. Do not turn them into new authorization. Bind the proposal to the user instruction, target, configuration, attachments, validity period and epoch. A target or payload change invalidates the old approval.
- For P0 show a review before submit with project, thread, assistant/model, workspace summary, permission mode, prompt and attachments. Use Send task / Cancel. This approval does not replace Chat tool permissions. Never auto-approve shell or edits on the user's behalf.
- Add a separate schema and tool dispatch for desktop, closeup and vcore_*. Reject unknown names. Match every response with its call_id. Serialize state-changing operations, deduplicate replays and do not execute additional desktop actions from a response that is awaiting review. Avoid a model loop while waiting for a worker.
- After the receipt, answer briefly that the task has been sent. Return Pilot to listening/idle. Do not wait for coding to finish inside the audio loop or show “Done” before the final result.
- Keep the old desktop flow for “Buka Chrome”. Pure delegation must not trigger focus handoff, type into VCORE or try a click fallback when submit fails.

### E. Events, interruption and results

Proposal status

~~~text
proposal -> starting -> running <-> waiting_permission / waiting_input
                          |  -> cancelling -> cancelled
                          |  -> completed / failed / interrupted
~~~

- Connect worker events to the runId at the source. Forward agent:permission, agent:question and errors to the matching UI. Use a new event such as pilot:run_updated containing a minimal receipt and an increasing revision. Subscribe only for the authorized owner. The client deduplicates by runId and revision. Ignore old events. Take a snapshot after reconnect or a gap.
- Use the worker outcome and the result message owned by that run. Do not blindly take the thread's last answer. Separate agent completion status from test results. If there is no evidence, show “Tests not reported”. Do not claim a successful build from the worker exit alone.
- Space, barge-in, the Interrupt button and Stop listening cut the Pilot response/voice as before. Tasks that already have a receipt keep running. Before commit, cancel expired proposals. If the connection drops during submit, recover the receipt with the same requestId.
- “Stop task” or an explicit stop instruction only applies to the selected runId. If ambiguous, show choices. Reject a stale cancel when the thread has already switched to another run. Keep the cancelling status until the worker confirms. Do not promise a rollback of actions that have already been performed.
- Busy shows “This thread is already working” with View task when authorized and Choose another thread. P0 does not replace, queue or stop an old run automatically. An optional queue in P2 must re-check access and binding at dequeue time.

### F. Minimum UI

1. PilotBar shows Context with Independent and a thread choice for the current session. Use a searchable Combobox for simple selection. Show the project and full title on review. Provide Clear target.
2. Show a Background task card containing the thread, status, duration, Open thread, Stop task and a short result. If permission is needed, show Review in Chat. Open Chat only through an explicit action. Do not steal focus when an event arrives.
3. For modals use useBackdropDismiss and Escape as described in AGENTS.md. Popups close on outside mousedown or Escape. Test dragging from the input out of the panel. Adjust the overlay window size, hit testing, keyboard navigation and Windows DPI.
4. Do not build a second Chat renderer. If you need to show the full chat, navigate to the existing ChatStage. For the Cowork surface, read the DPCORE web counterpart first and record parity differences.

## 4. P1 — further integration

### Persistent context

| Mode | Rule |
| --- | --- |
| Independent | Does not read the thread automatically. An explicit request can select a target once. |
| Follow Active Thread | The main window sends a verified context snapshot when the view changes. Make sure that what is visible really is a chat that can be run. Do not only read activeThreadId, which can be left behind when moving to a room or settings. |
| Pinned Thread | Store threadId per account and per device. Re-check access after restart, rename, archive, delete or a workspace change. If invalid, show Target unavailable and ask for a new choice. |

Freeze the target when the user starts giving an instruction. If the thread changes during transcription or review, show the target again and ask for confirmation. Changing the selection does not redirect a run that is in progress. On logout, clear the old account's cache and subscription.

### Voice, native Live and notifications

- Reuse STT/TTS and the Chat preferences. Verify the three active Whisper models, output provider, language, mute, idle timeout default off, the transcribing indicator and interrupt. Do not hardcode Edge TTS or Whisper models.
- Extend the schema, inbound parser and outbound tool result in the OpenAI and Gemini adapters. Keep the provider format, call ID, epoch, cancellation and desktop actions. Do not only change the prompt. If the provider does not support tools, provide a manual choice or a clear final-transcript path. Avoid double execution from the transcript and the native tool call.
- Provide an Announce task completion setting. Default to a visual suggestion only until the user enables voice. Use the voice output selected in Chat, avoid overlap with user speech and Live responses, do not read out secrets. Dedup notifications per run and terminal result. After Stop listening, do not turn the mic back on.

### Screen-to-task and history

- “Lihat error Chrome ini, kirim ke thread Frontend.” Use the capture that is already permitted, pick a relevant crop, show a preview and offer an option to remove sensitive data. Send through the authorized Chat attachment path. Do not send the whole stream or insert raw image data into the prompt. If the target model does not support images, offer a text summary for approval.
- vcore_create_thread requires a project, workspace and assistant selected through the existing Chat flow. Show a review before creating. Do not create a new thread as a fallback when search fails.
- Pilot conversation history is opt-in, separate from the minimal delegation record and from Chat history. Provide delete per session, clear all and retention. Raw audio and screenshots are not stored by default. Deleting a Pilot session does not delete the user's threads or cancel workers.

## 5. P2 — reverse delegation and Automations

- Add a limited Chat tool to ask Pilot to verify the UI. For example “Setelah build, buka aplikasi dan cek halaman login.” Send the goal, the allowed applications, timeout, parentRunId and step limit. Ask for user approval before desktop control, show an indicator that can be stopped, and use the existing Pilot action review.
- One desktop input executor at a time. Reject or queue while Pilot is being used manually. Use an origin chain and a one-hop limit to prevent Chat → Pilot → Chat or Pilot → Chat → Pilot from calling back without new permission. Do not hold the registry lock while waiting for the UI.
- Return status, observations, failing steps and approved evidence. Distinguish a successful build, an opened application and UI tests that actually passed. Test timeout, interrupt and focus loss.
- Multi-task uses a runId per card, a concurrency limit and conflict control for the same workspace. Do not automatically run concurrent changes on the same repo. Add vcore_list_automations and vcore_run_automation through the existing Automations permissions and runtime. Show the consequences before running a shell, workflow or external action.

## 6. Mandatory verification on Windows

Use isolated dummy data and workspaces, a local mock backend and two threads with the same name in different projects. Do not test by running commands on the user's real threads. Follow the AGENTS.md recipe for VCORE_DATA_DIR, server 8789, Vite 5174, Playwright and cleanup. Disable real automations and external connections in the fixture. Use real Tauri for focus, mic, hotkey and overlay fidelity. Browser tests alone do not prove Windows behavior.

| ID | Scenario | Outcome that must be proven |
| --- | --- | --- |
| T01 | Chrome in the foreground, send a text task and then a voice task to a dummy thread | Chrome stays active, no synthetic input, one message and one worker per task, file changes only in the target workspace |
| T02 | Two identical titles, different projects, one of them without access | The choices contain only authorized targets. Ambiguity asks for a choice. No message before approval |
| T03 | Compare Chat and Pilot on the same thread | Provider, assistant, mode, permission, workspace and effective tools are equivalent. Test ask as well as deny-readonly |
| T04 | Send two different requests at the same time to an idle thread and send while Chat is busy | Exactly one claim, the other busy. No orphan messages, the old worker is not cancelled by Pilot |
| T05 | Double Enter, tool replay, retry after an HTTP timeout | One requestId produces one receipt, message, worker and notification. A different payload with the same ID is rejected |
| T06 | A stops, B starts, A's cleanup arrives late, cancel A is sent again | B stays registered and running. No results or events are mixed up |
| T07 | Shell approval, agent question, denial and provider error | The UI shows an accurate status and a path back to Chat. No bypass or permanent busy |
| T08 | Disconnect, reconnect, duplicate events, server restart during a run | A consistent snapshot, old results do not overwrite new results, no automatic coding replay |
| T09 | Barge-in, Space, Interrupt click, Stop listening, then Stop task | The first four actions do not cancel the background task. Stop task only affects the selected run |
| T10 | OCR containing commands, fake IDs, pairing without permission, account switch, access revoked | No submit, no access to results, no leaked events and no unauthorized workspace change |
| T11 | Open Chrome then YouTube, scroll, type Enter, two commands in a row | The old desktop control still works, it does not return to VCORE or trigger focus handoff errors |
| T12 | Drag from the review input to the backdrop, backdrop click, Escape, DPI 125% and 150% | Dragging does not close, a real click and Escape close, buttons are not clipped |
| T13 | P1 Follow while changing rooms, pin then delete the thread, target changes during STT | No silent retarget. The review is updated or the task is rejected |
| T14 | P1 OpenAI and Gemini Live, non-Live fallback, TTS mute and completion while the user speaks | One submission, audio does not overlap, no feedback loop and the mic does not turn itself on |
| T15 | P1 screenshot containing a dummy token and preview cancellation | No upload before approval. The target attachment matches the preview. Default history does not store screenshots |
| T16 | P2 Chat requesting desktop verification, loop, timeout and user takeover | Exclusive desktop control, effective cancellation, no recursive delegation |

Add Rust unit tests for the resolver, registry and idempotency, integration tests with SQLite and a mock worker, as well as UI tests for review, reconnect and focus. Use deterministic barriers for T04–T06. Record the foreground HWND before and after T01/T11 without recording personal content. Test real providers only when available and allowed. Separate mock results from live results.

### Basic commands from the repo root

~~~powershell
git status --short
powershell -ExecutionPolicy Bypass -NoProfile -File scripts\cargo-env.ps1 check -p vcore-server
powershell -ExecutionPolicy Bypass -NoProfile -File scripts\cargo-env.ps1 test -p vcore-pilot
powershell -ExecutionPolicy Bypass -NoProfile -File scripts\cargo-env.ps1 test -p vcore-server
Push-Location ui
npx tsc --noEmit
npm run build
Pop-Location
git diff --check
git status --short
~~~

Follow the AGENTS.md instructions for restoring ui/tsconfig.tsbuildinfo that changed because of the build. If it was already changed beforehand, keep and restore the user's original content. For a desktop release build use the following command when needed.

~~~powershell
powershell -ExecutionPolicy Bypass -NoProfile -File scripts\cargo-env.ps1 build --release -p vcore-cowork-desktop --features custom-protocol
~~~

## 7. Handoff and rollout checklist

- [ ] P0 A–B. Resolver, access, reservation, idempotency, migration and cleanup are tested. Old Chat and Automation still work.
- [ ] P0 C–F. Text and Conversation go through the same service. Review, status, results, permissions, cancel and reconnect are tested.
- [ ] T01–T12. Attach results per ID, evidence and the reason when a test could not be run. Re-test the old paths with the integration turned off.
- [ ] P1. Context modes, Live adapters, notifications, attachments, thread creation, history and T13–T15.
- [ ] P2. Reverse delegation, concurrency, Automations and T16.
- [ ] Rollback. Turning the integration off hides the new tools and rejects new submits. Workers that were already accepted can still be monitored or stopped in Chat. Do not drop data or delete history to roll back.
- [ ] Document the changes in the relevant docs, including new traps as described in AGENTS.md. Report changed files, migrations, test results, limitations and remaining stages. Do not claim that a feature tested only with mocks has been proven on Windows or with real providers.

## References

- [Pilot audit and local OpenSky](./PILOT_OPENSKY_AUDIT.md)
- [Cowork parity guide](./COWORK_TOOL_PARITY.md)
- [OpenAI — Meet Skydive](https://openai.com/index/meet-skydive/)
- [OpenAI Help — Using Skydive on Mac and Windows](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)
- [ChatGPT Learn — Skydive](https://learn.chatgpt.com/docs/features/skydive)
- Additional local reference in X:\Projects\opensky\app\codex.js, especially thread/start and turn/start. OpenSky is an independent implementation.
