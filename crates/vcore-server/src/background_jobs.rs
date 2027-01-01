//! Background process life-cycle: completion report + wake (DPCORE / OpenChamber parity).
//!
//! A background job the AGENT started - `terminal_run` / `run_command` with
//! `background:true`, a foreground command that timed out and kept running, a
//! background workspace task, a command moved to the background by the agent,
//! or a running agent command the USER moved to the background from its tool
//! row - is tracked here. When the PTY ends the watcher:
//!
//! 1. persists one `system` message ("Background process finished: ...") with a
//!    metadata stamp (`kind: background_process`), so the chat shows the result
//!    and the model receives it as a `<background_process>` context block;
//! 2. emits `background:done` / `process:done` so the UI refreshes and the
//!    background strip closes its row;
//! 3. wakes an idle thread for unconsumed reports after a final answer or explicit wait. If a run is still active the wake waits for it to finish. A chat
//!    Stop pressed AFTER the job started suppresses the wake (the user asked
//!    for silence); the note is still written for the transcript.
//!
//! A job the AGENT killed itself (`process_kill`, `terminal` stop/close) is
//! removed from tracking and produces neither a note nor a wake - the model
//! already has the synchronous tool answer. Plain interactive shells the user
//! opened (or `terminal create` shells) are never tracked and never wake the
//! model; only command jobs do.

#[path = "background_inbox.rs"]
pub(crate) mod inbox;
use crate::AppState;
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use vcore_core::new_uuid_v7;
use vcore_terminal::TerminalSessionInfo;

#[derive(Clone, Default)]
pub struct BackgroundJobs {
    inner: Arc<Mutex<Inner>>,
}

#[derive(Default)]
struct Inner {
    /// Command sessions the agent started (they may later be detached by UI).
    agent_sessions: HashSet<String>,
    /// Session ids waiting to be registered as watched background jobs.
    pending_track: HashSet<String>,
    /// Watched jobs by session id.
    jobs: HashMap<String, Job>,
    /// Explicit user Stop: captured tail + job, finalized on the next tick.
    user_stops: HashMap<String, UserStop>,
    /// Chat Stop epochs per thread; a job must not wake a thread stopped after it began.
    stop_epochs: HashMap<String, u64>,
    /// Threads with a finished background report waiting to be read by a wake run.
    pending_wake: HashMap<String, HashSet<String>>,
    // Only sessions started in this user turn can resume it. The watcher
    // still persists every report, including stopped and superseded jobs.
    eligible: HashMap<String, HashSet<String>>,
    waiting: HashMap<String, ResumeScope>,
}

#[derive(Clone, Default, serde::Serialize, serde::Deserialize)]
pub(crate) struct ResumeScope {
    /// Empty for a normal final answer, otherwise the explicitly selected job.
    pub dependency: String,
    pub from_guest: bool,
    pub assistant: String,
    pub mode: String,
    pub permission: String,
}

impl ResumeScope {
    pub(crate) fn restricted_permission(&self, current: Option<&str>) -> String {
        let rank = |permission: &str| match permission {
            "allow" => 3,
            "auto" => 2,
            "ask" => 1,
            _ => 0,
        };
        match current {
            Some(p) if rank(p) < rank(&self.permission) => p.into(),
            _ => self.permission.clone(),
        }
    }
}

#[derive(Clone, Debug)]
pub(crate) struct Job {
    session_id: String,
    thread_id: String,
    command: String,
    started_at_ms: i64,
    stop_epoch: u64,
}

struct UserStop {
    job: Job,
    tail: String,
    exit: Option<i32>,
}

fn started_at_ms(info: &TerminalSessionInfo) -> i64 {
    chrono::DateTime::parse_from_rfc3339(&info.created_at)
        .map(|d| d.timestamp_millis())
        .unwrap_or_else(|_| chrono::Utc::now().timestamp_millis())
}

fn command_of(info: &TerminalSessionInfo) -> String {
    info.command
        .clone()
        .or_else(|| info.task_label.clone())
        .unwrap_or_else(|| info.title.clone())
}

