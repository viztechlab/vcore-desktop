# Native agent runs

Open **Settings > Agent** for new private chats. The scope picker selects global defaults or a project. The server stores each user's defaults in cowork_settings. At creation it applies global values, project changes and explicit thread choices in that order. The resulting snapshot belongs to the chat. Resetting project overrides affects future chats only. Composer execution and permission preferences stay on the device. Ask is the initial permission choice unless an existing preference or project setting applies. Direct remote folders default to Ask.

In **Context > Agent run**, Run shows status, reported usage, task instructions and recovery. History contains replay, handoff, comparison and usage by model for loaded runs. Git contains worktree creation and subagent review. Lab runs model benchmarks. Use the sidebar's Working filter to find active chats. Saved approvals can be revoked in Settings or per chat. Parallel tasks limits each native sibling task batch to 1-6 and does not limit an external agent's own scheduler.

To change only the current chat, open **Overrides > Run settings**, then save. Settings apply to the next native run in that chat. A backend with its own agent loop can impose independent limits.

## Steps and budgets

A step is one model response, potentially with multiple tool calls. Blank **Steps** means no fixed step limit. A limit of 1 requests a text answer without tools. A limit of 5 allows four tool-using responses followed by a final answer. A provider cannot force execution by returning a tool call on the final step.

Subagents inherit the step setting unless **Steps per subagent** is set. Nesting remains limited to two levels. Provider retries, compaction, goal rounds and parallel batch sizes retain their separate controls. Four consecutive identical tool batches with identical returned content cause a final summary request.

Tool calls, provider-reported input plus output tokens and elapsed seconds are shared between parent and child agents. Tool batches reserve their entire allowance before dispatch, including denied calls. Time and tokens are checked between steps. In-flight work, concurrent responses and the final summary can exceed a soft limit. Missing usage, compaction, provider-side processing and failed attempts can make token totals incomplete. Each invocation has a fresh budget, including automatic background continuations and subsequent goal rounds. A recorded stop prevents an automatic goal retry.

## Task context and review

Task notes persist in the thread. Include acceptance criteria and decisions that should survive a model change. Clear them when switching tasks. In a private local workspace the runner reads AGENTS.md, falling back to CLAUDE.md in each directory. It checks the root first and adds ancestor directories of path arguments on subsequent steps. It refreshes these files after changes, up to 24 nested directories and approximately 32 KiB. Nested rules can arrive after a first edit. Read files before changing them. Do not store secrets in instruction files.

Step replay reads the loaded messages and never re-executes a tool. Compare runs displays the last recorded totals for each run in the loaded history. A partial history can omit earlier runs. Active chats links to running chats and chats awaiting input. Review and hand off builds a selectable summary through the selected step, links to Git review and offers a fork at a completed message. Compare runs groups by the last recorded model. The verification count covers modified runs with a configured command. Results describe actual conversations, which can vary in difficulty.

## Additional restrictions

Use one rule per line. The first field is ask or deny, the second is an exact tool name or *, and the rest is an exact value or a prefix ending in *.

```text
ask edit src/*
deny write_file generated/*
deny run_command git push*
```

The matcher checks command, path, file_path, from, to, url and cwd fields. It folds case and normalizes slashes. Deny wins. These are extra filters on tool arguments. They cannot sandbox commands, parse patch bodies or cover equivalent actions through other tools. Use read-only mode when writes must be disabled. Subagents return a blocked result for calls that require approval. A parent can perform such a call with the normal permission prompt.

Expand **Saved tool approvals** to refresh the thread grants. Revoke an entry while the run is idle to remove it from subsequent runs. The current permission mode still applies, so an automatic mode may independently allow a tool. Thread settings can revoke a grant but cannot create one. Forking a conversation or changing its workspace key clears saved approvals and automatic verification attempts.

Private local write_file requires a read or successful write of an existing file in the current run. Reads store content hashes separately for each agent. Edit checks a recorded hash when available. Writes use a temporary file in the same directory and share the patch lock. External editors do not share this lock, so an external save at the instant of replacement can still race. Shell, remote and shared workspace writes follow separate paths.

## Verification

Enter a trusted foreground command such as npm test. The agent receives the command as an instruction under its normal permissions. A successful run_command with the exact command at the workspace root and exit code 0 marks the check as passed. A later successful file change by a file tool or subagent invalidates that result. Unverified work can prompt one extra reminder before the agent finishes. Shell edits and external changes can invalidate a check without being detected. Review the command output before accepting the result.

