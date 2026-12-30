use anyhow::{anyhow, Result};
use chrono::Utc;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::{broadcast, RwLock};
use uuid::Uuid;

const SCROLLBACK_LIMIT_BYTES: usize = 64 * 1024;
const BROADCAST_CAPACITY: usize = 256;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellProfile {
    pub id: String,
    pub name: String,
    pub path: String,
    pub args: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSessionInfo {
    pub id: String,
    pub thread_id: Option<String>,
    pub background: bool,
    pub command_run: bool,
    /// Who created this session - drives the panel/chat split (cowork web
    /// parity): `chat_background` (detached `run_command`/`terminal_run
    /// background:true`, a chat `run_task` with `detach:true`, or a session
    /// the user moved to the background from chat) belongs to the chat strip
    /// only; `chat` (foreground agent one-shots) is hidden from the panel;
    /// `panel` (interactive shells, panel tasks/jobs, `terminal create`,
    /// agent `run_task` without detach) is what the Terminal panel shows.
    pub origin: String,
    pub ended_at: Option<String>,
    pub pid: Option<u32>,
    pub shell: String,
    pub cwd: String,
    pub title: String,
    pub task_label: Option<String>,
    pub command: Option<String>,
    pub created_at: String,
    pub focused_by_agent: bool,
    pub exited: bool,
    pub exit_code: Option<i32>,
}

#[derive(Default)]
struct History {
    bytes: VecDeque<u8>,
    offset: u64,
    cursor: u64,
}

pub struct PtySession {
    pub focus_ack: tokio::sync::Notify,
    pub info: Mutex<TerminalSessionInfo>,
    master: Option<Mutex<Box<dyn MasterPty + Send>>>,
    timed_out: AtomicBool,
    finished: tokio::sync::Notify,
    writer: Mutex<Box<dyn Write + Send>>,
    scrollback: Mutex<History>,
    tx: broadcast::Sender<Vec<u8>>,
    killer: Mutex<Option<Box<dyn portable_pty::ChildKiller + Send + Sync>>>,
    /// Set when the user clicks "Report now": the agent's foreground wait ends
    /// while the command keeps running in its PTY.
    release_wait: AtomicBool,
}

impl PtySession {
    pub fn snapshot(&self) -> TerminalSessionInfo {
        self.info.lock().expect("info lock").clone()
    }

    pub fn subscribe(&self) -> (Vec<u8>, broadcast::Receiver<Vec<u8>>) {
        let history = self.scrollback.lock().expect("scrollback lock");
        (history.bytes.iter().copied().collect(), self.tx.subscribe())
    }

    pub fn offset(&self) -> u64 {
        self.scrollback.lock().unwrap().offset
    }

    pub fn release_wait(&self) {
        self.release_wait.store(true, Ordering::SeqCst);
    }

    pub fn wait_released(&self) -> bool {
        self.release_wait.load(Ordering::SeqCst)
    }

    /// Raw PTY frames for a remote xterm. Independent of the assistant read cursor.
    pub fn raw_since(&self,since:u64)->(Vec<u8>,u64){
        let h=self.scrollback.lock().unwrap();
        let base=h.offset-h.bytes.len() as u64;
        let start=since.clamp(base,h.offset);
        let data=h.bytes.iter().skip((start-base) as usize).take(65536).copied().collect::<Vec<_>>();
        let next=start+data.len() as u64;
        (data,next)
    }

    pub fn read_output(&self, since: Option<u64>, max_chars: usize, consume: bool) -> serde_json::Value {
        let (bytes, offset, dropped) = {
            let mut h = self.scrollback.lock().unwrap();
            let base = h.offset - h.bytes.len() as u64;
            let from = since.unwrap_or(h.cursor).min(h.offset);
            let bytes = h
                .bytes
                .iter()
                .skip(from.saturating_sub(base) as usize)
                .copied()
                .collect::<Vec<_>>();
            if consume {
                h.cursor = h.offset;
            }
            (bytes, h.offset, from < base)
        };
        static ESC: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        let ansi = ESC.get_or_init(|| {
            regex::Regex::new(
                r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|.)|[\x00-\x08\x0b-\x0d\x0e-\x1f]",
            )
            .unwrap()
        });
        let raw = String::from_utf8_lossy(&bytes);
        let text = ansi.replace_all(&raw, "");
        let start = text
            .char_indices()
            .rev()
            .nth(max_chars.saturating_sub(1))
            .map(|(i, _)| i)
            .unwrap_or(0);
        let info = self.snapshot();
        serde_json::json!({"sessionId":info.id,"output":&text[start..],"offset":offset,"truncated":dropped || start>0,
            "running":!info.exited,"timedOut":self.timed_out(),"exitCode":info.exit_code,"background":info.background,"interactive":!info.command_run})
    }

    pub fn detach(&self) -> Result<TerminalSessionInfo> {
        let mut info = self.info.lock().unwrap();
        anyhow::ensure!(info.command_run && !info.exited, "No active command");
        info.background = true;
        // Moving a command to the background moves it to the chat strip only:
        // it leaves the Terminal panel tabs (cowork web parity - the strip is
        // backed by the separate processes registry there).
        info.origin = "chat_background".into();
        Ok(info.clone())
    }

    pub fn write_input(&self, data: &[u8]) -> Result<()> {
        anyhow::ensure!(self.master.is_some(), "Command has no interactive stdin");
        let mut w = self.writer.lock().map_err(|_| anyhow!("writer lock poisoned"))?;
        w.write_all(data)?;
        w.flush()?;
        Ok(())
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        let c = cols.clamp(10, 500);
        let r = rows.clamp(4, 200);
        let m = self.master.as_ref().ok_or_else(|| anyhow!("Command has no PTY"))?.lock().map_err(|_| anyhow!("master lock poisoned"))?;
        m.resize(PtySize {
            rows: r,
            cols: c,
            pixel_width: 0,
            pixel_height: 0,
        })?;
        Ok(())
    }

    pub fn set_focused_by_agent(&self, focused: bool) {
        if let Ok(mut guard) = self.info.lock() {
            guard.focused_by_agent = focused;
        }
    }

    pub fn timed_out(&self) -> bool {
        self.timed_out.load(Ordering::Acquire)
    }

    pub fn arm_timeout(self: &Arc<Self>, duration: std::time::Duration) {
        let session = self.clone();
        tokio::spawn(async move {
            if tokio::time::timeout(duration, session.finished.notified()).await.is_err() {
                // Windows taskkill can block while terminating the process tree.
                let _ = tokio::task::spawn_blocking(move || session.stop(true)).await;
            }
        });
    }

    pub fn terminate(&self) {
        self.stop(false);
    }

    fn stop(&self, timeout: bool) {
        if let Ok(mut guard) = self.killer.lock() {
            if let Some(mut killer) = guard.take() {
                let info = self.snapshot();
                if info.exited {
                    return;
                }
                self.timed_out.store(timeout, Ordering::Release);
                #[cfg(unix)]
                if self.master.is_none() {
                    if let Some(pid) = info.pid {
                        let _ = std::process::Command::new("/bin/kill")
                            .args(["-KILL", "--", &format!("-{pid}")])
                            .output();
                    }
                }
                #[cfg(windows)]
                if let Some(pid) = info.pid {
                    use std::os::windows::process::CommandExt;
                    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
                    let _ = std::process::Command::new(PathBuf::from(root).join(r"System32\taskkill.exe"))
                        .args(["/PID", &pid.to_string(), "/T", "/F"])
                        .creation_flags(vcore_core::CREATE_NO_WINDOW)
                        .output();
                }
                let _ = killer.kill();
            }
        }
    }
}