impl BackgroundJobs {
    /// Notifier handed to `AgentRunner` / `ToolContext` so terminal tools tell
    /// the tracker about job lifecycle events without knowing about the server.
    pub(crate) fn dependencies(&self, thread: String) -> Arc<dyn Fn() -> Vec<String> + Send + Sync> {
        let jobs = self.clone();
        Arc::new(move || {
            let inner = jobs.inner.lock().unwrap();
            let mut ids: Vec<_> = inner.eligible.get(&thread).into_iter()
                .chain(inner.pending_wake.get(&thread)).flatten().cloned().collect();
            ids.sort();
            ids
        })
    }

    pub(crate) fn notifier(&self, thread: String, epoch: u64, scope: ResumeScope) -> Arc<dyn Fn(String, String) + Send + Sync> {
        let jobs = self.clone();
        Arc::new(move |session_id, event| jobs.on_tool_event(&thread, epoch, &session_id, &event, &scope))
    }

    fn on_tool_event(&self, thread: &str, epoch: u64, session_id: &str, event: &str, scope: &ResumeScope) {
        if session_id.is_empty() {
            return;
        }
        let mut inner = self.inner.lock().unwrap();
        if inner.stop_epochs.get(thread).copied().unwrap_or_default() == epoch {
            match event {
                "track" | "remote_started" => {
                    inner.eligible.entry(thread.into()).or_default().insert(session_id.into());
                }
                "consumed" | "assistant_stop" => {
                    if let Some(ids) = inner.eligible.get_mut(thread) { ids.remove(session_id); }
                    if let Some(ids) = inner.pending_wake.get_mut(thread) {
                        ids.remove(session_id);
                        if ids.is_empty() { inner.pending_wake.remove(thread); }
                    }
                }
                "await_background" => {
                    if inner.pending_wake.get(thread).into_iter().chain(inner.eligible.get(thread))
                        .any(|ids| ids.contains(session_id)) {
                        let mut ticket = scope.clone();
                        ticket.dependency = session_id.into();
                        inner.waiting.insert(thread.into(), ticket);
                    }
                }
                "complete" => {
                    // A plain final answer leaves all outstanding jobs armed.
                    if inner.eligible.get(thread).is_some_and(|ids| !ids.is_empty())
                        || inner.pending_wake.contains_key(thread)
                    {
                        inner.waiting.insert(thread.into(), scope.clone());
                    } else {
                        inner.waiting.remove(thread);
                    }
                }
                "await_user" => {
                    inner.waiting.remove(thread);
                    inner.pending_wake.remove(thread);
                    inner.eligible.remove(thread);
                }
                _ => {}
            }
        }
        match event {
            "started" => {
                inner.agent_sessions.insert(session_id.to_string());
            }
            "track" => {
                inner.pending_track.insert(session_id.to_string());
            }
            "assistant_stop" => {
                inner.agent_sessions.remove(session_id);
                inner.pending_track.remove(session_id);
                inner.jobs.remove(session_id);
                inner.user_stops.remove(session_id);
            }
            _ => {}
        }
    }

    /// The user moved a running command to the background from the chat tool
    /// row (or terminal panel). Only commands the agent started are reported.
    pub fn on_ui_background(&self, session_id: &str) {
        let mut inner = self.inner.lock().unwrap();
        if inner.agent_sessions.contains(session_id) && !inner.jobs.contains_key(session_id) {
            inner.pending_track.insert(session_id.to_string());
        }
    }

    /// The user stopped/killed a background job (background strip Stop or the
    /// terminal panel's Kill). Finalized with a "stopped by the user" note.
    pub fn on_user_stop(&self, session_id: &str, info: &TerminalSessionInfo, tail: String) {
        let mut inner = self.inner.lock().unwrap();
        let known_job = inner.jobs.remove(session_id);
        let pending = inner.pending_track.remove(session_id);
        let agent_owned = inner.agent_sessions.remove(session_id);
        if known_job.is_none() && !pending && !agent_owned {
            return;
        }
        let job = known_job.unwrap_or_else(|| {
            let thread_id = info.thread_id.clone().unwrap_or_default();
            let stop_epoch = *inner.stop_epochs.get(&thread_id).unwrap_or(&0);
            Job {
                session_id: session_id.to_string(),
                thread_id,
                command: command_of(info),
                started_at_ms: started_at_ms(info),
                stop_epoch,
            }
        });
        if job.thread_id.is_empty() {
            return;
        }
        inner.user_stops.insert(
            session_id.to_string(),
            UserStop {
                job,
                tail,
                exit: info.exit_code,
            },
        );
    }

