use crate::catalog::{ToolContext, ToolMetadata, ToolTier};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tokio::time::{sleep, Instant};
use vcore_terminal::pty::PtySession;

pub fn handles(name: &str) -> bool {
    matches!(
        name,
        "run_task"
            | "terminal_run"
            | "run_command"
            | "terminal_read"
            | "terminal"
            | "process_list"
            | "process_kill"
    )
}

pub fn definitions() -> Vec<ToolMetadata> {
    let tool = |name: &str, tier, read_only, desc: &str, props: Value, required: &[&str]| ToolMetadata {
        name: name.into(),
        category: "terminal".into(),
        tier,
        read_only,
        description: desc.into(),
        parameters: json!({"type":"object","properties":props,"required":required}),
    };
    let string = json!({"type":"string"});
    let number = json!({"type":"integer"});
    let summary = json!({"type":"string","description":"Optional brief 2-5 word summary of this command for live status display (e.g. 'Typecheck and build UI', 'Check git status')."});
    let run = json!({"command":string,"summary":summary,"cwd":string,"shell":string,"sessionId":string,"timeoutMs":number,"background":{"type":"boolean"}});
    vec![
        tool("run_task",ToolTier::Core,false,"List or launch a .vcore or .vscode workspace task in the shared terminal the user watches (VS Code isBackground tasks return immediately but stay in the panel). Pass detach:true for a tracked chat background job instead (chat strip only, notified on exit, stop with process_kill).",json!({"action":{"type":"string","enum":["list","run"]},"query":string,"label":string,"source":string,"shell":string,"detach":{"type":"boolean"},"inputs":{"type":"object","additionalProperties":{"type":"string"}}}),&["action"]),
        tool("terminal_run",ToolTier::Core,false,"Run a one-shot shell command in the workspace without cluttering the user's Terminal panel (auto-cleaned from memory on exit). Foreground waits up to timeoutMs (default 120s, max 600s) and returns output; a timed-out or Ctrl+B detached command keeps running in the background. background:true returns immediately and any positive timeoutMs then stops the process (default unlimited). Completion automatically resumes you on exit, even after a final answer (do NOT poll). Use `terminal` instead when the user should watch interactively or to take over an existing terminal tab.",run.clone(),&["command"]),
        tool("terminal_read",ToolTier::Core,true,"List this thread's interactive terminals and background jobs, or read new output by sessionId. since:0 for tail. waitMs up to 30000 waits for a live command; no need to poll a tracked background job (it reports on exit).",json!({"sessionId":string,"since":number,"maxChars":number,"waitMs":number}),&[]),
        tool("terminal",ToolTier::Core,false,"Control shared, persistent interactive PTYs in the user's Terminal panel. Use this when the user wants to watch live, for interactive prompts/REPLs, or to take over a terminal tab the user is already working in (`list` -> `type`/`run` with its `sessionId`). For ordinary one-shot commands, prefer `run_command` instead. Actions: create, list, focus, release, run, type, read, interrupt (Ctrl+C), background, stop, close.",json!({
            "action":{"type":"string","enum":["create","list","focus","release","run","type","read","interrupt","background","stop","close"]},
            "sessionId":string,"data":string,"enter":{"type":"boolean"},"command":string,"shell":string,"cwd":string,"waitMs":number,"since":number,"timeoutMs":number,"background":{"type":"boolean"}
        }),&["action"]),
        tool("run_command",ToolTier::Core,false,"Default one-shot command runner (auto-cleaned on exit, does not add tabs to the Terminal panel). Foreground waits up to timeoutMs (default 120s, max 600s); background:true returns immediately and any positive timeoutMs then stops the process (default unlimited). Completion automatically resumes you on exit, even after a final answer (do NOT poll). Use `terminal` only for interactive/shared PTY tabs.",run,&["command"]),
        tool("process_list",ToolTier::Core,true,"List this thread's tracked background jobs with a short log tail. Background jobs report their exit automatically, so read this only when you need the current output, not to wait.",json!({}),&[]),
        tool("process_kill",ToolTier::Core,false,"Stop a tracked background job by session id. Killed by you = no completion report and no wake.",json!({"id":string}),&["id"])
    ]
}