#[derive(Default)]
pub struct TerminalManager {
    sessions: RwLock<HashMap<String, Arc<PtySession>>>,
}

impl std::fmt::Debug for TerminalManager {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TerminalManager").finish_non_exhaustive()
    }
}

impl TerminalManager {
    pub fn new() -> Self {
        Self {
            sessions: RwLock::new(HashMap::new()),
        }
    }

    pub fn list_shells() -> Vec<ShellProfile> {
        let mut shells = Vec::new();
        #[cfg(windows)]
        {
            if which_exists("pwsh.exe") {
                shells.push(ShellProfile {
                    id: "pwsh".into(),
                    name: "PowerShell 7".into(),
                    path: "pwsh.exe".into(),
                    args: vec!["-NoLogo".into()],
                });
            }
            if which_exists("powershell.exe") || shells.is_empty() {
                shells.push(ShellProfile {
                    id: "powershell".into(),
                    name: "Windows PowerShell".into(),
                    path: "powershell.exe".into(),
                    args: vec!["-NoLogo".into()],
                });
            }
            shells.push(ShellProfile {
                id: "cmd".into(),
                name: "Command Prompt".into(),
                path: "cmd.exe".into(),
                args: vec![],
            });
            for git_bash in [
                r"C:\Program Files\Git\bin\bash.exe",
                r"C:\Program Files (x86)\Git\bin\bash.exe",
            ] {
                if Path::new(git_bash).exists() {
                    shells.push(ShellProfile {
                        id: "git-bash".into(),
                        name: "Git Bash".into(),
                        path: git_bash.into(),
                        args: vec!["--login".into(), "-i".into()],
                    });
                    break;
                }
            }
        }
        #[cfg(not(windows))]
        {
            for (id, name, path) in [
                ("zsh", "Zsh", "/bin/zsh"),
                ("bash", "Bash", "/bin/bash"),
                ("sh", "POSIX sh", "/bin/sh"),
            ] {
                if Path::new(path).exists() {
                    shells.push(ShellProfile {
                        id: id.into(),
                        name: name.into(),
                        path: path.into(),
                        args: vec![],
                    });
                }
            }
        }
        shells
    }