    /// Chat Stop: any job started before this instant must not wake the thread.
    pub fn bump_stop_epoch(&self, thread_id: &str) {
        let mut inner = self.inner.lock().unwrap();
        inner.pending_wake.remove(thread_id);
        inner.eligible.remove(thread_id);
        inner.waiting.remove(thread_id);
        *inner.stop_epochs.entry(thread_id.to_string()).or_insert(0) += 1;
    }

    pub(crate) fn stop_epoch(&self, thread_id: &str) -> u64 {
        self.inner
            .lock()
            .unwrap()
            .stop_epochs
            .get(thread_id)
            .copied()
            .unwrap_or(0)
    }

    fn queue_wake(&self, job: &Job) {
        let mut inner = self.inner.lock().unwrap();
        if inner.eligible.get_mut(&job.thread_id).is_some_and(|ids| ids.remove(&job.session_id)) {
            inner.pending_wake.entry(job.thread_id.clone()).or_default().insert(job.session_id.clone());
        }
    }

    pub(crate) fn is_waiting(&self, thread: &str) -> bool {
        let inner = self.inner.lock().unwrap();
        inner.waiting.contains_key(thread) && (inner.pending_wake.contains_key(thread)
            || inner.eligible.get(thread).is_some_and(|ids| !ids.is_empty()))
    }

    // Rechecked under active_runs at claim after backend resolution.
    pub(crate) fn can_resume(&self, thread: &str) -> bool {
        let inner = self.inner.lock().unwrap();
        inner.waiting.get(thread).is_some_and(|ticket|
            inner.pending_wake.get(thread).is_some_and(|ids| !ids.is_empty() && (ticket.dependency.is_empty() || ids.contains(&ticket.dependency))))
    }

    pub(crate) fn take_resume(&self, thread: &str) -> Option<(ResumeScope, Vec<String>)> {
        let mut inner = self.inner.lock().unwrap();
        let ticket = inner.waiting.get(thread)?;
        let ready = inner.pending_wake.get(thread)?;
        if ready.is_empty() || (!ticket.dependency.is_empty() && !ready.contains(&ticket.dependency)) {
            return None;
        }
        // Claim one batch under the same lock. Later arrivals belong to the next turn.
        let mut reports: Vec<_> = inner.pending_wake.remove(thread)?.into_iter().collect();
        reports.sort();
        Some((inner.waiting.remove(thread)?, reports))
    }
}

/// Watcher loop spawned by `build_router`. Cheap when nothing is tracked.
pub async fn run_watcher(state: AppState) {
    if let Err(err) = inbox::recover(&state).await {
        tracing::warn!("Background inbox recovery failed: {err}");
    }
    tokio::spawn(watch_remote(state.clone()));
    let mut interval = tokio::time::interval(Duration::from_millis(500));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        interval.tick().await;
        tick(&state).await;
    }
}

async fn watch_remote(state: AppState) {
    loop {
        tokio::time::sleep(Duration::from_secs(2)).await;
        let rows: Vec<(String,String,String,String,String,i64)> = match sqlx::query_as(
            "SELECT id,thread,remote,folder,command,started FROM cowork_remote_jobs WHERE delivered=0 ORDER BY started"
        ).fetch_all(state.db.pool()).await {Ok(rows)=>rows,Err(_)=>continue};
        for (id,thread,remote,folder,command,started) in rows {
            let target=(remote,folder);
            if vcore_remote::workspace::binding(&state.db,&thread).await.ok().flatten().as_ref()!=Some(&target){
                continue;
            }
            let Ok(result)=vcore_remote::jobs::read(&state.db,&state.master_key,&target,&thread,&id,false).await else {continue};
            if result["running"]!=false || result["stopped"]==true {continue;}
            let job=Job{session_id:id.clone(),thread_id:thread.clone(),command,started_at_ms:started,stop_epoch:state.background_jobs.stop_epoch(&thread)};
            let stopped=(result["unavailable"]==true).then_some("unavailable");
            finish_job(&state,&job,result["exitCode"].as_i64().map(|i|i as i32),result["output"].as_str().unwrap_or_default(),stopped).await;
            let _=sqlx::query("UPDATE cowork_remote_jobs SET delivered=1 WHERE id=? AND EXISTS(SELECT 1 FROM cowork_transcript WHERE thread_id=? AND sender_type='system' AND json_extract(metadata_json,'$.processId')=?)")
                .bind(&id).bind(&thread).bind(&id).execute(state.db.pool()).await;
        }
    }
}

