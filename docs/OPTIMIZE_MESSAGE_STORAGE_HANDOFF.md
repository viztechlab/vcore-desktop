# Handoff - Optimize message storage and prompt payload in VCORE Desktop

Date: 2027-01-01
Repo: X:/Projects/VCORE-DESKTOP (Rust server + React UI)
Author of handoff: previous agent (measured with the real local DB and compared with X:/Projects/opencode v2.7.0)

## Goal

Reduce database size and duplicated per-step data written for every assistant message, without changing model behavior, replay, or UI features. Keep the work safe for applied migrations (never edit applied SQL migration bodies).

## Current facts (measured 2027-01-01 on %LOCALAPPDATA%/VCORE/CoworkDesktop/data/cowork.db, ~144 MB)

| Item | Size | Notes |
|---|---|---|
| cowork_messages rows | 783 | `content` total 211 KB, max 95 KB |
| metadata_json total | ~1.12 MB (703 non-null rows) | per row JSON string |
| metadata_json.thinking | 845 KB across 416 rows (75.3% of metadata) | full reasoning text stored as a JSON string |
| metadata_json.harness | 166 KB across 448 rows (14.8%) | runId, step, steps, stop, instructions, modified, verified, check, automaticCheck, verification, usage{calls,tokens,seconds,cost{usd,lines[]}}, plus stepStartedAt/stepCompletedAt/toolDurationMs/ttftMs at the parent level |
| metadata_json.harness.usage.cost | ~22 KB | cost.lines[] has one object per backend+model (id, model, input, output, cacheRead, cacheWrite, usd) |
| tool_calls_json | 3.88 MB across 610 rows (max 63 KB) | largest column by far; includes tool args/results, subagent records, AGY records |
| usage_json | ~70 KB | usage stats per message |

Key measured sample: a 16.5 KB metadata row = 16.3 KB thinking + 307 B harness + timing fields.
So the biggest metadata bloat is `thinking`, not `harness`.

## Facts about behavior (do not break)

- Model context does NOT include metadata_json/harness/usage/cost. Only `content`, `tool_calls_json` (via replay_persisted_tool_calls in loop_runner.rs), and `thinking_blocks` (always None on replay today) are sent to providers. `metadata_json` is read only for: teamPeer detection, `kind: background_process`, compaction checkpoints, and background wake bookkeeping.
- `thinking` in metadata_json is used by the UI: ChatStage.tsx `wm.metadataJson?.thinking` for MessageThinking / TurnWorkFold thought rows, `metadataJson.thinking` typed in ui/src/lib/api.ts MessageDto.
- `harness` fields consumed by UI: RunControls.tsx (steps, usage, verification, check, stop, stepStartedAt, stepCompletedAt, toolDurationMs, ttftMs, instructions, verified, modified, automaticCheck), run-review.ts (compareModels, reviewRun, traceOf), SessionContextPanel.tsx rendering.
- `usage_json` column exists and is already written on every assistant message in loop_runner.rs `UPDATE cowork_messages SET ... usage_json = ?` (line ~1522) with JSON of UsageStats; it is parsed again in server DTO (lib.rs ~1796) and is much smaller than the cost blob.
- Provider-side request uses LlmRequest/ChatMessage built in loop_runner.rs; system prompt injects taskBrief and verification prompt intentionally. Do not remove those.
- Cost metadata is used by RunControls "Estimated run cost", AgentLab cost/rates display, and benchmarks; dropping or changing shape must update ui/src/lib/run-review.ts and ui/src/components/RunControls.tsx (and tests ui/scripts/run-controls.test.mjs).

## Where code lives

- Write path: crates/vcore-agent/src/loop_runner.rs
  - `build_meta` closure at ~line 1459 builds metadata_json: inserts `thinking`, `model`, `provider`, `waitState`/`waitSessionId`, `resumeReason`, `harness` (runId/step/steps/stop/instructions/modified/verified/check/automaticCheck/verification/usage/cost), stepStartedAt, stepCompletedAt, toolDurationMs, ttftMs.
  - `meta_json = Some(build_meta(...))` at ~1515 and `final_meta = build_meta(...)` at ~2605; UPDATE at ~1522 and ~2611.
  - `policy.account(&used_backend_id, &used_model_id, latest_usage.as_ref())` at ~1417.
- Cost/usage meter: crates/vcore-agent/src/harness.rs (`RunPolicy::account`, `counters` includes `cost`), crates/vcore-agent/src/meter.rs (`Meter`, `estimate`, `valid_rates`), tests in loop_runner.rs/compaction.rs assert `harness.usage.cost.usd` values (e.g. 0.00004).
- Read path (server): crates/vcore-server/src/lib.rs message list DTO ~1768-1799; `parse_tool_calls_for_ui` removes `modelOutput` from tool calls (could be extended for trimming metadata for UI/DB).
- Replay path: crates/vcore-agent/src/loop_runner.rs `load_history` ~2620-2815 (reads metadata_json but only for team/background/checkpoint detection; thinking_blocks None).
- Migrations: crates/vcore-db/migrations (latest 0045_agent_worktrees.sql). NEVER edit an applied migration file; add a new numbered migration (check next free number).
- UI consumers: ui/src/components/ChatStage.tsx ~3011 (metadataJson?.thinking), ui/src/components/RunControls.tsx (harness trace + cost), ui/src/lib/run-review.ts (RunTrace type, compareModels, reviewRun), ui/src/lib/api.ts (MessageDto.metadataJson fields), ui/src/components/SessionContextPanel.tsx renders RunControls at Raw messages boundary.
- AGENT_HARNESS.md documents harness behavior; update it if semantics change.