    pub async fn list_sessions(&self) -> Vec<TerminalSessionInfo> {
        let guard = self.sessions.read().await;
        let mut out: Vec<_> = guard.values().map(|s| s.snapshot()).collect();
        out.sort_by(|a, b| a.created_at.cmp(&b.created_at));
        out
    }

    pub async fn get(&self, id: &str) -> Option<Arc<PtySession>> {
        self.sessions.read().await.get(id).cloned()
    }

    pub async fn create_session(
        &self,
        cwd: PathBuf,
        shell_id: Option<&str>,
        cols: u16,
        rows: u16,
        command_override: Option<&str>,
        task_label: Option<String>,
        thread_id: Option<String>,
        background: bool,
        origin: &str,
    ) -> Result<Arc<PtySession>> {
        let shells = Self::list_shells();
        let profile = match shell_id.filter(|s| !s.is_empty()) {
            Some(id) => shells.iter().find(|s| s.id == id || s.path == id),
            None => shells.first(),
        }
        .ok_or_else(|| anyhow!("requested shell not available"))?;
        anyhow::ensure!(cwd.is_dir(), "Terminal working directory not found");
        #[cfg(windows)]
        let resolved_cwd = {
            let s = cwd.to_string_lossy();
            if let Some(unc) = s.strip_prefix(r"\\?\UNC\") {
                PathBuf::from(format!(r"\\{unc}"))
            } else if let Some(stripped) = s.strip_prefix(r"\\?\") {
                PathBuf::from(stripped)
            } else {
                cwd
            }
        };
        #[cfg(not(windows))]
        let resolved_cwd = cwd;
        let mut sessions = self.sessions.write().await;
        let mut finished = Vec::new();
        let mut live = 0;
        for sess in sessions.values() {
            let info = sess.snapshot();
            if info.thread_id == thread_id {
                if info.exited {
                    finished.push((info.created_at, info.id));
                } else {
                    live += 1;
                }
            }
        }
        anyhow::ensure!(live < 24, "Close an active terminal first (24 per thread)");
        finished.sort();
        for (_, id) in finished.iter().rev().skip(19) {
            sessions.remove(id);
        }

        let noninteractive = command_override.is_some() && matches!(origin, "chat" | "chat_background");
        #[cfg(windows)]
        let executable = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
            .map(|dir| dir.join(&profile.path))
            .find(|path| path.is_file())
            .unwrap_or_else(|| PathBuf::from(&profile.path));
        #[cfg(not(windows))]
        let executable = &profile.path;
        let mut cmd = CommandBuilder::new(executable);
        if let Some(script) = command_override {
            match profile.id.as_str() {
                "cmd" => {
                    cmd.args(["/D", "/C", script]);
                }
                "pwsh" | "powershell" => {
                    cmd.args(["-NoLogo", "-NoProfile"]);
                    let prefix = if noninteractive {
                        cmd.arg("-NonInteractive");
                        "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n"
                    } else {
                        ""
                    };
                    cmd.arg("-Command");
                    cmd.arg(format!(
                        "{prefix}{script}\nif (!$?) {{ if ($LASTEXITCODE) {{ exit $LASTEXITCODE }}; exit 1 }}"
                    ));
                }
                _ => {
                    cmd.args(["-c", script]);
                }
            }
        } else {
            cmd.args(&profile.args);
        }
        cmd.cwd(&resolved_cwd);
        // OpenCode parity (shell.ts NON_INTERACTIVE_ENV): agent command runs
        // (foreground one-shots, background jobs, workspace tasks) must never
        // enter interactive mode - a real TTY makes git/less hang forever on
        // the pager prompt (":") and the background watcher never sees an
        // exit. TERM=dumb + cat pagers keep output flowing and exit codes
        // real. Interactive shells the user opens (command_override == None)
        // keep the full terminal environment untouched.
        if command_override.is_some() {
            for (key, value) in [
                ("TERM", "dumb"),
                ("NO_COLOR", "1"),
                ("COLORTERM", ""),
                ("PAGER", "cat"),
                ("GIT_PAGER", "cat"),
                ("GH_PAGER", "cat"),
                ("GIT_TERMINAL_PROMPT", "0"),
                ("GIT_EDITOR", "false"),
                ("GIT_SEQUENCE_EDITOR", "false"),
                ("DEBIAN_FRONTEND", "noninteractive"),
                ("CARGO_TERM_PROGRESS_WHEN", "never"),
                ("PIP_NO_INPUT", "1"),
                ("PIP_PROGRESS_BAR", "off"),
            ] {
                cmd.env(key, value);
            }
        } else {
            cmd.env("TERM", "xterm-256color");
        }

        let mut child: Box<dyn portable_pty::Child + Send + Sync>;
        let mut reader: Box<dyn Read + Send>;
        let writer: Box<dyn Write + Send>;
        let master;
        if noninteractive {
            // A PTY makes npm see a human at stdin, even with TERM=dumb.
            // Merge both output streams before spawning to preserve their order.
            let (rx, tx) = std::io::pipe()?;
            let argv = cmd.get_argv();
            let mut process = std::process::Command::new(&argv[0]);
            process.args(&argv[1..])
                .current_dir(&resolved_cwd)
                .envs(cmd.iter_extra_env_as_str())
                .stdin(std::process::Stdio::null())
                .stdout(tx.try_clone()?)
                .stderr(tx);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                process.creation_flags(vcore_core::CREATE_NO_WINDOW);
            }
            #[cfg(unix)]
            {
                use std::os::unix::process::CommandExt;
                process.process_group(0);
            }
            child = Box::new(process.spawn()?);
            reader = Box::new(rx);
            writer = Box::new(std::io::sink());
            master = None;
        } else {
            let pair = native_pty_system().openpty(PtySize {
                rows: rows.clamp(4, 200),
                cols: cols.clamp(10, 500),
                pixel_width: 0,
                pixel_height: 0,
            })?;
            child = pair.slave.spawn_command(cmd)?;
            reader = pair.master.try_clone_reader()?;
            writer = pair.master.take_writer()?;
            master = Some(Mutex::new(pair.master));
        }
        let pid = child.process_id();
        let killer = child.clone_killer();
        let (tx, _) = broadcast::channel::<Vec<u8>>(BROADCAST_CAPACITY);
        let id = Uuid::now_v7().to_string();
        let title = task_label.clone().unwrap_or_else(|| profile.name.clone());