async fn tick(state: &AppState) {
    // 1. Explicit user stops captured before the session was removed.
    let stops: Vec<(String, UserStop)> = {
        let mut inner = state.background_jobs.inner.lock().unwrap();
        let drained: HashMap<_, _> = inner.user_stops.drain().collect();
        drained.into_iter().collect()
    };
    for (_id, stop) in stops {
        finish_job(state, &stop.job, stop.exit, &stop.tail, Some("user")).await;
    }

    // 2. Register newly tracked jobs (background:true, timeout detach, UI move).
    let pending: Vec<String> = {
        let mut inner = state.background_jobs.inner.lock().unwrap();
        inner.pending_track.drain().collect()
    };
    for id in pending {
        let Some(sess) = state.terminals.get(&id).await else {
            continue;
        };
        let info = sess.snapshot();
        let Some(thread_id) = info.thread_id.clone().filter(|t| !t.trim().is_empty()) else {
            continue;
        };
        if !info.background {
            // Still a foreground shell (e.g. agent moved it, then it ended before
            // the detach landed): nothing to watch.
            continue;
        }
        let epoch = state.background_jobs.stop_epoch(&thread_id);
        let job = Job {
            session_id: id.clone(),
            thread_id: thread_id.clone(),
            command: command_of(&info),
            started_at_ms: started_at_ms(&info),
            stop_epoch: epoch,
        };
        {
            let mut inner = state.background_jobs.inner.lock().unwrap();
            if inner.user_stops.contains_key(&id) { continue; }
            inner.jobs.insert(id.clone(), job.clone());
        }
        // Parity with DPCORE: announce the job so live UIs can react at once.
        if let Some(io) = &state.io {
            if let Some(ns) = io.of("/cowork") {
                let _ = ns.to(format!("thread:{thread_id}")).emit(
                    "process:started",
                    &json!({
                        "type": "process_started",
                        "payload": {
                            "threadId": thread_id,
                            "processId": id,
                            "command": job.command,
                            "startedAt": job.started_at_ms,
                        }
                    }),
                );
            }
        }
    }

    // 3. Watch registered jobs for natural exit.
    let jobs: Vec<Job> = {
        let inner = state.background_jobs.inner.lock().unwrap();
        inner.jobs.values().cloned().collect()
    };
    let mut finished: Vec<String> = Vec::new();
    for job in jobs {
        let Some(sess) = state.terminals.get(&job.session_id).await else {
            // Removed without the user-stop handler (e.g. session manager reset);
            // forget silently so a phantom job cannot wake the thread.
            finished.push(job.session_id.clone());
            continue;
        };
        let info = sess.snapshot();
        if !info.exited {
            continue;
        }
        let out = sess.read_output(Some(0), 6000, false);
        let tail = out["output"].as_str().unwrap_or("").to_string();
        // A user or tool stop may have claimed the job since the snapshot.
        {
            let mut inner = state.background_jobs.inner.lock().unwrap();
            if inner.jobs.remove(&job.session_id).is_none() { continue; }
            inner.agent_sessions.remove(&job.session_id);
        }
        finish_job(state, &job, info.exit_code, &tail, sess.timed_out().then_some("timeout")).await;
    }
    if !finished.is_empty() {
        let mut inner = state.background_jobs.inner.lock().unwrap();
        for id in finished {
            inner.jobs.remove(&id);
            inner.agent_sessions.remove(&id);
        }
    }

    // 4. Prune agent-session markers for sessions that are gone (foreground
    //    commands that finished normally, closed shells, ...).
    {
        let live: HashSet<String> = state
            .terminals
            .list_sessions()
            .await
            .into_iter()
            .filter(|s| !s.exited)
            .map(|s| s.id)
            .collect();
        let mut inner = state.background_jobs.inner.lock().unwrap();
        inner.agent_sessions.retain(|id| live.contains(id));
    }

    // 5. Wake idle threads that have a finished background report to read.
    let wakes: Vec<String> = {
        let inner = state.background_jobs.inner.lock().unwrap();
        inner.pending_wake.keys().cloned().collect()
    };
    for thread_id in wakes {
        if state.active_runs.lock().await.contains_key(&thread_id)
            || !state.background_jobs.can_resume(&thread_id)
        {
            continue;
        }
        match crate::wake_after_background(state, &thread_id).await {
            Ok(true) => {}
            Ok(false) => {
                // A run took the slot between the check and the start: retry next tick.
            }
            Err(e) => {
                tracing::warn!(thread_id = %thread_id, "background wake failed: {e}");
            }
        }
    }
}

