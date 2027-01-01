
use super::*;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
struct Ticket {
    scope: ResumeScope,
    #[serde(default)]
    automatic: bool,
    process: Option<(u32, u64)>,
    command: String,
    started: i64,
}

// Store the jobs for the last assistant response in one row. The reports
// themselves remain system messages, including those written before shutdown.
pub(crate) async fn checkpoint(state: &AppState, thread: &str) -> anyhow::Result<()> {
    let (scope, ids) = {
        let inner = state.background_jobs.inner.lock().unwrap();
        let Some(scope) = inner.waiting.get(thread).cloned() else { return Ok(()) };
        let ids: Vec<String> = inner.eligible.get(thread).into_iter()
            .chain(inner.pending_wake.get(thread)).flatten().cloned().collect();
        (scope, ids)
    };
    let mut tickets = Vec::new();
    for id in ids {
        if !scope.dependency.is_empty() && scope.dependency != id { continue; }
        let info = state.terminals.get(&id).await.map(|s| s.snapshot());
        tickets.push(Ticket {
            process: info.as_ref().and_then(|i| i.pid).and_then(|pid| identity(pid).map(|birth| (pid, birth))),
            command: info.as_ref().map(command_of).unwrap_or_default(),
            started: info.as_ref().map(started_at_ms).unwrap_or_default(),
            automatic: scope.dependency.is_empty(),
            scope: ResumeScope { dependency: id, ..scope.clone() },
        });
    }
    if tickets.is_empty() { return Ok(()); }
    sqlx::query("INSERT OR REPLACE INTO cowork_background_inbox(thread_id, message_id, ticket)
        SELECT thread_id,id,? FROM cowork_transcript WHERE thread_id=? AND deleted_at IS NULL
        AND sender_type='assistant' ORDER BY rowid DESC LIMIT 1")
        .bind(serde_json::to_string(&tickets)?).bind(thread)
        .execute(state.db.pool()).await?;
    Ok(())
}

pub(crate) async fn clear(state: &AppState, thread: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM cowork_background_inbox WHERE thread_id=?")
        .bind(thread).execute(state.db.pool()).await?;
    Ok(())
}

pub(super) async fn recover(state: &AppState) -> anyhow::Result<()> {
    let rows: Vec<(String,String,String)> = sqlx::query_as(
        "SELECT thread_id,message_id,ticket FROM cowork_background_inbox")
        .fetch_all(state.db.pool()).await?;
    for (thread, message, raw) in rows {
        // Older builds saved a single explicitly parked job.
        let Ok(tickets) = serde_json::from_str::<Vec<Ticket>>(&raw)
            .or_else(|_| serde_json::from_str::<Ticket>(&raw).map(|one| vec![one]))
        else { continue };
        let runs = state.active_runs.lock().await;
        if runs.contains_key(&thread) || state.background_jobs.stop_epoch(&thread) != 0 { continue; }
        let latest: Option<String> = sqlx::query_scalar("SELECT id FROM cowork_transcript
            WHERE thread_id=? AND deleted_at IS NULL AND sender_type IN ('user','assistant')
            ORDER BY rowid DESC LIMIT 1").bind(&thread).fetch_optional(state.db.pool()).await?;
        if latest.as_deref() != Some(&message) {
            clear(state, &thread).await?;
            continue;
        }
        for ticket in tickets {
            recover_ticket(state, &thread, ticket).await?;
        }
        if !state.background_jobs.is_waiting(&thread) {
            clear(state, &thread).await?;
        }
    }
    Ok(())
}

async fn recover_ticket(state: &AppState, thread: &str, mut ticket: Ticket) -> anyhow::Result<()> {
    let id = ticket.scope.dependency.clone();
    let report: Option<String> = sqlx::query_scalar("SELECT coalesce(json_extract(metadata_json,'$.stoppedBy'),'')
        FROM cowork_transcript WHERE thread_id=? AND sender_type='system' AND deleted_at IS NULL
        AND json_extract(metadata_json,'$.kind')='background_process'
        AND json_extract(metadata_json,'$.processId')=? ORDER BY rowid DESC LIMIT 1")
        .bind(thread).bind(&id).fetch_optional(state.db.pool()).await?;
    if report.as_deref().is_some_and(|s| !matches!(s, "" | "user" | "timeout")) { return Ok(()); }
    let job = Job { session_id:id.clone(), thread_id:thread.into(), command:ticket.command,
        started_at_ms:ticket.started, stop_epoch:0 };
    let ready = report.is_some();
    let remote = id.starts_with("remote-") && sqlx::query_scalar::<_,bool>(
        "SELECT EXISTS(SELECT 1 FROM cowork_remote_jobs j JOIN remote_threads t ON t.thread=j.thread AND t.remote=j.remote AND t.folder=j.folder WHERE j.id=? AND j.thread=? AND j.delivered=0)"
    ).bind(&id).bind(thread).fetch_one(state.db.pool()).await?;
    if !ready && !remote && !ticket.process.is_some_and(|(pid, birth)| identity(pid) == Some(birth)) {
        finish_job(state, &job, None, "Process unavailable after restart. Verify its result before continuing.", Some("unavailable")).await;
        return Ok(());
    }
    {
        let mut inner = state.background_jobs.inner.lock().unwrap();
        if inner.stop_epochs.get(thread).copied().unwrap_or_default() != 0 { return Ok(()); }
        if ticket.automatic { ticket.scope.dependency.clear(); }
        inner.waiting.insert(thread.into(), ticket.scope);
        inner.eligible.entry(thread.into()).or_default().insert(id);
    }
    if ready {
        state.background_jobs.queue_wake(&job);
    } else if let Some((pid,birth)) = ticket.process {
        let state = state.clone();
        tokio::spawn(async move {
            loop {
                if state.background_jobs.stop_epoch(&job.thread_id) != 0 { return; }
                if identity(pid) != Some(birth) { break; }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            finish_job(&state,&job,None,"Recovered process ended. Exit status and output unavailable. Verify artifacts before drawing conclusions.",None).await;
        });
    }
    Ok(())
}

// Never attach to, signal or restart a process by PID alone.
#[cfg(windows)]
fn identity(pid: u32) -> Option<u64> {
    use windows_sys::Win32::{Foundation::{CloseHandle, FILETIME}, System::Threading::*};
    // SAFETY: query-only handle, valid out pointers, closed on every successful open.
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() { return None; }
        let mut times = [FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 }; 4];
        let ok = GetProcessTimes(h, &mut times[0], &mut times[1], &mut times[2], &mut times[3]);
        CloseHandle(h);
        (ok != 0 && times[1].dwLowDateTime == 0 && times[1].dwHighDateTime == 0)
            .then_some(((times[0].dwHighDateTime as u64) << 32) | times[0].dwLowDateTime as u64)
    }
}

#[cfg(not(windows))]
fn identity(pid: u32) -> Option<u64> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let mut fields = stat.rsplit_once(')')?.1.split_whitespace();
    if fields.next()? == "Z" { return None; }
    fields.nth(18)?.parse().ok()
}