        let session = Arc::new(PtySession {
            focus_ack: tokio::sync::Notify::new(),
            info: Mutex::new(TerminalSessionInfo {
                id: id.clone(),
                pid,
                thread_id,
                command_run: command_override.is_some(),
                background,
                origin: origin.to_string(),
                ended_at: None,
                shell: profile.id.clone(),
                cwd: resolved_cwd.to_string_lossy().to_string(),
                title,
                task_label,
                command: command_override.map(ToString::to_string),
                created_at: Utc::now().to_rfc3339(),
                focused_by_agent: false,
                exited: false,
                exit_code: None,
            }),
            master,
            timed_out: AtomicBool::new(false),
            finished: tokio::sync::Notify::new(),
            writer: Mutex::new(writer),
            scrollback: Mutex::new(History::default()),
            tx,
            killer: Mutex::new(Some(killer)),
            release_wait: AtomicBool::new(false),
        });

        let (drained, drain_rx) = std::sync::mpsc::channel();
        let session_read = Arc::downgrade(&session);
        std::thread::Builder::new()
            .name(format!("pty-read-{}", &id[..8.min(id.len())]))
            .spawn(move || {
                let mut buf = [0u8; 8192];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            let Some(session_read) = session_read.upgrade() else {
                                break;
                            };
                            let chunk = buf[..n].to_vec();
                            if let Some(new_cwd) = parse_osc_cwd(&chunk) {
                                if let Ok(mut guard) = session_read.info.lock() {
                                    guard.cwd = new_cwd;
                                }
                            }
                            if let Ok(mut sb) = session_read.scrollback.lock() {
                                sb.offset += chunk.len() as u64;
                                sb.bytes.extend(&chunk);
                                let excess = sb.bytes.len().saturating_sub(SCROLLBACK_LIMIT_BYTES);
                                sb.bytes.drain(..excess);
                                let _ = session_read.tx.send(chunk);
                            };
                        }
                        Err(_) => break,
                    }
                }
                let _ = drained.send(());
            })?;
        let waiter = session.clone();
        std::thread::Builder::new()
            .name(format!("pty-wait-{}", &id[..8]))
            .spawn(move || {
                let exit_code = child.wait().ok().map(|s| s.exit_code() as i32);
                waiter.finished.notify_one();
                // The process may exit before ConPTY flushes its final output.
                // Some PTYs keep the read pipe open until the master closes.
                let _ = drain_rx.recv_timeout(std::time::Duration::from_millis(100));
                if let Ok(mut guard) = waiter.info.lock() {
                    guard.ended_at = Some(Utc::now().to_rfc3339());
                    guard.exited = true;
                    guard.exit_code = exit_code;
                }
            })?;

        sessions.insert(id, session.clone());
        Ok(session)
    }

    pub async fn focus_session(&self, id: &str, focused: bool) -> Result<TerminalSessionInfo> {
        let sess = self
            .get(id)
            .await
            .ok_or_else(|| anyhow!("terminal session not found"))?;
        sess.set_focused_by_agent(focused);
        Ok(sess.snapshot())
    }

    pub async fn kill_session(&self, id: &str) -> Result<()> {
        let sess = self
            .sessions
            .write()
            .await
            .remove(id)
            .ok_or_else(|| anyhow!("terminal session not found"))?;
        sess.terminate();
        Ok(())
    }
}