/// Persist the completion note, tell the UI, and queue a wake when appropriate.
async fn finish_job(
    state: &AppState,
    job: &Job,
    exit: Option<i32>,
    tail: &str,
    stopped_by: Option<&str>,
) {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let duration_ms = (now_ms - job.started_at_ms).max(0);
    let secs = (duration_ms + 500) / 1000;
    let exit_text = exit.map(|e| e.to_string()).unwrap_or_else(|| "?".into());
    let head = if stopped_by == Some("unavailable") {
        format!("Background process unavailable after restart: {}", job.command)
    } else if stopped_by == Some("timeout") {
        format!("Background process timed out after {secs}s: `{}`.", job.command)
    } else if stopped_by == Some("user") {
        format!(
            "Background process stopped by the user: `{}` - exit {} after {}s.",
            job.command, exit_text, secs
        )
    } else {
        format!(
            "Background process finished: `{}` - exit {} after {}s.",
            job.command, exit_text, secs
        )
    };
    let tail_clean: Vec<&str> = tail
        .lines()
        .map(|l| l.trim_end())
        .filter(|l| !l.trim().is_empty())
        .collect();
    let tail_text = tail_clean
        .iter()
        .skip(tail_clean.len().saturating_sub(12))
        .copied()
        .collect::<Vec<_>>()
        .join("\n");
    let content = if tail_text.trim().is_empty() {
        format!("{head}\n\n(no output)")
    } else {
        format!("{head}\n\nLast output:\n{tail_text}")
    };

    let id = if job.session_id.starts_with("remote-"){format!("report-{}",job.session_id)}else{new_uuid_v7()};
    let meta = json!({
        "kind": "background_process",
        "processId": job.session_id,
        "command": job.command,
        "exit": exit,
        "durationMs": duration_ms,
        "stoppedBy": stopped_by,
    });
    let created_at = chrono::Utc::now().to_rfc3339();
    let inserted = sqlx::query(
        "INSERT INTO cowork_messages (id, thread_id, sender_type, sender_name, content, status, metadata_json, created_at) \
         VALUES (?, ?, 'system', 'Background process', ?, 'sent', ?, ?)",
    )
    .bind(&id)
    .bind(&job.thread_id)
    .bind(&content)
    .bind(meta.to_string())
    .bind(&created_at)
    .execute(state.db.pool())
    .await;
    if let Err(e) = inserted {
        tracing::warn!(thread_id = %job.thread_id, session = %job.session_id, "background note insert failed: {e}");
        return;
    }

    if let Some(io) = &state.io {
        let room = format!("thread:{}", job.thread_id);
        if let Some(ns) = io.of("/cowork") {
            let _ = ns.to(room.clone()).emit(
                "background:done",
                &json!({
                    "type": "background_done",
                    "payload": {
                        "threadId": job.thread_id,
                        "messageId": id,
                        "processId": job.session_id,
                        "command": job.command,
                        "exit": exit,
                        "stoppedBy": stopped_by,
                        "content": content,
                        "metadata": meta,
                    }
                }),
            );
        }
        if let Some(ns) = io.of("/cowork") {
            let _ = ns.to(room).emit(
                "process:done",
                &json!({
                    "type": "process_done",
                    "payload": {
                        "threadId": job.thread_id,
                        "processId": job.session_id,
                        "command": job.command,
                        "exit": exit,
                        "stoppedBy": stopped_by,
                        "text": content,
                    }
                }),
            );
        }
    }

    // A chat Stop pressed after the job began suppresses the auto-wake; the note
    // still exists in the transcript for the next manual turn.
    if matches!(stopped_by, None | Some("user" | "timeout")) && job.stop_epoch == state.background_jobs.stop_epoch(&job.thread_id) {
        state.background_jobs.queue_wake(job);
    }
}