fn notify_bg(ctx: &ToolContext, id: &str, event: &str) {
    if let Some(cb) = &ctx.on_background {
        cb(id.to_string(), event.to_string());
    }
}

// Dropping a foreground wait on agent Stop must not orphan the command or
// leak its one-shot session in TerminalManager. Detached / wait-released jobs
// and user-owned interactive sessions have independent lifetimes.
struct Foreground {
    session: Arc<PtySession>,
    manager: Arc<vcore_terminal::TerminalManager>,
    sid: String,
}
impl Drop for Foreground {
    fn drop(&mut self) {
        let info = self.session.snapshot();
        if !info.background && !self.session.wait_released() {
            if !info.exited {
                self.session.terminate();
                if info.command_run {
                    let manager = self.manager.clone();
                    let sid = self.sid.clone();
                    if let Ok(handle) = tokio::runtime::Handle::try_current() {
                        handle.spawn(async move {
                            let _ = manager.kill_session(&sid).await;
                        });
                    }
                }
            }
        }
    }
}

/// Keep at most `MAX_RECENT_EXITED_ONESHOTS` exited one-shot `command_run`
/// sessions per thread so immediate follow-up `terminal_read(sessionId)` calls
/// still work while 100+ `run_command` calls never accumulate memory/sessions.
async fn prune_exited_oneshots(
    manager: &vcore_terminal::TerminalManager,
    thread_id: &str,
    keep_id: Option<&str>,
) {
    const MAX_RECENT_EXITED_ONESHOTS: usize = 2;
    let mut exited: Vec<vcore_terminal::TerminalSessionInfo> = manager
        .list_sessions()
        .await
        .into_iter()
        .filter(|s| {
            s.thread_id.as_deref() == Some(thread_id)
                && s.command_run
                && !s.background
                && s.exited
                && keep_id != Some(s.id.as_str())
        })
        .collect();
    if exited.len() <= MAX_RECENT_EXITED_ONESHOTS {
        return;
    }
    exited.sort_by(|a, b| a.created_at.cmp(&b.created_at));
    let drop_count = exited.len().saturating_sub(MAX_RECENT_EXITED_ONESHOTS);
    for old in exited.into_iter().take(drop_count) {
        let _ = manager.kill_session(&old.id).await;
    }
}