fn which_exists(bin: &str) -> bool {
    let Some(path_var) = std::env::var_os("PATH") else {
        return false;
    };
    std::env::split_paths(&path_var).any(|dir| dir.join(bin).exists())
}

/// Parses OSC 7 working-directory escapes (`\x1b]7;file://host/path\x07` or `\x1b\\`).
pub fn parse_osc_cwd(chunk: &[u8]) -> Option<String> {
    let text = std::str::from_utf8(chunk).ok()?;
    let idx = text.find("\x1b]7;file://")?;
    let rest = &text[idx + 11..];
    let end = rest.find('\x07').or_else(|| rest.find("\x1b\\"))?;
    let host_and_path = &rest[..end];
    let slash = host_and_path.find('/')?;
    let raw_path = &host_and_path[slash..];
    let decoded = raw_path.replace("%20", " ");
    #[cfg(windows)]
    let normalized = decoded.trim_start_matches('/').replace('/', "\\");
    #[cfg(not(windows))]
    let normalized = decoded;
    if normalized.is_empty() {
        None
    } else {
        Some(normalized)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_available_shells_and_parses_osc7() {
        let shells = TerminalManager::list_shells();
        assert!(!shells.is_empty());
        let sample = b"\x1b]7;file://localhost/C:/Projects/VCORE%20DESKTOP\x07";
        let cwd = parse_osc_cwd(sample).expect("osc7 cwd");
        assert!(cwd.contains("VCORE DESKTOP"));
    }
}