#[cfg(test)]
mod background_regression {
    use super::*;

    #[test]
    fn resume_never_increases_authority() {
        let jobs = BackgroundJobs::default();
        let notify = jobs.notifier("t".into(), 0, ResumeScope {
            from_guest: true, permission: "ask".into(), ..Default::default()
        });
        notify("build".into(), "track".into());
        notify("build".into(), "await_background".into());
        jobs.queue_wake(&job("build"));
        let (scope, _) = jobs.take_resume("t").unwrap();
        assert!(scope.from_guest);
        assert_eq!(scope.restricted_permission(Some("allow")), "ask");
        assert_eq!(scope.restricted_permission(Some("deny-readonly")), "deny-readonly");
    }

    #[tokio::test]
    async fn watcher_resumes_explicit_waits_final_answers_and_user_stops() {
        use axum::{Json, Router};
        use serde_json::Value;
        let dir = tempfile::tempdir().unwrap();
        let db = crate::DbPool::open_in_memory().await.unwrap();
        let mut cfg = crate::AppConfig::from_env();
        cfg.data_dir = dir.path().into();
        cfg.db_path = dir.path().join("cowork.db");
        let state = AppState::new(db.clone(), cfg);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let app = Router::new().fallback(move |Json(body): Json<Value>| {
            let tx = tx.clone();
            async move {
                let messages = body["messages"].to_string();
                // First-turn title generation shares this endpoint but is not an agent turn.
                if messages.contains("Reply with only the title.") {
                    return "data: {\"choices\":[{\"delta\":{\"content\":\"Test\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n".into();
                }
                let call = |name: &str, args: Value| json!({"choices":[{"delta":{"tool_calls":[{
                    "index":0,"id":format!("call_{name}"),"function":{"name":name,"arguments":args.to_string()}
                }]},"finish_reason":"tool_calls"}]});
                let reply = |text: &str| json!({"choices":[{"delta":{"content":text},"finish_reason":"stop"}]});
                let step = if messages.contains("BG_CHAIN") {
                    let tools = body["messages"].as_array().unwrap().iter().filter(|m| m["role"]=="tool").count();
                    if messages.contains("Do not restart it") {
                        reply("Stopped as requested.")
                    } else if tools == 0 {
                        let cmd = if cfg!(windows) {"Start-Sleep 1; echo VCORE_CHAIN_OK"} else {"sleep 1; echo VCORE_CHAIN_OK"};
                        call("terminal_run",json!({"command":cmd,"background":true}))
                    } else if tools == 1 && messages.contains("background_process id=") {
                        let cmd = if cfg!(windows) {"echo BEFORE_TIMEOUT; Start-Sleep 45"} else {"echo BEFORE_TIMEOUT; sleep 45"};
                        call("terminal_run",json!({"command":cmd,"background":true,"timeoutMs":2000}))
                    } else if tools == 2 && messages.contains("explicit timeout") {
                        let cmd = if cfg!(windows) {"Start-Sleep 30"} else {"sleep 30"};
                        call("terminal_run",json!({"command":cmd,"background":true}))
                    } else {
                        reply("Running.")
                    }
                } else {
                    reply("Build verified.")
                };
                tx.send(body).unwrap();
                format!("data: {step}\n\ndata: [DONE]\n\n")
            }
        });
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        sqlx::query("INSERT INTO ai_backend_configs (id,name,provider_type,base_url,use_full_url,model_id,api_key_encrypted,is_active,is_default,created_at,updated_at) VALUES ('mock','local','openai',?,1,'test',?,1,1,'now','now')")
            .bind(format!("http://{addr}"))
            .bind(vcore_core::crypto::seal(&state.master_key, b"local").unwrap())
            .execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO cowork_threads (id,title,owner_id,created_at,updated_at,settings_json) SELECT 't','test',id,'now','now',? FROM users LIMIT 1")
            .bind(json!({"modelId":"mock"}).to_string()).execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO cowork_messages (id,thread_id,sender_type,sender_name,content,status,created_at) VALUES ('request','t','user','User','Check build only','sent','2026-01-01')")
            .execute(db.pool()).await.unwrap();
        let notify = state.background_jobs.notifier("t".into(), 0, ResumeScope {
            dependency: String::new(), assistant: "coder".into(), mode: "agent".into(), permission: "ask".into(), from_guest: false,
        });
        notify("old".into(), "track".into());
        finish_job(&state, &job("old"), Some(0), "old result", None).await;
        notify("question".into(), "await_user".into());
        tick(&state).await;
        assert!(!state.active_runs.lock().await.contains_key("t"));
        notify("build".into(), "track".into());
        notify("build".into(), "await_background".into());
        sqlx::query("INSERT INTO cowork_messages (id,thread_id,sender_type,sender_name,content,status,metadata_json,created_at) VALUES ('wait','t','assistant','Coder','Checking','sent',?,'2026-01-02')")
            .bind(json!({"waitState":"background","waitSessionId":"build"}).to_string())
            .execute(db.pool()).await.unwrap();
        inbox::checkpoint(&state,"t").await.unwrap();
        finish_job(&state, &job("build"), Some(0), "BUILD_OK", None).await;
        // Simulate a server restart between the durable report and its wake.
        let mut state = state;
        state.background_jobs = BackgroundJobs::default();
        inbox::recover(&state).await.unwrap();
        assert!(state.background_jobs.can_resume("t"));
        tick(&state).await;
        let body = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.unwrap().unwrap();
        assert!(body.to_string().contains("BUILD_OK"));
        tokio::time::timeout(Duration::from_secs(10), async {
            while state.active_runs.lock().await.contains_key("t") {
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        }).await.unwrap();
        tick(&state).await;
        assert!(rx.try_recv().is_err());
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM cowork_transcript WHERE thread_id='t' AND sender_type='assistant' AND content='Build verified.' AND json_extract(metadata_json,'$.resumeReason')='background_process'")
            .fetch_one(db.pool()).await.unwrap();
        assert_eq!(count, 1);
        let left: i64 = sqlx::query_scalar("SELECT count(*) FROM cowork_background_inbox")
            .fetch_one(db.pool()).await.unwrap();
        assert_eq!(left, 0);

        // A plain final response can also survive restart with multiple reports.
        let auto = state.background_jobs.notifier("t".into(), 0, ResumeScope::default());
        auto("first".into(), "track".into());
        auto("second".into(), "track".into());
        auto("answer".into(), "complete".into());
        inbox::checkpoint(&state,"t").await.unwrap();
        finish_job(&state, &job("first"), Some(0), "ok", None).await;
        finish_job(&state, &job("second"), None, "partial", Some("user")).await;
        state.background_jobs = BackgroundJobs::default();
        inbox::recover(&state).await.unwrap();
        assert_eq!(state.background_jobs.take_resume("t").unwrap().1, ["first", "second"]);
        inbox::clear(&state, "t").await.unwrap();

        // Real commands, real tool loop, mock provider. No magic phrase in the reply.
        sqlx::query("INSERT INTO cowork_threads (id,title,owner_id,created_at,updated_at,settings_json) SELECT 'chain','test',id,'now','now',? FROM users LIMIT 1")
            .bind(json!({"modelId":"mock"}).to_string()).execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO cowork_messages (id,thread_id,sender_type,sender_name,content,status,created_at) VALUES ('start','chain','user','User','BG_CHAIN','sent','2026-01-01')")
            .execute(db.pool()).await.unwrap();
        let req = serde_json::from_value(json!({"providerId":"mock","assistantCode":"coder","permissionMode":"allow","workspacePath":dir.path()})).unwrap();
        assert!(crate::start_agent_run(&state,"chain",req,false).await.unwrap());
        let mut stopped = false;
        tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                tick(&state).await;
                if !state.active_runs.lock().await.contains_key("chain") {
                    if !state.background_jobs.is_waiting("chain") { break; }
                    if !stopped {
                        if let Some(info) = state.terminals.list_sessions().await.into_iter()
                            .find(|s| !s.exited && command_of(s).ends_with(" 30"))
                        {
                            state.background_jobs.on_user_stop(&info.id, &info, "partial output".into());
                            state.terminals.kill_session(&info.id).await.unwrap();
                            stopped = true;
                        }
                    }
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }).await.unwrap();
        let mut calls = Vec::new();
        while let Ok(request) = rx.try_recv() { calls.push(request); }
        assert_eq!(calls.len(), 7);
        let timeout = calls[4]["messages"].to_string();
        assert!(timeout.contains("stopped-by=") && timeout.contains("timed out after"));
        assert!(timeout.contains("explicit timeout") && !timeout.contains("Do not restart it"));
        assert!(stopped);
        let last = calls[6]["messages"].to_string();
        assert!(last.contains("stopped-by=") && last.contains("partial output"));
        assert!(last.contains("Do not restart it"));
        assert!(calls[2]["messages"].to_string().contains("VCORE_CHAIN_OK"));
        let states: Vec<String> = sqlx::query_scalar("SELECT coalesce(json_extract(metadata_json,'$.waitState'),json_extract(metadata_json,'$.resumeReason'),'tool') FROM cowork_transcript WHERE thread_id='chain' AND sender_type='assistant' ORDER BY rowid")
            .fetch_all(db.pool()).await.unwrap();
        assert_eq!(states, ["tool", "tool", "background_process", "tool", "background_process", "tool", "background_process"]);
        tick(&state).await;
        assert!(!state.active_runs.lock().await.contains_key("chain"));
        server.abort();
    }