## Suggested optimization directions (pick and validate)

1. Largest win: `thinking` (845 KB, 75% of metadata). Options:
   - Move thinking out of JSON string into its own column or a separate table (thinking text is plain text; avoid JSON escaping overhead), or compress it (e.g. zstd/gzip blob column) and decompress on API read. UI expects `metadataJson.thinking` string in MessageDto; server can hydrate it on read from the new column/table so UI stays unchanged.
   - Alternatively cap/truncate stored thinking for extremely long rows (check UI needs full text; MessageThinking shows full thought).
   - Check that `acc_thinking` is not stored twice (metadata_json.thinking vs tool_calls_json or thinking_blocks). Verify before deduping.
2. `tool_calls_json` (3.88 MB, biggest overall): consider normalizing to a child table, stripping repeated fields (arguments + args duplicate, modelOutput removal for UI only - `parse_tool_calls_for_ui` strips modelOutput at read but raw row still has it), or trimming verbose tool result previews. Must keep `replay_persisted_tool_calls` working for cross-turn memory and compaction tests.
3. `harness` (166 KB): slim per-step keys:
   - `usage` duplicates info already in `usage_json`; consider keeping only `calls/seconds/cost` in harness and reading token counts from usage_json, or store cost in a numeric column/child table.
   - `cost.lines` grows with number of models (128 max rates) and repeats every step; could store per-run aggregate on the run's final step or in a separate table keyed by runId, keeping per-step usd only.
   - Keep fields used by UI/run-review: step, steps, stop, instructions, modified, verified, check, automaticCheck, verification, stepStartedAt, stepCompletedAt, toolDurationMs, ttftMs, instructions sources.
   - Do not drop `waitState`/`waitSessionId` (background/ask flow) or `resumeReason`.
4. Any schema change: add a NEW migration (SQLite ALTER/TABLE CREATE), backfill old rows in a migration or lazily on read/update, and keep old rows readable (deserialize with defaults). Remember sqlx migration checksum rules: never modify applied files.
5. Regression checks to run after changes:
   - Rust: `powershell -ExecutionPolicy Bypass -NoProfile -File scripts\cargo-env.ps1 check -p vcore-server` (or `cargo-env.ps1 test -p vcore-agent`/`-p vcore-server` targeted tests), especially loop_runner/compaction/harness tests and ui/scripts/run-controls.test.mjs (needs node; UI test uses headless Chrome optionally VCORE_TEST_BROWSER=msedge).
   - UI: `cd ui; npx tsc -b; npx oxlint src; npm run build` (via powershell -ExecutionPolicy Bypass on Windows; restore ui/tsconfig.tsbuildinfo if tracked).
   - Encoding gate: `python scripts/check-encoding.py` (known pre-existing CRLF issues in unrelated files; ensure new/edited files are UTF-8 LF, no curly dashes; never modify applied migration bodies for encoding fixes).
6. Constraints:
   - No user-visible model behavior change; prompt/history sent to LLM must remain equivalent (same content, same tool replay).
   - Keep UI functional: MessageDto.metadataJson.thinking, harness trace fields, cost display; if shape changes, update ui/src/lib/run-review.ts + RunControls.tsx + api.ts types.
   - Do not touch unrelated features; work tree currently has unrelated in-progress changes (git status shows many modified files incl. crates/vcore-llm, vcore-remote, AgyStep, preferences/ui-state/theme.css). Commit only your scope, or ask the user.
   - This handoff is for a new agent: check `git status` first; there are uncommitted edits from the previous session.

## Reference: opencode (X:/Projects/opencode v2.7.0) storage for comparison

- `packages/core/src/database/migration/20260510033149_session_usage.ts`: adds numeric columns to `session` (`cost real`, `tokens_input/output/reasoning/cache_read/cache_write integer`) and backfills from `message.data` JSON.
- `packages/core/src/session/projector.ts` (`applyUsage` ~line 97, `case SessionEvent.UsageRecorded.type` ~1157, `Step.Ended` ~1230): adds usage values into session row on each step instead of storing breakdown repeatedly.
- Message/parts are rows in `session_message` and `session_part` with `data` text JSON per row; `session/stats.ts` extracts `tokens.*`/`cost` from message data for stats. No per-message harness blob like VCORE's `harness` with cost.lines.
- Takeaway: opencode keeps aggregate usage numeric per session + per-part JSON, while VCORE stores full trace JSON per assistant message. VCORE's harness metadata is analytics-only and not sent to the model.