Leave **Automatic verification attempts** blank to keep verification model-directed. For interactive local Agent runs, setting 1-5 enables automatic execution. The first check counts toward the limit. For example, 2 allows the original check and one recheck after a repair. The command is inserted as a foreground tool call when the model finishes editing and returns a normal stop. It goes through the regular permission and budget checks. A final summary step cannot launch a command.

On a failed exit, the agent receives the output and an instruction to fix the problem within the original scope. A new file change is required to try again. A denied, detached or indeterminate check suspends further automatic attempts for the run. The model can still finish with an unresolved result. The limit applies to the exact configured run_command invocation, not every shell command. The Context panel shows attempts and check status. Automatic verification is off in a new worktree.

Optional automatic diagnostics add up to eight JS or TS findings to local write_file and edit results. They consume a tool call. The built-in service uses the ui/agent-language npm workspace. Run npm install in ui to install both compilers.

Other languages use operator-configured stdio servers. Set VCORE_LSP_PYTHON, VCORE_LSP_RUST, VCORE_LSP_GO, VCORE_LSP_C, VCORE_LSP_CPP, VCORE_LSP_CSHARP, VCORE_LSP_JSON, VCORE_LSP_YAML, VCORE_LSP_HTML or VCORE_LSP_CSS before launch. Each value is a JSON array containing an absolute executable and individual arguments, for example `["/opt/bin/pyright-langserver","--stdio"]`. Only configure trusted servers for trusted projects. They run locally and can invoke project tools. Each request starts a fresh process with a 25 second response timeout. Inputs use one-based positions. External responses use native LSP ranges.

## Restart and automation

**Retry interrupted first responses** is optional. A recent interrupted first inference with no dispatched tools can get one tool-free reply after restart. Only direct local prompts using a supported OpenAI, Anthropic, OpenAI-compatible or Ollama provider without fallback qualify. The server checks the selected provider, workspace, latest message, background inbox and active runs. Up to four tickets from the last hour are considered per startup. A retry may incur model charges. For a failed reply, **Review state and resume** sends a new request under the currently selected model and permissions. Inspect unknown command outcomes before approving further actions.

Optional automation events are agent.step.started, agent.tool.finished, agent.run.finished and agent.run.failed. These best-effort notifications apply to interactive local runs. Payloads contain identifiers, tool status and timings where available. They omit arguments and outputs. Matching enabled automations can perform actions. The events cannot veto tool execution.

## Git isolation

**Create worktree and open chat** creates a new branch under vcore/ and a checkout under the application data worktrees directory. It requires a private local repository root with an existing HEAD. Uncommitted changes stay in the original checkout. Review inherited task notes and verification commands in the new chat. The new chat does not inherit permission mode or previous approvals. The branch and checkout remain after deleting the chat. Use Git to review, merge or remove them when appropriate. Subagents share their parent checkout by default.

### Writable subagents

In Context, open Agent run > Overrides > Run settings, enable **Isolate writable subagents** and save before starting a run. Each new writable task, including a nested one, gets a detached checkout of the original repository's committed HEAD under the application data directory in agent-worktrees. Read-only tasks use their parent's working directory. A resumed task reuses its pending checkout. A missing or merged checkout requires a new task. A private local Git root is required. Isolation separates working files only. Git refs and objects are shared, and shell commands can still access files outside the checkout.

Open **Review subagents** after the run finishes. Refresh the list, select up to 12 pending checkouts and choose **Preview merge**. Review the combined patch before choosing **Apply reviewed changes**. The server rebuilds the patch from disk, checks the preview digest against the selected checkouts and current parent HEAD, and uses Git to apply the changes without staging or committing. Run verification again after applying. Existing checks predate the merge.

The preview compares the current files with each checkout's starting commit using a temporary Git index. It includes new non-ignored files and excludes .vcore and .skills. Empty checkouts must be deselected. Overlapping paths, local changes to affected files or a stale preview require another review. Review binary changes, links, submodules, non-UTF-8 patches and changes over 200 files or 1 MB manually. Worktrees remain on disk after application or chat deletion. Use git worktree list and inspect the checkout before removing it with git worktree remove. Deleting a chat also removes its review queue.

### Benchmark and cost

**Model benchmark** sends one identical prompt concurrently to 2-4 active direct API backends. Each call has a 90 second deadline and requests at most 1024 output tokens. The request contains no conversation history, tools or expected answer. An optional trimmed expected string is checked locally as a case-sensitive substring. A match alone does not measure correctness. Results are temporary. Calls may be billed even when a provider times out.