    fn job(id: &str) -> Job {
        Job {
            thread_id: "t".into(), session_id: id.into(), command: "cargo test".into(),
            started_at_ms: 0, stop_epoch: 0,
        }
    }

    #[test]
    fn waiting_for_a_user_decision_disarms_background_wakes() {
        let jobs = BackgroundJobs::default();
        let notify = jobs.notifier("t".into(), 0, ResumeScope::default());
        notify("build".into(), "track".into());
        jobs.queue_wake(&job("build"));
        assert!(!jobs.can_resume("t"));
        notify("answer".into(), "await_user".into());
        assert!(jobs.inner.lock().unwrap().pending_wake.is_empty());
        jobs.queue_wake(&job("build"));
        assert!(!jobs.can_resume("t"));
    }

    #[test]
    fn consumption_is_per_session_and_wake_is_single_use() {
        let jobs = BackgroundJobs::default();
        let notify = jobs.notifier("t".into(), 0, ResumeScope::default());
        for id in ["test", "build", "lint", "unrelated"] {
            notify(id.into(), "track".into());
        }
        jobs.queue_wake(&job("test"));
        notify("test".into(), "consumed".into());
        notify("lint".into(), "consumed".into());
        jobs.queue_wake(&job("lint"));
        notify("build".into(), "await_background".into());
        jobs.queue_wake(&job("unrelated"));
        assert!(!jobs.can_resume("t"));
        assert!(jobs.take_resume("t").is_none());
        jobs.queue_wake(&job("build"));
        assert!(jobs.can_resume("t"));
        assert!(jobs.take_resume("t").is_some());
        assert!(!jobs.can_resume("t"));
    }