pub async fn execute(name: &str, a: &Value, ctx: &ToolContext) -> Result<Value> {
    let text = |k: &str| a[k].as_str().unwrap_or("");
    let num = |k: &str| a[k].as_u64().or_else(|| text(k).parse().ok());
    let flag = |k: &str| a[k] == true || text(k) == "true";
    if name == "run_task" {
        let root = &ctx.workspace_root;
        let discovered = vcore_terminal::discover_tasks(root)?;
        if text("action") == "list" {
            let q = text("query").to_lowercase();
            let tasks: Vec<_> = discovered
                .tasks
                .iter()
                .filter(|t| t.label.to_lowercase().contains(&q))
                .take(60)
                .collect();
            return Ok(json!({"tasks":tasks,"inputs":discovered.inputs}));
        }
        ensure!(text("action") == "run", "Expected list or run");
        let task = discovered
            .tasks
            .iter()
            .find(|t| t.label == text("label") && (text("source").is_empty() || t.source == text("source")))
            .context("Unknown task")?;
        let inputs = serde_json::from_value(a.get("inputs").cloned().unwrap_or(json!({})))?;
        let command = vcore_terminal::resolve_task_command(task, root, &inputs);
        ensure!(
            !command.contains("${input:") && !command.trim().is_empty(),
            "Missing task input or command"
        );
        let cwd = vcore_terminal::tasks::resolve_task_cwd(task, root, &inputs)?;
        // Cowork web parity: a chat `run_task` runs in the SHARED terminal
        // panel the user watches (`isBackground` only means non-blocking
        // there). `detach:true` is the tracked chat-background path.
        let detached = flag("detach");
        let s = ctx
            .terminals
            .create_session(
                cwd,
                a["shell"].as_str(),
                120,
                32,
                Some(&command),
                Some(task.label.clone()),
                Some(ctx.thread_id.clone()),
                if detached { true } else { task.is_background },
                if detached { "chat_background" } else { "panel" },
            )
            .await?;
        let sid = s.snapshot().id;
        notify_bg(ctx, &sid, "started");
        if detached {
            notify_bg(ctx, &sid, "track");
        }
        if !detached {
            s.set_focused_by_agent(true);
        }
        return Ok(json!(s.snapshot()));
    }
    let id = if name == "process_kill" {
        text("id")
    } else {
        text("sessionId")
    };
    let action = match name {
        "terminal_read" if id.is_empty() => "list",
        "terminal_read" => "read",
        "terminal" => text("action"),
        "process_list" => "list",
        "process_kill" => "stop",
        "run_command" | "terminal_run" => "run",
        _ => anyhow::bail!("Unknown terminal tool"),
    };
    let manager = &ctx.terminals;
    let owned = |s: &vcore_terminal::TerminalSessionInfo| s.thread_id.as_deref() == Some(ctx.thread_id.as_str());
    if action == "list" {
        let mut rows = vec![];
        for s in manager
            .list_sessions()
            .await
            .into_iter()
            .rev()
            .filter(owned)
            .filter(|s| name != "process_list" || s.background)
        {
            let mut item = json!({"sessionId":s.id,"title":s.title,"shell":s.shell,"running":!s.exited,"interactive":!s.command_run,"exitCode":s.exit_code,"background":s.background,"origin":s.origin});
            if name == "process_list" {
                if let Some(session) = manager.get(&s.id).await {
                    item["tail"] = session.read_output(Some(0), 240, false)["output"].clone();
                    if s.exited { notify_bg(ctx, &s.id, "consumed"); }
                }
            }
            rows.push(item);
        }
        let empty = rows.is_empty();
        let mut out = json!({ "sessions": rows });
        if empty {
            out["hint"] = json!(if ctx.mode == "ask" || ctx.mode == "plan" {
                format!(
                    "No terminal sessions exist in this thread. {} mode is read-only: terminal_run is disabled; switch Execution Mode to Agent to run commands. terminal_read only reads existing sessions.",
                    if ctx.mode == "ask" { "Ask" } else { "Plan" }
                )
            } else {
                "No terminal sessions exist in this thread yet. Start a command with terminal_run (or background:true) when you need one; do not call terminal_read with guessed sessionIds.".to_string()
            });
        }
        return Ok(out);
    }
    let command = text("command");
    if action == "run" {
        ensure!(!command.trim().is_empty(), "command required");
    }
    let wait = num("waitMs")
        .unwrap_or(if action == "read" { 0 } else { 450 })
        .min(30000);
    let limit = num("maxChars").unwrap_or(4000).clamp(128, 12000) as usize;
    if action == "create" || (action == "run" && id.is_empty()) {
        let root = ctx.workspace_root.canonicalize()?;
        let cwd = root.join(text("cwd")).canonicalize()?;
        ensure!(cwd.starts_with(&root), "cwd outside workspace");
        let bg = flag("background") && action == "run";
        let script = (action == "run").then_some(command);
        let shell = a["shell"].as_str();
        let s = manager
            .create_session(
                cwd,
                shell,
                120,
                32,
                script,
                script.map(|cmd| {
                    format!(
                        "Agent · {}",
                        cmd.split_whitespace()
                            .next()
                            .unwrap_or("")
                            .chars()
                            .take(32)
                            .collect::<String>()
                    )
                }),
                Some(ctx.thread_id.clone()),
                bg,
                // Cowork web parity: `terminal create` is a shared panel
                // shell; `run_command`/`terminal_run` foreground are chat
                // one-shots (hidden from the panel); `background:true` is a
                // detached chat job (chat strip only, never a panel tab).
                if action == "create" {
                    "panel"
                } else if bg {
                    "chat_background"
                } else {
                    "chat"
                },
            )
            .await?;
        let sid = s.snapshot().id;
        notify_bg(ctx, &sid, "started");
        if action == "create" {
            s.set_focused_by_agent(true);
            return Ok(json!(s.snapshot()));
        }
        if let Some(notify) = &ctx.on_terminal {
            notify(s.snapshot().id);
        }
        if bg {
            if let Some(ms) = num("timeoutMs").filter(|&ms| ms > 0) {
                s.arm_timeout(Duration::from_millis(ms));
            }
            notify_bg(ctx, &sid, "track");
            let output = s.read_output(None, limit, true);
            if output["running"] == false { notify_bg(ctx, &sid, "consumed"); }
            return Ok(output);
        }
        let _guard = Foreground {
            session: s.clone(),
            manager: manager.clone(),
            sid: sid.clone(),
        };
        let deadline =
            Instant::now() + Duration::from_millis(num("timeoutMs").filter(|&ms| ms > 0).unwrap_or(120_000).min(600_000));
        loop {
            let info = s.snapshot();
            if info.exited || info.background || s.wait_released() {
                break;
            }
            if Instant::now() >= deadline {
                let _ = s.detach();
                break;
            }
            sleep(Duration::from_millis(60)).await;
        }
        let final_info = s.snapshot();
        if final_info.background && !final_info.exited {
            // Timed out (or the user moved it via Ctrl+B): it is now a tracked
            // background job and the thread is notified when it exits.
            notify_bg(ctx, &sid, "track");
        }
        let output = s.read_output(None, limit, true);
        if output["running"] == false {
            notify_bg(ctx, &sid, "consumed");
            // Prune older exited one-shot sessions for this thread so 100+
            // `run_command` calls never accumulate memory or ConPTY sessions,
            // while keeping the just-finished session readable for immediate
            // follow-up `terminal_read(sessionId)` checks.
            if final_info.command_run && !final_info.background {
                prune_exited_oneshots(manager, &ctx.thread_id, Some(&sid)).await;
            }
        }
        return Ok(output);
    }
    let s = match manager.get(id).await.filter(|s| owned(&s.snapshot())) {
        Some(s) => s,
        None => {
            let mut ids: Vec<String> = manager
                .list_sessions()
                .await
                .into_iter()
                .filter(owned)
                .map(|s| s.id)
                .collect();
            ids.reverse();
            let detail = if ids.is_empty() {
                "No terminal sessions exist in this thread. terminal_read/terminal only read EXISTING sessions; start a command with terminal_run (Agent mode) or wait for the user to open one.".to_string()
            } else {
                format!(
                    "Unknown sessionId '{}'. Active sessions in this thread: {}.",
                    id,
                    ids.join(", ")
                )
            };
            let mode_note = if ctx.mode == "ask" || ctx.mode == "plan" {
                format!(
                    " {} mode is read-only: terminal_run is disabled; switch Execution Mode to Agent to run commands.",
                    if ctx.mode == "ask" { "Ask" } else { "Plan" }
                )
            } else {
                String::new()
            };
            anyhow::bail!("{detail}{mode_note}");
        }
    };
    let info = s.snapshot();
    if name == "process_kill" {
        ensure!(info.background, "Not a background session");
    }
    let mut since = num("since");
    match action {
        "focus" | "release" => return Ok(json!(manager.focus_session(id, action == "focus").await?)),
        "close" => {
            notify_bg(ctx, id, "assistant_stop");
            manager.kill_session(id).await?;
            return Ok(json!({"closed":true}));
        }
        "stop" => {
            notify_bg(ctx, id, "assistant_stop");
            s.terminate();
            return Ok(json!({"stopRequested":true,"sessionId":id}));
        }
        "background" => {
            let detached = s.detach()?;
            notify_bg(ctx, id, "track");
            return Ok(json!(detached));
        }
        "read" => {}
        "type" | "run" | "interrupt" => {
            ensure!(!info.exited, "Session exited");
            if action == "run" {
                ensure!(
                    !info.command_run && !flag("background"),
                    "Omit sessionId for a new command; use type for interactive input"
                );
            }
            let mut data = match action {
                "run" => command,
                "interrupt" => "\x03",
                _ => text("data"),
            }
            .to_string();
            if action == "run" || flag("enter") {
                data.push('\r');
            }
            ensure!(!data.is_empty() && data.len() <= 16384, "Input must be 1..16384 bytes");
            since = Some(s.offset());
            let dest = s.clone();
            tokio::task::spawn_blocking(move || dest.write_input(data.as_bytes())).await??;
        }
        _ => anyhow::bail!("Invalid terminal action"),
    }
    let deadline = Instant::now() + Duration::from_millis(wait);

    let mut inspected = None;
    while !s.snapshot().exited && Instant::now() < deadline {
        let offset = s.offset();
        if action == "read" && inspected != Some(offset) {
            inspected = Some(offset);
            if !s.read_output(since, limit, false)["output"]
                .as_str()
                .unwrap_or("")
                .trim()
                .is_empty()
            {
                break;
            }
        }
        sleep(Duration::from_millis(60)).await;
    }
    let output = s.read_output(since, limit, true);
    if action == "read" && output["running"] == false { notify_bg(ctx, id, "consumed"); }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn commands_and_incremental_reads_are_thread_local() {
        let mut ctx = ToolContext {
            versions: None,
            on_terminal: None,
            on_background: None,
            on_progress: None,
            thread_id: "a".into(),
            workspace_root: std::env::current_dir().unwrap(),
            terminals: Default::default(),
            db: vcore_db::DbPool::open_in_memory().await.unwrap(),
            is_admin: false,
            mode: "agent".into(),
            image_gen: None,
            host_call: None,
        };
        let r = execute(
            "terminal_run",
            &json!({"command":"echo VCORE_TEST","timeoutMs":8000}),
            &ctx,
        )
        .await
        .unwrap();
        assert_eq!(r["exitCode"], 0, "{r}");
        assert!(r["output"].as_str().unwrap().contains("VCORE_TEST"), "{r}");
        let a = json!({"sessionId":r["sessionId"]});
        assert_eq!(execute("terminal_read", &a, &ctx).await.unwrap()["output"], "");
        ctx.thread_id = "b".into();
        assert!(execute("terminal_read", &a, &ctx).await.is_err());
        let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let received = events.clone();
        ctx.on_background = Some(std::sync::Arc::new(move |id, event| {
            received.lock().unwrap().push((id, event));
        }));
        let cmd = if cfg!(windows) {
            "Start-Sleep 1; echo JOB_OK"
        } else {
            "sleep 1; echo JOB_OK"
        };
        let r = execute("run_command", &json!({"command":cmd,"background":true}), &ctx)
            .await
            .unwrap();
        assert_eq!(r["background"], true);
        let r = execute(
            "terminal_read",
            &json!({"sessionId":r["sessionId"],"waitMs":5000}),
            &ctx,
        )
        .await
        .unwrap();
        assert!(r["output"].as_str().unwrap().contains("JOB_OK"), "{r}");
        let sid = r["sessionId"].as_str().unwrap();
        let final_read = execute("terminal_read", &json!({"sessionId":sid,"waitMs":3000}), &ctx).await.unwrap();
        assert_eq!(final_read["running"], false);
        for action in ["started", "track", "consumed"] {
            assert!(events.lock().unwrap().contains(&(sid.to_string(), action.to_string())));
        }
        let shell = execute("terminal", &json!({"action":"create"}), &ctx).await.unwrap();
        let a = json!({"sessionId":shell["id"],"command":"echo (200+19)","waitMs":1800});
        let r = execute("terminal_run", &a, &ctx).await.unwrap();
        if cfg!(windows) {
            assert!(r["output"].as_str().unwrap().contains("219"), "{r}");
        }
        execute("terminal", &json!({"action":"close","sessionId":shell["id"]}), &ctx)
            .await
            .unwrap();
        let cmd = if cfg!(windows) { "Start-Sleep 20" } else { "sleep 20" };
        let r = execute("terminal_run", &json!({"command":cmd,"timeoutMs":200}), &ctx)
            .await
            .unwrap();
        assert_eq!(r["background"], true);
        execute("process_kill", &json!({"id":r["sessionId"]}), &ctx)
            .await
            .unwrap();
        sleep(Duration::from_millis(300)).await;
        assert!(
            ctx.terminals
                .get(r["sessionId"].as_str().unwrap())
                .await
                .unwrap()
                .snapshot()
                .exited
        );
    }

    #[tokio::test]
    async fn takes_over_a_user_terminal_and_releases_a_foreground_wait() {
        let db = vcore_db::DbPool::open_in_memory().await.unwrap();
        let ctx = ToolContext {
            versions: None,
            on_terminal: None,
            on_background: None,
            on_progress: None,
            thread_id: "u1".into(),
            workspace_root: std::env::current_dir().unwrap(),
            terminals: Default::default(),
            db: db.clone(),
            is_admin: false,
            mode: "agent".into(),
            image_gen: None,
            host_call: None,
        };
        // The user opens Terminal 1 in the panel: an interactive shell owned by the thread.
        let user = ctx
            .terminals
            .create_session(
                std::env::current_dir().unwrap(),
                None,
                100,
                28,
                None,
                None,
                Some("u1".into()),
                false,
                "panel",
            )
            .await
            .unwrap();
        let uid = user.snapshot().id;

        // The agent lists it and types into the SAME session.
        let list = execute("terminal_read", &json!({}), &ctx).await.unwrap();
        assert!(
            list["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s["sessionId"] == uid.as_str()),
            "{list}"
        );
        let typed = execute(
            "terminal",
            &json!({"action":"type","sessionId":uid,"data":"echo AGENT_TOOK_OVER","enter":true,"waitMs":3000}),
            &ctx,
        )
        .await
        .unwrap();
        assert!(
            typed["output"].as_str().unwrap_or("").contains("AGENT_TOOK_OVER"),
            "{typed}"
        );
        let focus = execute("terminal", &json!({"action":"focus","sessionId":uid}), &ctx)
            .await
            .unwrap();
        assert_eq!(focus["focusedByAgent"], true, "{focus}");

        // A foreground command the user releases with "Report now" returns
        // without killing the command, which keeps running in its PTY.
        let cmd = if cfg!(windows) { "Start-Sleep 20" } else { "sleep 20" };
        let ctx2 = ToolContext {
            versions: None,
            on_terminal: None,
            on_background: None,
            on_progress: None,
            thread_id: "u1".into(),
            workspace_root: std::env::current_dir().unwrap(),
            terminals: ctx.terminals.clone(),
            db,
            is_admin: false,
            mode: "agent".into(),
            image_gen: None,
            host_call: None,
        };
        let command = cmd.to_string();
        let handle = tokio::spawn(async move {
            execute("terminal_run", &json!({"command": command, "timeoutMs": 30000}), &ctx2).await
        });
        let mut run_id = None;
        for _ in 0..100 {
            if let Some(s) = ctx
                .terminals
                .list_sessions()
                .await
                .into_iter()
                .find(|s| s.command.as_deref() == Some(cmd))
            {
                run_id = Some(s.id);
                break;
            }
            sleep(Duration::from_millis(50)).await;
        }
        let run_id = run_id.expect("foreground run session");
        let before = std::time::Instant::now();
        ctx.terminals.get(&run_id).await.unwrap().release_wait();
        let out = tokio::time::timeout(Duration::from_secs(3), handle)
            .await
            .expect("released command should return")
            .unwrap()
            .unwrap();
        assert!(before.elapsed() < Duration::from_secs(3));
        assert!(out["error"].is_null(), "{out}");
        assert!(
            !ctx.terminals
                .get(&run_id)
                .await
                .unwrap()
                .snapshot()
                .exited,
            "released command must keep running"
        );
        ctx.terminals.kill_session(&run_id).await.unwrap();
        ctx.terminals.kill_session(&uid).await.unwrap();
    }

    #[tokio::test]
    async fn chat_commands_receive_eof_and_capture_both_streams() {
        let manager = vcore_terminal::TerminalManager::default();
        let cmd = if cfg!(windows) {
            "if (![Console]::IsInputRedirected) { exit 2 }; if ([Console]::Read() -ne -1) { exit 3 }; [Console]::Error.WriteLine('ERR_OK'); echo STDOUT_OK"
        } else {
            "if test -t 0 || read line; then exit 2; fi; echo ERR_OK >&2; echo STDOUT_OK"
        };
        for (origin, bg) in [("chat", false), ("chat_background", true)] {
            let s = manager.create_session(std::env::current_dir().unwrap(), None,
                120, 32, Some(cmd), None, None, bg, origin).await.unwrap();
            let sid = s.snapshot().id;
            let deadline = Instant::now() + Duration::from_secs(8);
            while !s.snapshot().exited && Instant::now() < deadline {
                sleep(Duration::from_millis(50)).await;
            }
            let out = s.read_output(Some(0), 4000, false);
            manager.kill_session(&sid).await.unwrap();
            assert_eq!(out["exitCode"], 0, "{out}");
            let text = out["output"].as_str().unwrap();
            assert!(text.contains("ERR_OK") && text.contains("STDOUT_OK"), "{out}");
        }
    }

    #[tokio::test]
    async fn command_run_gets_noninteractive_env_so_git_does_not_hang_on_pager() {
        // Regression: on a real TTY, `git diff --stat` opens less and waits
        // for `q` forever, so the background strip never finishes. Agent
        // command runs must carry the OpenCode NON_INTERACTIVE env
        // (TERM=dumb + cat pagers) while interactive shells keep theirs.
        let root = std::env::current_dir().unwrap();
        let manager = vcore_terminal::TerminalManager::default();
        let cmd = if cfg!(windows) {
            "$env:GIT_PAGER + '|' + $env:PAGER + '|' + $env:TERM"
        } else {
            "printf '%s|%s|%s' \"$GIT_PAGER\" \"$PAGER\" \"$TERM\""
        };
        let s = manager
            .create_session(root.clone(), None, 120, 32, Some(cmd), None, Some("pager-test".into()), false, "chat")
            .await
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        while !s.snapshot().exited && Instant::now() < deadline {
            sleep(Duration::from_millis(50)).await;
        }
        assert!(s.snapshot().exited, "command_run must exit, not hang on a pager");
        let out = s.read_output(Some(0), 4000, false);
        let text = out["output"].as_str().unwrap_or("");
        assert!(text.contains("cat|cat|dumb"), "expected cat pagers + dumb TERM, got: {text}");

        // Interactive shell (no command override) keeps the real terminal.
        let shell_cmd = if cfg!(windows) { "$env:TERM" } else { "printf '%s' \"$TERM\"" };
        let shell = manager
            .create_session(root.clone(), None, 120, 32, None, None, Some("pager-test".into()), false, "panel")
            .await
            .unwrap();
        let sid = shell.snapshot().id;
        shell.write_input(format!("{shell_cmd}\r\n").as_bytes()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(30);
        let mut text = String::new();
        while Instant::now() < deadline {
            text = shell.read_output(Some(0), 4000, false)["output"].as_str().unwrap_or("").to_string();
            if text.contains("xterm-256color") {
                break;
            }
            sleep(Duration::from_millis(200)).await;
        }
        assert!(text.contains("xterm-256color"), "interactive shell must keep xterm TERM, got: {text}");
        manager.kill_session(&sid).await.unwrap();
    }
}