**Model rates** saves USD prices per million tokens for this chat, keyed by backend and model. Enter both input and output rates. Zero is a valid price. Missing cache prices use the input rate. A changed model needs new rates. The recorded estimate covers reported native response rounds including subagents. It excludes ancillary services, compaction, failed retries and provider-specific fees. Missing usage or pricing makes the total unavailable. Each recorded step contains cumulative usage for its run. Use the last snapshot per run to avoid counting earlier steps twice. A run interrupted during a task may omit usage since the last snapshot. Compare runs shows the subtotal for priced snapshots and the number of runs covered. Benchmark costs appear separately in the results.

## Antigravity CLI

The first turn after switching providers can include replayed tool outputs. On Windows even a short new message can exceed the CreateProcessW command line limit (error 206). Use the [official headless protocol](https://antigravity.google/docs/cli/headless/) with stream-json input and output. Write one JSON user event to stdin, close the pipe and drain both output streams concurrently. Keep prompts out of argv. Auto uses the CLI's auto mode. Only an explicit Allow all requests unconditional tool approval. Plan and sandbox flags do not establish an OS-level read-only boundary.

Keep Antigravity in control of its own tools and authentication. The [Google FAQ](https://antigravity.google/docs/faq/) permits supported CLI wrappers and delegated agent tasks. Do not expose individual entitlements to other users, export credentials or use the CLI as a raw inference proxy.

### Live activity and remote execution

For a private chat using the Antigravity provider, open the turn activity in ChatStage. The location shows Local, Windows or SSH and the workspace name when remote. Expand a step to inspect its parameters, output, error, subagents and reported usage. Time and token counts appear when the CLI supplies them. A fragment diff compares only the reported replacement strings. Full diffs require a reported patch or a confirmed new file. An agent may run a shell command without supplying any diff. A child session shows its reported role and conversation ID. Its internal steps are only available if exposed by AGY.

Native steps are observations. Never feed them through VCORE tool dispatch or replay them as model tool calls. The timeline merges ACTIVE and DONE updates by message and step index. Per-step usage is informational. Only the final result contributes to billing. The first 512 steps are recorded with bounded previews. Treat the chat database like a terminal transcript because arguments and output may contain private data.

Install and sign in to the official CLI on the target under the account that runs SSH or the Windows agent. The direct remote folder decides execution and conversation scope. A remote error must not retry the task locally. Linked peers, guest runs and team channels cannot start a native AGY turn. Choose an API model for VCORE compaction. AGY maintains its own conversation.

- Linux requires SSH, Python 3 and agy on PATH or under ~/.local/bin or ~/.agy/bin. The supervisor holds the SSH input open while delivering EOF to AGY. Closing the transport signals cancellation.
- Windows requires the authenticated HTTPS agent with streaming exec, PowerShell and write access to the selected folder. Exec has no stdin. A random .vcore-agy-*.ndjson file temporarily holds the turn, including any replayed history. The helper removes it before launching the CLI. A second cleanup request runs on drop. Use trusted folders only. If interrupted during upload, check for a leftover file. The Windows agent caps a run at 30 minutes.
- Stop closes the local stream. Check the remote machine after a network interruption before starting a replacement job. A disconnect cannot guarantee that all external effects stopped.

### Choose an Antigravity mode

In a private local or direct remote thread, open Context > Agent run. The selection is stored per thread as cliMode and applies to built-in CLI agent providers. Existing chats with no mode keep Native. New private chats store cliMode as group. Settings > AI Backends > Manage group & models sets the execution default (`cli_default_mode`) for each CLI agent group. VCORE MCP is the fallback for groups without a mode and standalone models. Resolve the group from the active backend on each turn. Manual choices persist until the user selects Group default. Only show this control in Context when the composer selects a built-in CLI agent.

| Mode | Local project | Remote project |
| --- | --- | --- |
| Native | Local AGY and native tools | Target AGY and native tools |
| VCORE MCP | Local AGY in a scratch folder with local VCORE tools | Local AGY in a scratch folder with remote VCORE tools |
| Hybrid | Local AGY in the project with native and local VCORE tools | Local AGY in a scratch folder with native web and planning assistance and remote VCORE project tools |

Both MCP modes offer list_files, read_file, write_file, edit, git_status, git_diff, git_log and run_command. The local bridge shares VCORE file versions so a stale overwrite can be rejected. Read-only, recovery and final steps disable Hybrid native approvals. MCP permissions apply to bridge calls. Hybrid requests one-time confirmation for supported native permission requests even in Allow all. Remote Hybrid declines native file and shell permission requests. AGY may perform actions without requesting client approval. Native activity and usage are visible only when reported. Do not treat MCP mode, a temporary directory or the sandbox flag as a guarantee of operating system isolation.

For a remote project:

- Native runs AGY on the target. Open remote terminal > Antigravity setup and check the host name. Check status prints the version and login state. Install AGY runs Google's installer only if the CLI is missing. SSH needs Bash and curl. Windows uses PowerShell through the HTTPS agent. Sign in starts agy login --no-browser. Approve the link in your browser and enter any code only at the remote terminal prompt. Do not share the terminal or paste codes into chat. Each action opens a fresh tab. Never resend setup input on reconnect or on repeated terminal ready events.
- VCORE MCP or Hybrid uses the local CLI and local sign-in. The remote machine only needs its normal VCORE workspace connection. Remote content and tool results are sent to the local agent. Use this mode only when that access is appropriate. Commands run with the remote account's rights and can reach outside the project.

Both MCP modes start agy acp --sandbox for each turn. Register vcore_local or vcore_remote through session/new with a per-turn bearer token on loopback. Wait for tools/list before sending the conversation. Do not rely on a scratch mcp_config.json being loaded or change the user's global MCP configuration. A new session replays conversation history. The timeline shows bridge calls and reported ACP tool updates. File and Git reads, writes, edits and commands use the existing remote workspace transport and chat permissions. Recheck the binding after approval. A failed bridge must never trigger a local project retry.

### Additional built-in CLI agents

The same Native, VCORE MCP and Hybrid modes are available for other local coding CLI providers in Settings > AI Backends:

- **Claude Code (`claude_code`)**: Native uses `claude -p --input-format stream-json --output-format stream-json --verbose`. VCORE MCP passes an ephemeral `--mcp-config` with `--strict-mcp-config` and `--disallowedTools`. Hybrid gates native tool requests through `--permission-prompt-tool` on the loopback MCP bridge.
- **OpenAI Codex CLI (`codex_cli`)**: Native uses `codex exec --json --skip-git-repo-check -`. VCORE MCP and Hybrid use `codex-acp` when installed, or pass ephemeral `-c mcp_servers.<server>` overrides to `codex exec`.
- **ACP-native CLIs**: **GitHub Copilot CLI (`copilot_cli`)**, **Gemini CLI (`gemini_cli`)**, **OpenCode ACP (`opencode_acp`)**, **Cursor CLI (`cursor_cli`)**, **Kiro CLI (`kiro_cli`)**, **Qwen Code CLI (`qwen_code`)**, and **Cline CLI (`cline_cli`)** run over the generic ACP client (`crates/vcore-llm/src/acp_client.rs`). When an ACP agent does not advertise `mcpCapabilities.http`, VCORE automatically bridges through an ephemeral stdio-to-HTTP MCP shim in the turn's scratch directory.

For remote workspaces, non-Antigravity CLI agents run locally in VCORE MCP or Hybrid mode using `vcore_remote` tools, so no remote CLI installation is required. Group default execution modes (`mcp`, `native`, `hybrid`) apply to all built-in CLI agent groups.

### CLI session resume, ACP pooling and cache efficiency

- **Watermark session resume (`cli-sessions.json`)**: Antigravity Native (`--conversation`), Claude Code (`--resume`), Codex CLI (`codex exec resume`), and Gemini CLI (`--resume`) persist their session ID alongside a message-count and fingerprint watermark. Consecutive turns send only the newest user message to keep upstream prompt caches warm. Switching to another provider mid-thread and returning sends only the missed delta turns instead of replaying from turn 1. Switching models within the same CLI passes the new model on resume.
- **Persistent ACP session pool**: VCORE MCP and Hybrid turns for Antigravity and all ACP-native CLIs reuse a warm pooled ACP process keyed by `(thread, provider, mode, workspace, writable)` with a 10-minute idle auto-reaper. Each turn binds its per-turn MCP bridge behind a loopback proxy that returns `403 Forbidden` between turns. Changing models mid-thread invokes `session/set_model` on the live session without respawning or replaying history.
- **Bounded cold replay**: Whenever a cold start is required (after idle sleep, mode switch, workspace change, or history fork), replay is capped at 48,000 characters with old tool outputs trimmed while always preserving the latest user prompt verbatim.

## Regression checks

Run from the repository root in PowerShell.

```powershell
powershell -ExecutionPolicy Bypass -NoProfile -File scripts\cargo-env.ps1 test -p vcore-tools -p vcore-agent -p vcore-server --lib -- --include-ignored --skip browser_session --skip live_search --skip edge_tts::tests::live
Set-Location ui
node scripts/run-controls.test.mjs
```

Worktree tests clone the local repository into a temporary folder. Keep a complete parent checkout for the merge test. Restoring only Cargo.toml into a no-checkout clone omits .gitattributes, so Git on Windows can apply the patch with different line endings from the child checkout. The UI test uses headless Chrome with a simulated conversation. Set VCORE_TEST_BROWSER to msedge to run it with Edge.