    #[test]
    fn final_answer_preserves_early_late_and_concurrent_reports_once() {
        let jobs = BackgroundJobs::default();
        let notify = jobs.notifier("t".into(), 0, ResumeScope::default());
        for id in ["first", "second", "third", "read", "killed"] {
            notify(id.into(), "track".into());
        }
        notify("read".into(), "consumed".into());
        notify("killed".into(), "assistant_stop".into());
        for id in ["first", "second", "read", "killed"] {
            jobs.queue_wake(&job(id));
        }
        assert!(!jobs.can_resume("t"));
        notify("answer".into(), "complete".into());
        assert_eq!(jobs.take_resume("t").unwrap().1, ["first", "second"]);
        assert!(jobs.take_resume("t").is_none());
        notify("answer".into(), "complete".into());
        jobs.queue_wake(&job("third"));
        assert_eq!(jobs.take_resume("t").unwrap().1, ["third"]);
        assert!(jobs.take_resume("t").is_none());
    }

    #[test]
    fn early_exit_is_kept_but_stop_or_new_turn_invalidates_old_tasks() {
        let jobs = BackgroundJobs::default();
        let notify = jobs.notifier("t".into(), 0, ResumeScope::default());
        notify("test".into(), "track".into());
        jobs.queue_wake(&job("test"));
        notify("test".into(), "await_background".into());
        assert!(jobs.can_resume("t"));
        jobs.bump_stop_epoch("t");
        notify("stale".into(), "track".into());
        notify("stale".into(), "await_background".into());
        jobs.queue_wake(&job("stale"));
        assert!(!jobs.can_resume("t"));
    }
}
