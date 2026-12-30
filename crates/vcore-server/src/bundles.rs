use crate::{channels, team_routes, AppError, AppState};
use anyhow::{bail, ensure, Context, Result};
use axum::{
    body::Body,
    extract::{Path, State},
    response::Response,
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::{Path as FsPath, PathBuf},
    process::Stdio,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
    sync::Mutex,
};
use tokio_util::io::ReaderStream;

const FILES: [(&str, &str); 3] = [
    ("vcore-workspace.exe", "vcore-workspace.version.json"),
    (
        "vcore-agent-linux-x64.tar.gz",
        "vcore-agent-linux-x64.version.json",
    ),
    (
        "vcore-agent-win32-x64.zip",
        "vcore-agent-win32-x64.version.json",
    ),
];
const TARGET_IDS: [&str; 3] = ["windows-workspace", "linux-agent", "windows-agent"];
const TARGET_LABELS: [&str; 3] = [
    "Windows desktop app (portable EXE)",
    "Linux x64 SSH agent",
    "Windows x64 SSH agent",
];
const NODE_DOWNLOAD_URL: &str = "https://nodejs.org/en/download";
const NODE_WINGET: &str = "winget install OpenJS.NodeJS.LTS";
const NODE_REQUIRED: &str = "Node.js 22 LTS or newer";

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentBuildJob {
    pub id: String,
    pub target: String,
    pub status: String,
    pub percent: u8,
    pub phase: String,
    pub log: Vec<String>,
    pub error: Option<String>,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub generated: Vec<String>,
}

pub type AgentBuildJobs = Arc<Mutex<HashMap<String, AgentBuildJob>>>;

#[derive(Debug, Deserialize)]
struct AgentBuildReq {
    target: String,
}

/// Folder shipped inside the app resources with the remote-workspace builder
/// snapshot (scripts, agent sources, conversion worker sources).
fn bundled_source_dir() -> Result<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(raw) = std::env::var_os("VCORE_REMOTE_BUILDER_DIR") {
        candidates.push(PathBuf::from(raw));
    }
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest.join("../../resources/remote-workspace-builder"));
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("remote-workspace-builder"));
            candidates.push(dir.join("resources/remote-workspace-builder"));
            candidates.push(dir.join("../Resources/remote-workspace-builder"));
        }
    }
    for candidate in candidates {
        if candidate.join("scripts/build/build-agent.js").is_file() {
            return Ok(candidate);
        }
    }
    bail!(
        "Bundled remote-workspace builder is missing from this app install. Reinstall VCORE Cowork Desktop."
    )
}

fn copy_tree_overwrite(src: &FsPath, dst: &FsPath) -> Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_tree_overwrite(&from, &to)?;
        } else if entry.file_type()?.is_file() {
            std::fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

/// Copies the bundled builder snapshot into the writable app data dir. This
/// keeps generated deps/artifacts out of Program Files while still updating
/// scripts and sources whenever the app itself is updated.
fn stage_bundled_source(data_dir: &FsPath) -> Result<PathBuf> {
    let bundled = bundled_source_dir()?;
    let staged = data_dir.join("remote-workspace-builder");
    copy_tree_overwrite(&bundled, &staged)
        .with_context(|| format!("Could not stage builder source into {}", staged.display()))?;
    Ok(staged)
}

fn stage_artifact_runtime(staged: &FsPath) -> Result<()> {
    let bundled = bundled_source_dir()?;
    let resources = bundled.parent().context("Missing resource directory")?;
    let runtime = staged.join("artifact-desktop");
    copy_tree_overwrite(&resources.join("artifacts"), &runtime.join("artifacts"))?;
    copy_tree_overwrite(&bundled.join("tools/artifact-runtime"), &runtime.join("remote-workspace-builder/tools/artifact-runtime"))?;
    let packaged = resources.join("agent-modules");
    let modules = if packaged.is_dir() { packaged } else { resources.join("../ui/node_modules") };
    for package in ["typescript", "@types/node", "undici-types"] {
        copy_tree_overwrite(&modules.join(package), &runtime.join("agent-modules").join(package))?;
    }
    let ts_native = modules.join("@typescript");
    if ts_native.is_dir() {
        copy_tree_overwrite(&ts_native, &runtime.join("agent-modules").join("@typescript"))?;
    }
    Ok(())
}

async fn bundles_dir(s: &AppState) -> PathBuf {
    s.config.read().await.data_dir.join("remote-agents")
}

async fn metadata(s: &AppState, i: usize) -> Result<Value> {
    let dir = bundles_dir(s).await;
    let (file, manifest) = FILES[i];
    let mut data: Value = serde_json::from_slice(&tokio::fs::read(dir.join(manifest)).await?)?;
    data["name"] = json!(file);
    data["bytes"] = json!(tokio::fs::metadata(dir.join(file)).await?.len());
    Ok(data)
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/agents", get(index).post(share))
        .route("/api/agents/preflight", get(preflight_status))
        .route("/api/agents/build", post(start_build))
        .route("/api/agents/build/:job_id", get(get_build))
        .route("/api/agents/download/:file", get(download))
        .route("/api/agents/:id/inspect", post(inspect))
        .route("/api/agents/:id/update", post(update))
}
fn bad(e: impl std::fmt::Display) -> AppError {
    AppError::bad_request(e.to_string())
}
fn version_at_least(remote: &str, required: &str) -> bool {
    let parse = |value: &str| -> Vec<u64> {
        value
            .split('.')
            .map(|part| part.trim().parse::<u64>().unwrap_or(0))
            .collect()
    };
    let (a, b) = (parse(remote), parse(required));
    for i in 0..a.len().max(b.len()) {
        let x = *a.get(i).unwrap_or(&0);
        let y = *b.get(i).unwrap_or(&0);
        if x != y {
            return x > y;
        }
    }
    !remote.trim().is_empty()
}

pub async fn download(
    State(s): State<AppState>,
    Path(file): Path<String>,
) -> Result<Response, AppError> {
    if !FILES.iter().any(|(name, _)| *name == file) {
        return Err(bad("Unknown bundle"));
    }
    let f = tokio::fs::File::open(bundles_dir(&s).await.join(&file))
        .await
        .map_err(bad)?;
    Response::builder()
        .header("Content-Type", "application/octet-stream")
        .header("Content-Length", f.metadata().await.map_err(bad)?.len())
        .header(
            "Content-Disposition",
            format!("attachment; filename=\"{file}\""),
        )
        .body(Body::from_stream(ReaderStream::new(f)))
        .map_err(bad)
}
async fn index(State(s): State<AppState>) -> Result<Json<Value>, AppError> {
    let dir = bundles_dir(&s).await;
    let mut files = vec![];
    let mut targets = vec![];
    for i in 0..FILES.len() {
        let (file, _) = FILES[i];
        let meta = metadata(&s, i).await.ok();
        if let Some(data) = &meta {
            files.push(data.clone());
        }
        targets.push(json!({
            "id": TARGET_IDS[i],
            "label": TARGET_LABELS[i],
            "file": file,
            "present": meta.is_some(),
            "version": meta.as_ref().and_then(|v| v.get("version")).cloned().unwrap_or(Value::Null),
            "bytes": meta.as_ref().and_then(|v| v.get("bytes")).cloned().unwrap_or(Value::Null),
            "sha256": meta.as_ref().and_then(|v| v.get("sha256")).cloned().unwrap_or(Value::Null),
        }));
    }
    let rows:Vec<(String,String,String)>=sqlx::query_as("SELECT t.id,t.name,c.root FROM channel_shares c JOIN cowork_teams t ON c.team=t.id WHERE c.agent_only=1").fetch_all(s.db.pool()).await?;
    let port = s.network.lock().await.port;
    let data_dir = s.config.read().await.data_dir.clone();
    let dpcore = stage_bundled_source(&data_dir);
    Ok(Json(json!({
        "files": files,
        "targets": targets,
        "bundlesDir": dir.to_string_lossy(),
        "sourceAvailable": dpcore.is_ok(),
        "sourcePath": dpcore.as_ref().ok().map(|p| p.to_string_lossy().to_string()),
        "sourceError": dpcore.as_ref().err().map(|e| e.to_string()),
        "shares": rows,
        "host": s.config.read().await.mode == vcore_core::AppMode::Host,
        "addresses": channels::addresses().iter().map(|ip| format!("{ip}:{port}")).collect::<Vec<_>>()
    })))
}
async fn update_job(jobs: &AgentBuildJobs, id: &str, f: impl FnOnce(&mut AgentBuildJob)) {
    let mut map = jobs.lock().await;
    if let Some(job) = map.get_mut(id) {
        f(job);
    }
}
async fn log_job(jobs: &AgentBuildJobs, id: &str, line: impl Into<String>) {
    let text = line.into();
    update_job(jobs, id, |job| {
        for part in text.lines() {
            job.log.push(part.to_string());
        }
        if job.log.len() > 240 {
            let drop_n = job.log.len() - 200;
            job.log.drain(0..drop_n);
        }
    })
    .await;
}
fn parse_major_version(raw: &str) -> Option<u64> {
    raw.trim()
        .trim_start_matches('v')
        .split('.')
        .next()?
        .parse::<u64>()
        .ok()
}

async fn probe_tool(program: &str, args: &[&str]) -> std::result::Result<String, String> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    match cmd.output().await {
        Ok(out) if out.status.success() => {
            let text = String::from_utf8_lossy(&out.stdout);
            let first = text.lines().next().unwrap_or("").trim().to_string();
            if first.is_empty() {
                Err(format!("{program} returned no version"))
            } else {
                Ok(first)
            }
        }
        Ok(out) => Err(format!(
            "{program} exited with {}",
            out.status
                .code()
                .map(|c| c.to_string())
                .unwrap_or_else(|| "no status".into())
        )),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Err(format!("{program} was not found on PATH"))
        }
        Err(e) => Err(format!("Could not run {program}: {e}")),
    }
}

fn missing_node_files(root: &FsPath, rels: &[&str]) -> Vec<String> {
    rels.iter()
        .filter(|rel| !root.join(rel).is_file())
        .map(|rel| rel.to_string())
        .collect()
}

fn install_command_for(root: &FsPath) -> String {
    format!("cd /d \"{}\" && npm install", root.display())
}

/// Check the host-side tools needed for local agent builds. Called by the UI
/// before enabling a build and by `start_build` so a missing Node/npm/deps
/// becomes an actionable message with a download link instead of a raw
/// spawn failure inside a build job.
async fn preflight_report(data_dir: &FsPath) -> Value {
    let node_probe = probe_tool("node", &["--version"]).await;
    let node_version = node_probe.as_ref().ok().cloned();
    let (node_ok, node_error) = match &node_probe {
        Ok(v) => match parse_major_version(v) {
            Some(major) if major >= 22 => (true, None),
            Some(_) => (
                false,
                Some(format!("{NODE_REQUIRED} is required (found Node {v}).")),
            ),
            None => (false, Some(format!("Could not parse Node version from '{v}'."))),
        },
        Err(e) => (false, Some(format!("Node.js was not found on PATH ({e})."))),
    };

    let npm_program = if cfg!(windows) { "npm.cmd" } else { "npm" };
    let npm_probe = probe_tool(npm_program, &["--version"]).await;
    let (npm_ok, npm_version, npm_error) = match &npm_probe {
        Ok(v) => (true, Some(v.clone()), None),
        Err(e) => (
            false,
            None,
            Some(format!(
                "npm was not found on PATH ({e}). It is included with the Node.js installer."
            )),
        ),
    };

    let dpcore = stage_bundled_source(data_dir);
    let source_path = dpcore
        .as_ref()
        .ok()
        .map(|p| p.to_string_lossy().to_string());
    let source_error = dpcore.as_ref().err().map(|e| e.to_string());
    let source_ok = dpcore.is_ok();

    let (dpcore_missing, dpcore_install) = match &dpcore {
        Ok(root) => (
            missing_node_files(
                root,
                &[
                    "node_modules/esbuild/package.json",
                    "node_modules/sharp/package.json",
                    "node_modules/@napi-rs/canvas/package.json",
                ],
            ),
            Some(install_command_for(root)),
        ),
        Err(_) => (Vec::new(), None),
    };
    // The builder dependencies are provisioned automatically on the first
    // build, so only an absent Node/npm/source blocks preflight.
    let auto_install_root = !dpcore_missing.is_empty() && node_ok && npm_ok && source_ok;
    let dpcore_deps_ok = source_ok && (dpcore_missing.is_empty() || auto_install_root);

    let (workspace_missing, workspace_install) = match &dpcore {
        Ok(root) => {
            let app = root.join("apps/desktop/remote-workspace");
            (
                missing_node_files(
                    &app,
                    &[
                        "node_modules/electron-builder/package.json",
                        "node_modules/electron/package.json",
                        "node_modules/playwright-core/package.json",
                    ],
                ),
                Some(install_command_for(&app)),
            )
        }
        Err(_) => (Vec::new(), None),
    };
    let auto_install_workspace = !workspace_missing.is_empty() && node_ok && npm_ok && source_ok;
    let workspace_deps_ok = source_ok && (workspace_missing.is_empty() || auto_install_workspace);

    let core_ok = node_ok && npm_ok && source_ok;
    json!({
        "ok": core_ok,
        "checkedAt": chrono::Utc::now().to_rfc3339(),
        "nodeDownloadUrl": NODE_DOWNLOAD_URL,
        "nodeWinget": NODE_WINGET,
        "recommendedNode": NODE_REQUIRED,
        "node": {
            "ok": node_ok,
            "version": node_version,
            "required": NODE_REQUIRED,
            "error": node_error,
            "downloadUrl": NODE_DOWNLOAD_URL,
            "winget": NODE_WINGET,
        },
        "npm": {
            "ok": npm_ok,
            "version": npm_version,
            "error": npm_error,
        },
        "source": {
            "ok": source_ok,
            "path": source_path,
            "error": source_error,
        },
        "dpcoreDeps": {
            "ok": dpcore_deps_ok,
            "missing": dpcore_missing,
            "installCommand": dpcore_install,
            "autoInstall": auto_install_root,
        },
        "workspaceDeps": {
            "ok": workspace_deps_ok,
            "missing": workspace_missing,
            "installCommand": workspace_install,
            "requiredFor": ["windows-workspace"],
            "autoInstall": auto_install_workspace,
        }
    })
}

async fn preflight_status(State(s): State<AppState>) -> Json<Value> {
    let data_dir = s.config.read().await.data_dir.clone();
    Json(preflight_report(&data_dir).await)
}

fn preflight_issues(report: &Value, target: &str) -> Vec<String> {
    let mut issues = Vec::new();
    if report["node"]["ok"].as_bool() != Some(true) {
        issues.push(format!(
            "Node.js: {}. Install {} (includes npm) from {} or run `{}`.",
            report["node"]["error"]
                .as_str()
                .unwrap_or("Node.js is required on this computer to build agents locally"),
            NODE_REQUIRED,
            NODE_DOWNLOAD_URL,
            NODE_WINGET
        ));
    }
    if report["npm"]["ok"].as_bool() != Some(true) {
        issues.push(format!(
            "npm: {}. Install Node.js from {} or run `{}`.",
            report["npm"]["error"]
                .as_str()
                .unwrap_or("npm is required"),
            NODE_DOWNLOAD_URL,
            NODE_WINGET
        ));
    }
    if report["source"]["ok"].as_bool() != Some(true) {
        issues.push(format!(
            "Remote workspace build source: {}",
            report["source"]["error"]
                .as_str()
                .unwrap_or("bundled builder source not found")
        ));
    } else if report["dpcoreDeps"]["ok"].as_bool() != Some(true) {
        let missing = report["dpcoreDeps"]["missing"]
            .as_array()
            .map(|rows| {
                rows.iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .unwrap_or_default();
        issues.push(format!(
            "Build node_modules incomplete{}{}. Run: {}",
            if missing.is_empty() { "" } else { ": " },
            missing,
            report["dpcoreDeps"]["installCommand"]
                .as_str()
                .unwrap_or("npm install")
        ));
    }
    if matches!(target, "windows-workspace" | "all")
        && report["workspaceDeps"]["ok"].as_bool() != Some(true)
    {
        let missing = report["workspaceDeps"]["missing"]
            .as_array()
            .map(|rows| {
                rows.iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .unwrap_or_default();
        issues.push(format!(
            "Remote-workspace node_modules incomplete (needed for {}): {}. Run: {}",
            if target == "all" {
                "windows-workspace"
            } else {
                target
            },
            missing,
            report["workspaceDeps"]["installCommand"]
                .as_str()
                .unwrap_or("npm install --prefix apps/desktop/remote-workspace")
        ));
    }
    issues
}

async fn start_build(
    State(s): State<AppState>,
    Json(req): Json<AgentBuildReq>,
) -> Result<Json<AgentBuildJob>, AppError> {
    let target = req.target.trim().to_string();
    if !matches!(
        target.as_str(),
        "all" | "linux-agent" | "windows-agent" | "windows-workspace"
    ) {
        return Err(bad("Unknown agent build target"));
    }
    let data_dir = s.config.read().await.data_dir.clone();
    let preflight = preflight_report(&data_dir).await;
    let issues = preflight_issues(&preflight, &target);
    if !issues.is_empty() {
        return Err(bad(format!(
            "Local build preflight failed:\n- {}",
            issues.join("\n- ")
        )));
    }
    let id = vcore_core::new_uuid_v7();
    let now = chrono::Utc::now().to_rfc3339();
    let job = AgentBuildJob {
        id: id.clone(),
        target: target.clone(),
        status: "running".into(),
        percent: 0,
        phase: "Starting local build…".into(),
        log: vec![format!("Starting local agent build ({target})")],
        error: None,
        started_at: now,
        finished_at: None,
        generated: Vec::new(),
    };
    {
        let mut map = s.agent_builds.lock().await;
        if map.values().any(|j| j.status == "running") {
            return Err(bad("Another agent build is already running"));
        }
        map.insert(id.clone(), job.clone());
        if map.len() > 25 {
            let mut finished: Vec<(String, String)> = map
                .iter()
                .filter(|(_, j)| j.status != "running")
                .map(|(k, j)| (j.started_at.clone(), k.clone()))
                .collect();
            finished.sort();
            for (_, k) in finished.into_iter().take(map.len().saturating_sub(20)) {
                map.remove(&k);
            }
        }
    }
    let jobs = s.agent_builds.clone();
    let jid = id.clone();
    tokio::spawn(async move {
        let result = run_build(&jobs, &jid, &target, &data_dir).await;
        let now = chrono::Utc::now().to_rfc3339();
        update_job(&jobs, &jid, |job| match &result {
            Ok(generated) => {
                job.status = "done".into();
                job.percent = 100;
                job.phase = "Done".into();
                job.generated = generated.clone();
                job.finished_at = Some(now);
            }
            Err(e) => {
                job.status = "error".into();
                job.phase = "Failed".into();
                job.error = Some(format!("{e:#}"));
                job.finished_at = Some(now);
            }
        })
        .await;
    });
    Ok(Json(job))
}
async fn get_build(
    State(s): State<AppState>,
    Path(job_id): Path<String>,
) -> Result<Json<AgentBuildJob>, AppError> {
    let job = s.agent_builds.lock().await.get(&job_id).cloned();
    job.map(Json)
        .ok_or_else(|| AppError::not_found("Build job not found"))
}

fn sha256_file(path: &FsPath) -> Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut sha = Sha256::new();
    std::io::copy(&mut file, &mut sha)?;
    Ok(hex::encode(sha.finalize()))
}

async fn run_step(
    jobs: &AgentBuildJobs,
    id: &str,
    label: &str,
    program: &str,
    args: &[&str],
    cwd: &FsPath,
    start_pct: u8,
    end_pct: u8,
    expected_secs: f64,
) -> Result<()> {
    run_step_env(jobs, id, label, program, args, cwd, start_pct, end_pct, expected_secs, &[]).await
}

#[allow(clippy::too_many_arguments)]
async fn run_step_env(
    jobs: &AgentBuildJobs,
    id: &str,
    label: &str,
    program: &str,
    args: &[&str],
    cwd: &FsPath,
    start_pct: u8,
    end_pct: u8,
    expected_secs: f64,
    envs: &[(&str, &str)],
) -> Result<()> {
    log_job(jobs, id, format!("▶ {label}")).await;
    update_job(jobs, id, |job| {
        job.phase = label.to_string();
        if start_pct > job.percent {
            job.percent = start_pct;
        }
    })
    .await;
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("NO_COLOR", "1")
        .env("FORCE_COLOR", "0");
    for (key, value) in envs {
        command.env(key, value);
    }
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command
        .spawn()
        .with_context(|| format!("Could not start {program}"))?;
    let mut stdout = child.stdout.take().context("Missing build stdout")?;
    let mut stderr = child.stderr.take().context("Missing build stderr")?;
    let jobs_out = jobs.clone();
    let id_out = id.to_string();
    let out_task = tokio::spawn(async move {
        let mut reader = BufReader::new(&mut stdout);
        let mut line = String::new();
        while reader.read_line(&mut line).await.unwrap_or(0) > 0 {
            let text = line.trim_end_matches(['\r', '\n']).to_string();
            if !text.is_empty() {
                log_job(&jobs_out, &id_out, text).await;
            }
            line.clear();
        }
    });
    let jobs_err = jobs.clone();
    let id_err = id.to_string();
    let err_task = tokio::spawn(async move {
        let mut reader = BufReader::new(&mut stderr);
        let mut line = String::new();
        while reader.read_line(&mut line).await.unwrap_or(0) > 0 {
            let text = line.trim_end_matches(['\r', '\n']).to_string();
            if !text.is_empty() {
                log_job(&jobs_err, &id_err, text).await;
            }
            line.clear();
        }
    });
    let started = Instant::now();
    let mut tick = tokio::time::interval(Duration::from_millis(350));
    let status = loop {
        tokio::select! {
            res = child.wait() => break res.context("Failed waiting for build command")?,
            _ = tick.tick() => {
                if end_pct > start_pct + 1 {
                    let ratio = (started.elapsed().as_secs_f64() / expected_secs.max(0.5)).min(0.96);
                    let pct = start_pct + (((end_pct - start_pct - 1) as f64) * ratio) as u8;
                    update_job(jobs, id, |job| {
                        if job.status == "running" && pct > job.percent {
                            job.percent = pct;
                        }
                    }).await;
                }
            }
        }
    };
    let _ = out_task.await;
    let _ = err_task.await;
    if !status.success() {
        let code = status
            .code()
            .map(|c| c.to_string())
            .unwrap_or_else(|| "terminated".into());
        bail!("{label} failed (exit code {code})");
    }
    update_job(jobs, id, |job| {
        if end_pct > job.percent {
            job.percent = end_pct;
        }
    })
    .await;
    Ok(())
}

async fn copy_artifact(src: &FsPath, dst_dir: &FsPath, name: &str) -> Result<u64> {
    tokio::fs::create_dir_all(dst_dir).await?;
    let dst = dst_dir.join(name);
    let bytes = tokio::fs::copy(src, &dst)
        .await
        .with_context(|| format!("Could not copy {} to {}", src.display(), dst.display()))?;
    Ok(bytes)
}

async fn build_one(
    jobs: &AgentBuildJobs,
    id: &str,
    root: &FsPath,
    out_dir: &FsPath,
    target: &str,
    p_start: u8,
    p_end: u8,
) -> Result<Vec<String>> {
    let span = p_end.saturating_sub(p_start) as f32;
    let pct = |f: f32| -> u8 { (p_start as f32 + span * f.clamp(0.0, 1.0)).round() as u8 };
    match target {
        "linux-agent" => {
            run_step(
                jobs,
                id,
                "Preparing Linux convert prebuilds",
                "node",
                &[
                    "scripts/build/convert-prebuilds.js",
                    "--platform",
                    "linux-x64",
                    "--out",
                    "temp/agent-convert",
                ],
                root,
                pct(0.0),
                pct(0.15),
                10.0,
            )
            .await?;
            run_step(
                jobs,
                id,
                "Building Linux conversion worker",
                "node",
                &[
                    "scripts/build/build-convert-worker.js",
                    "--platform",
                    "linux-x64",
                    "--modules",
                    "temp/agent-convert/node_modules",
                    "--out",
                    "temp/agent-convert/out",
                ],
                root,
                pct(0.15),
                pct(0.3),
                8.0,
            )
            .await?;
            run_step(
                jobs,
                id,
                "Bundling Linux x64 agent (Node + Chromium + OfficeCLI + ripgrep)",
                "node",
                &[
                    "scripts/build/build-agent.js",
                    "--platform",
                    "linux-x64",
                    "--download",
                    "--convert",
                    "temp/agent-convert/out",
                ],
                root,
                pct(0.3),
                pct(0.92),
                60.0,
            )
            .await?;
            log_job(jobs, id, "Saving Linux agent bundle into app data…").await;
            update_job(jobs, id, |job| {
                job.phase = "Saving Linux agent bundle".into();
            })
            .await;
            let src_dir = root.join("tools/remote-workspace/agent");
            for name in [
                "vcore-agent-linux-x64.tar.gz",
                "vcore-agent-linux-x64.version.json",
            ] {
                let bytes = copy_artifact(&src_dir.join(name), out_dir, name).await?;
                log_job(jobs, id, format!("  saved {name} ({bytes} bytes)")).await;
            }
            update_job(jobs, id, |job| job.percent = p_end).await;
            Ok(vec!["vcore-agent-linux-x64.tar.gz".into()])
        }
        "windows-agent" => {
            run_step(
                jobs,
                id,
                "Preparing Windows convert prebuilds",
                "node",
                &[
                    "scripts/build/convert-prebuilds.js",
                    "--platform",
                    "win32-x64",
                    "--out",
                    "temp/agent-convert-win",
                ],
                root,
                pct(0.0),
                pct(0.15),
                10.0,
            )
            .await?;
            run_step(
                jobs,
                id,
                "Building Windows conversion worker",
                "node",
                &[
                    "scripts/build/build-convert-worker.js",
                    "--platform",
                    "win32-x64",
                    "--modules",
                    "temp/agent-convert-win/node_modules",
                    "--out",
                    "temp/agent-convert-win/out",
                ],
                root,
                pct(0.15),
                pct(0.3),
                8.0,
            )
            .await?;
            run_step(
                jobs,
                id,
                "Bundling Windows x64 agent (Node + Chromium + OfficeCLI + ripgrep)",
                "node",
                &[
                    "scripts/build/build-agent.js",
                    "--platform",
                    "win32-x64",
                    "--download",
                    "--convert",
                    "temp/agent-convert-win/out",
                ],
                root,
                pct(0.3),
                pct(0.92),
                60.0,
            )
            .await?;
            log_job(jobs, id, "Saving Windows agent bundle into app data…").await;
            update_job(jobs, id, |job| {
                job.phase = "Saving Windows agent bundle".into();
            })
            .await;
            let src_dir = root.join("tools/remote-workspace/agent");
            for name in [
                "vcore-agent-win32-x64.zip",
                "vcore-agent-win32-x64.version.json",
            ] {
                let bytes = copy_artifact(&src_dir.join(name), out_dir, name).await?;
                log_job(jobs, id, format!("  saved {name} ({bytes} bytes)")).await;
            }
            update_job(jobs, id, |job| job.percent = p_end).await;
            Ok(vec!["vcore-agent-win32-x64.zip".into()])
        }
        "windows-workspace" => {
            stage_artifact_runtime(root)?;
            let npm = if cfg!(windows) { "npm.cmd" } else { "npm" };
            let app_dir = root.join("apps/desktop/remote-workspace");
            let convert_dir = app_dir.join("convert");
            let has_win_convert = convert_dir.join("convert.js").is_file()
                && convert_dir
                    .join("pkgs/@img/sharp-win32-x64/package.json")
                    .is_file();
            let dist_start = if has_win_convert {
                pct(0.0)
            } else {
                run_step(
                    jobs,
                    id,
                    "Preparing Windows convert prebuilds",
                    "node",
                    &[
                        "scripts/build/convert-prebuilds.js",
                        "--platform",
                        "win32-x64",
                        "--out",
                        "temp/agent-convert-win",
                    ],
                    root,
                    pct(0.0),
                    pct(0.08),
                    10.0,
                )
                .await?;
                run_step(
                    jobs,
                    id,
                    "Building Windows conversion worker",
                    "node",
                    &[
                        "scripts/build/build-convert-worker.js",
                        "--platform",
                        "win32-x64",
                        "--modules",
                        "temp/agent-convert-win/node_modules",
                        "--out",
                        "apps/desktop/remote-workspace/convert",
                    ],
                    root,
                    pct(0.08),
                    pct(0.18),
                    8.0,
                )
                .await?;
                pct(0.18)
            };
            run_step(
                jobs,
                id,
                "Building portable Windows app (electron-builder dir + cached launcher)",
                npm,
                &["run", "dist"],
                &app_dir,
                dist_start,
                pct(0.9),
                180.0,
            )
            .await?;
            log_job(jobs, id, "Saving vcore-workspace.exe into app data…").await;
            update_job(jobs, id, |job| {
                job.phase = "Saving Windows desktop app + checksum".into();
                job.percent = pct(0.92);
            })
            .await;
            let src_exe = app_dir.join("dist/vcore-workspace.exe");
            ensure!(
                src_exe.is_file(),
                "Build finished but {} was not produced",
                src_exe.display()
            );
            log_job(
                jobs,
                id,
                format!("  vcore-workspace.exe built ({:.1} MB); copying into app data", std::fs::metadata(&src_exe).map(|m| m.len() as f64 / 1_048_576.0).unwrap_or(0.0)),
            )
            .await;
            let bytes = copy_artifact(&src_exe, out_dir, "vcore-workspace.exe").await?;
            let dest_exe = out_dir.join("vcore-workspace.exe");
            update_job(jobs, id, |job| job.phase = "Computing SHA-256".into()).await;
            let dest_for_hash = dest_exe.clone();
            let hash = tokio::task::spawn_blocking(move || sha256_file(&dest_for_hash)).await??;
            let pkg: Value = serde_json::from_slice(
                &tokio::fs::read(app_dir.join("package.json")).await?,
            )?;
            let version = pkg
                .get("version")
                .and_then(Value::as_str)
                .unwrap_or("0.0.0");
            let built_at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
            let sidecar = json!({
                "name": "vcore-workspace",
                "version": version,
                "builtAt": built_at,
                "sha256": hash,
            });
            tokio::fs::write(
                out_dir.join("vcore-workspace.version.json"),
                format!("{}\n", serde_json::to_string_pretty(&sidecar)?),
            )
            .await?;
            log_job(
                jobs,
                id,
                format!("  saved vcore-workspace.exe ({bytes} bytes, v{version}, sha256 {hash})"),
            )
            .await;
            update_job(jobs, id, |job| job.percent = p_end).await;
            Ok(vec!["vcore-workspace.exe".into()])
        }
        _ => bail!("Unknown agent build target: {target}"),
    }
}

fn npm_program() -> &'static str {
    if cfg!(windows) {
        "npm.cmd"
    } else {
        "npm"
    }
}

const NPM_ENVS: &[(&str, &str)] = &[
    ("PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD", "1"),
    ("PLAYWRIGHT_SKIP_BROWSER_GC", "1"),
    ("npm_config_fund", "false"),
    ("npm_config_audit", "false"),
];

async fn read_marker(path: &FsPath) -> String {
    tokio::fs::read_to_string(path).await.unwrap_or_default()
}

async fn ensure_root_deps(
    jobs: &AgentBuildJobs,
    id: &str,
    root: &FsPath,
) -> Result<()> {
    let pkg = root.join("package.json");
    ensure!(pkg.is_file(), "Bundled builder package.json is missing");
    let marker = root.join("node_modules/.vcore-builder-deps");
    let expected = format!("root:{}", sha256_file(&pkg)?);
    let required = [
        "node_modules/esbuild/package.json",
        "node_modules/sharp/package.json",
        "node_modules/@napi-rs/canvas/package.json",
        "node_modules/pdfjs-dist/package.json",
    ];
    let present = required.iter().all(|rel| root.join(rel).is_file());
    if present && read_marker(&marker).await == expected {
        return Ok(());
    }
    log_job(
        jobs,
        id,
        "Installing remote-workspace builder dependencies (first run only, may take a few minutes)...",
    )
    .await;
    run_step_env(
        jobs,
        id,
        "Installing builder npm dependencies",
        npm_program(),
        &["install", "--no-audit", "--no-fund"],
        root,
        0,
        4,
        600.0,
        NPM_ENVS,
    )
    .await?;
    let missing: Vec<&str> = required
        .iter()
        .filter(|rel| !root.join(rel).is_file())
        .copied()
        .collect();
    ensure!(
        missing.is_empty(),
        "npm install finished but these builder packages are still missing: {}",
        missing.join(", ")
    );
    tokio::fs::write(&marker, expected).await?;
    Ok(())
}

async fn ensure_workspace_deps(
    jobs: &AgentBuildJobs,
    id: &str,
    root: &FsPath,
    include_electron: bool,
) -> Result<()> {
    let app = root.join("apps/desktop/remote-workspace");
    let lock = app.join("package-lock.json");
    let marker = app.join("node_modules/.vcore-builder-deps");
    let mode = if include_electron { "full" } else { "agent" };
    let expected = format!("{}:{}", mode, sha256_file(&lock)?);
    let required = [
        "node_modules/playwright/package.json",
        "node_modules/playwright-core/package.json",
        "node_modules/patchright/package.json",
        "node_modules/node-pty/package.json",
        "node_modules/typescript/lib/typescript.js",
    ];
    let present = required.iter().all(|rel| app.join(rel).is_file())
        && (!include_electron
            || (app.join("node_modules/electron/package.json").is_file()
                && app.join("node_modules/electron-builder/package.json").is_file()));
    if present && read_marker(&marker).await == expected {
        return Ok(());
    }
    let mut args: Vec<&str> = vec!["install", "--no-audit", "--no-fund"];
    if !include_electron {
        args.push("--omit=dev");
    }
    log_job(
        jobs,
        id,
        if include_electron {
            "Installing remote-workspace app dependencies for the portable EXE (includes Electron; first run only)..."
        } else {
            "Installing remote-workspace agent dependencies (browser + terminal packages; first run only)..."
        },
    )
    .await;
    run_step_env(
        jobs,
        id,
        if include_electron {
            "Installing remote-workspace app npm dependencies"
        } else {
            "Installing remote-workspace agent npm dependencies"
        },
        npm_program(),
        &args,
        &app,
        0,
        4,
        900.0,
        NPM_ENVS,
    )
    .await?;
    let missing: Vec<&str> = required
        .iter()
        .filter(|rel| !app.join(rel).is_file())
        .copied()
        .collect();
    ensure!(
        missing.is_empty(),
        "npm install finished but these remote-workspace packages are still missing: {}",
        missing.join(", ")
    );
    tokio::fs::write(&marker, expected).await?;
    Ok(())
}

async fn run_build(
    jobs: &AgentBuildJobs,
    id: &str,
    target: &str,
    data_dir: &FsPath,
) -> Result<Vec<String>> {
    let root = stage_bundled_source(data_dir)?;
    let out_dir = data_dir.join("remote-agents");
    tokio::fs::create_dir_all(&out_dir).await?;
    log_job(
        jobs,
        id,
        format!(
            "Bundled remote-workspace builder: {}\nOutput: {}",
            root.display(),
            out_dir.display()
        ),
    )
    .await;
    let targets: Vec<&str> = match target {
        "all" => vec!["linux-agent", "windows-agent", "windows-workspace"],
        other => vec![other],
    };
    ensure_root_deps(jobs, id, &root).await?;
    ensure_workspace_deps(jobs, id, &root, targets.iter().any(|t| *t == "windows-workspace"))
        .await?;
    let n = targets.len() as u32;
    let mut generated = Vec::new();
    for (i, target) in targets.iter().enumerate() {
        let p_start = ((i as u32 * 100) / n) as u8;
        let p_end = (((i as u32 + 1) * 100) / n) as u8;
        let produced = build_one(jobs, id, &root, &out_dir, target, p_start, p_end).await?;
        generated.extend(produced);
    }
    Ok(generated)
}

pub(crate) async fn share(
    State(s): State<AppState>,
    Json(v): Json<Value>,
) -> Result<Json<Value>, AppError> {
    if s.config.read().await.mode != vcore_core::AppMode::Host {
        return Err(bad("Enable Host in Settings first"));
    }
    let folder = v["folder"]
        .as_str()
        .filter(|x| std::path::Path::new(x).is_absolute())
        .ok_or_else(|| bad("Choose a project folder"))?;
    let Json(team) = team_routes::teams_create(
        State(s.clone()),
        Json(serde_json::from_value(json!({"name":v["name"],"workspace":folder})).map_err(bad)?),
    )
    .await?;
    sqlx::query("UPDATE channel_shares SET agent_only=1 WHERE team=?")
        .bind(&team.id)
        .execute(s.db.pool())
        .await?;
    let invite=channels::local_action(&s,&team.id,&json!({"op":"invite","agent":true,"name":format!("Desktop {}",&team.id[..12]),"write":v["write"],"execute":v["execute"]})).await.map_err(bad)?;
    Ok(Json(invite))
}
async fn inspect(
    State(s): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    inspect_tls(&s, &id).await.map(Json).map_err(bad)
}
async fn inspect_tls(s: &AppState, id: &str) -> Result<Value> {
    let ws = vcore_remote::get_workspace(&s.db, id).await?;
    let url = reqwest::Url::parse(ws.base_url.as_deref().context("Missing URL")?)?;
    ensure!(
        url.scheme() == "https" && url.username().is_empty() && url.password().is_none(),
        "HTTPS URL required"
    );
    // Anonymous inspection only. Never attach a bearer token before user verification.
    let response = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .redirect(reqwest::redirect::Policy::none())
        .tls_info(true)
        .danger_accept_invalid_certs(true)
        .build()?
        .get(url.join("/health")?)
        .send()
        .await?;
    let der = response
        .extensions()
        .get::<reqwest::tls::TlsInfo>()
        .and_then(|t| t.peer_certificate())
        .context("No certificate")?;
    Ok(
        json!({"fingerprint":hex::encode(Sha256::digest(der)),"key":format!("tls:{}",hex::encode(der))}),
    )
}
async fn update(
    State(s): State<AppState>,
    Path(id): Path<String>,
    Json(data): Json<Value>,
) -> Result<Json<Value>, AppError> {
    offer(&s, &id, &data).await.map(Json).map_err(bad)
}
async fn offer(s: &AppState, id: &str, data: &Value) -> Result<Value> {
    let ws = vcore_remote::get_workspace(&s.db, id).await?;
    let dir = bundles_dir(s).await;
    if ws.transport == "ssh" {
        ensure!(
            data["installLinux"] == true,
            "Confirm Linux agent installation"
        );
        let file = metadata(s, 1).await?;
        let version = file["version"]
            .as_str()
            .context("Missing version")?
            .to_string();
        let checksum = file["sha256"]
            .as_str()
            .context("Missing checksum")?
            .to_string();
        ensure!(
            version.split('.').count() == 3
                && version.split('.').all(|n| n.parse::<u32>().is_ok())
                && checksum.len() == 64
                && checksum.bytes().all(|b| b.is_ascii_hexdigit()),
            "Invalid agent manifest"
        );

        // Coexistence with the DPCORE Cowork website: both tools install the
        // same agent under ~/.vcore-agent. If a healthy agent at the same or a
        // newer version is already running there, adopt it (sync token/port)
        // instead of uploading a bundle or downgrading/restarting it.
        if let Ok(probe) = vcore_remote::workspace::ssh(
            &s.db,
            &s.master_key,
            &ws,
            json!({"action":"probe"}),
        )
        .await
        {
            if let Some(agent) = probe.get("agent") {
                let installed = agent.get("installed").and_then(Value::as_bool).unwrap_or(false);
                let alive = agent.get("alive").and_then(Value::as_bool).unwrap_or(false);
                let healthy = agent.get("healthy").and_then(Value::as_bool).unwrap_or(false);
                let remote_version = agent.get("version").and_then(Value::as_str).unwrap_or("");
                let token = agent.get("token").and_then(Value::as_str);
                let port = agent.get("port").and_then(Value::as_u64);
                if installed
                    && alive
                    && healthy
                    && version_at_least(remote_version, &version)
                {
                    let caps = json!({
                        "terminal": true,
                        "files": true,
                        "agentInstalled": true,
                        "agentVersion": remote_version,
                        "agentPort": port,
                        "agentAdopted": true,
                    });
                    let now = chrono::Utc::now().to_rfc3339();
                    if let Some(tok) = token.filter(|t| !t.is_empty()) {
                        if let Ok(sealed) = vcore_core::crypto::seal(&s.master_key, tok.as_bytes()) {
                            let _ = sqlx::query(
                                "UPDATE cowork_remote_workspaces SET token_encrypted = ?, agent_capabilities_json = ?, last_seen_at = ?, updated_at = ? WHERE id = ?",
                            )
                            .bind(sealed)
                            .bind(caps.to_string())
                            .bind(&now)
                            .bind(&now)
                            .bind(&ws.id)
                            .execute(s.db.pool())
                            .await;
                        }
                    } else {
                        let _ = sqlx::query(
                            "UPDATE cowork_remote_workspaces SET agent_capabilities_json = ?, last_seen_at = ?, updated_at = ? WHERE id = ?",
                        )
                        .bind(caps.to_string())
                        .bind(&now)
                        .bind(&now)
                        .bind(&ws.id)
                        .execute(s.db.pool())
                        .await;
                    }
                    return Ok(json!({
                        "ok": true,
                        "version": remote_version,
                        "port": port,
                        "adopted": true,
                        "detail": format!(
                            "Existing Linux agent v{remote_version} is already healthy; connected without reinstalling."
                        ),
                    }));
                }
            }
        }

        let path = dir.join(FILES[1].0);
        let bundle = tokio::task::spawn_blocking(move || -> Result<_> {
            use std::io::Seek;
            let mut file = std::fs::File::open(path)?;
            let mut sha = Sha256::new();
            std::io::copy(&mut file, &mut sha)?;
            file.rewind()?;
            Ok((file, hex::encode(sha.finalize())))
        })
        .await??;
        ensure!(bundle.1 == checksum, "Local checksum mismatch");
        let script = hex::encode(include_bytes!("linux_install.py"));
        let mut cmd = vcore_remote::workspace::ssh_process(&s.db, &s.master_key, &ws, false).await?;
        let child = cmd
            .arg(format!(
                "python3 -c \"exec(bytes.fromhex('{script}'))\" {version} {checksum}"
            ))
            .stdin(std::process::Stdio::from(bundle.0))
            .spawn()?;
        let result =
            tokio::time::timeout(Duration::from_secs(900), child.wait_with_output()).await??;
        ensure!(
            result.status.success(),
            "Linux update failed: {}",
            String::from_utf8_lossy(&result.stderr)
                .lines()
                .last()
                .unwrap_or("SSH disconnected")
        );
        let mut parsed: Value = serde_json::from_slice(&result.stdout)
            .unwrap_or_else(|_| json!({"ok": true, "version": version.clone()}));
        if let Some(obj) = parsed.as_object_mut() {
            obj.entry("ok").or_insert(json!(true));
            obj.entry("version").or_insert(json!(version.clone()));
        }
        let agent_version = parsed
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or(&version)
            .to_string();
        let agent_port = parsed.get("port").and_then(Value::as_u64);
        let adopted = parsed.get("adopted").and_then(Value::as_bool).unwrap_or(false);
        let now = chrono::Utc::now().to_rfc3339();
        if let Some(tok) = parsed.get("token").and_then(Value::as_str).map(str::to_string) {
            if !tok.is_empty() {
                if let Ok(sealed) = vcore_core::crypto::seal(&s.master_key, tok.as_bytes()) {
                    let _ = sqlx::query(
                        "UPDATE cowork_remote_workspaces SET token_encrypted = ?, agent_capabilities_json = ?, last_seen_at = ?, updated_at = ? WHERE id = ?",
                    )
                    .bind(sealed)
                    .bind(json!({
                        "terminal": true,
                        "files": true,
                        "agentInstalled": true,
                        "agentVersion": agent_version,
                        "agentPort": agent_port,
                        "agentAdopted": adopted,
                    }).to_string())
                    .bind(&now)
                    .bind(&now)
                    .bind(&ws.id)
                    .execute(s.db.pool())
                    .await;
                }
            }
            if let Some(obj) = parsed.as_object_mut() {
                obj.remove("token");
            }
        } else {
            let _ = sqlx::query(
                "UPDATE cowork_remote_workspaces SET agent_capabilities_json = ?, last_seen_at = ?, updated_at = ? WHERE id = ?",
            )
            .bind(json!({
                "terminal": true,
                "files": true,
                "agentInstalled": true,
                "agentVersion": agent_version,
                "agentPort": agent_port,
                "agentAdopted": adopted,
            }).to_string())
            .bind(&now)
            .bind(&now)
            .bind(&ws.id)
            .execute(s.db.pool())
            .await;
        }
        return Ok(parsed);
    }
    let url = reqwest::Url::parse(ws.base_url.as_deref().context("Windows agent required")?)?;
    let is_loopback_target = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    ensure!(
        url.scheme() == "https" || is_loopback_target,
        "HTTPS required"
    );

    let file = metadata(s, 0).await?;
    let exe_path = dir.join(FILES[0].0);
    let exe_path_for_hash = exe_path.clone();
    let hash = tokio::task::spawn_blocking(move || -> Result<String> {
        let mut sha = Sha256::new();
        let mut f = std::fs::File::open(exe_path_for_hash)?;
        std::io::copy(&mut f, &mut sha)?;
        Ok(hex::encode(sha.finalize()))
    })
    .await??;
    ensure!(file["sha256"] == hash, "Bundle checksum mismatch");

    let download_url = if s.config.read().await.mode == vcore_core::AppMode::Host {
        let port = s.network.lock().await.port;
        let addrs = channels::addresses();
        let chosen = if let Some(ip) = data["address"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
            ensure!(
                addrs.iter().any(|a| format!("{a}:{port}") == ip),
                "Select a local address"
            );
            ip.to_string()
        } else {
            let target_prefix = url
                .host_str()
                .and_then(|h| h.rsplit_once('.').map(|(p, _)| p.to_string()));
            let preferred = target_prefix
                .as_deref()
                .and_then(|prefix| addrs.iter().find(|a| a.starts_with(prefix)))
                .or_else(|| addrs.first())
                .context("No LAN host address available")?;
            format!("{preferred}:{port}")
        };
        format!("https://{chosen}/agents/{}", FILES[0].0)
    } else if is_loopback_target {
        let local_port = s.config.read().await.port;
        format!("http://127.0.0.1:{local_port}/api/agents/download/{}", FILES[0].0)
    } else {
        // Desktop mode without Host mode: spin up a temporary one-shot LAN HTTP
        // server bound to an ephemeral port with an unguessable URL so the
        // remote Windows client can pull vcore-workspace.exe directly (SHA-256
        // verified by the client) without requiring Host mode.
        let addrs = channels::addresses();
        let target_prefix = url
            .host_str()
            .and_then(|h| h.rsplit_once('.').map(|(p, _)| p.to_string()));
        let preferred = target_prefix
            .as_deref()
            .and_then(|prefix| addrs.iter().find(|a| a.starts_with(prefix)))
            .or_else(|| addrs.first())
            .cloned()
            .context("No LAN IP address found on this computer to serve the update.")?;
        let listener = tokio::net::TcpListener::bind("0.0.0.0:0")
            .await
            .context("Could not open temporary LAN port to serve update")?;
        let ephemeral_port = listener.local_addr()?.port();
        let one_time = {
            let mut token_sha = Sha256::new();
            let now_ns = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            token_sha.update(now_ns.to_le_bytes());
            token_sha.update(ephemeral_port.to_le_bytes());
            token_sha.update(hash.as_bytes());
            hex::encode(&token_sha.finalize()[..16])
        };
        let route_path = format!("/update/{one_time}/{}", FILES[0].0);
        let serve_path = exe_path.clone();
        let app = Router::new().route(
            &route_path,
            get(move || {
                let serve_path = serve_path.clone();
                async move {
                    let file = tokio::fs::File::open(&serve_path)
                        .await
                        .map_err(|e| (axum::http::StatusCode::NOT_FOUND, e.to_string()))?;
                    let len = file
                        .metadata()
                        .await
                        .map_err(|e| (axum::http::StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
                        .len();
                    let body = Body::from_stream(ReaderStream::new(file));
                    Response::builder()
                        .header("Content-Type", "application/octet-stream")
                        .header("Content-Length", len)
                        .body(body)
                        .map_err(|e| (axum::http::StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
                }
            }),
        );
        tokio::spawn(async move {
            let _ = axum::serve(listener, app)
                .with_graceful_shutdown(async {
                    tokio::time::sleep(Duration::from_secs(600)).await;
                })
                .await;
        });
        format!("http://{preferred}:{ephemeral_port}{route_path}")
    };
    let token = vcore_remote::resolve_decrypted_token(&s.db, &s.master_key, id)
        .await?
        .context("Missing token")?;
    let reinstall = data["reinstall"] == true;
    let payload = json!({
        "url": download_url,
        "sha256": hash,
        "version": file["version"],
        "autoApply": true,
        "reinstall": reinstall,
    });
    let endpoint = url.join("/api/self-update")?;
    let send_offer = |target_ws: &vcore_remote::RemoteWorkspaceDto| {
        let target_ws = target_ws.clone();
        let endpoint = endpoint.clone();
        let token = token.clone();
        let payload = payload.clone();
        async move {
            let res = vcore_remote::workspace::http_builder(&target_ws)?
                .timeout(Duration::from_secs(20))
                .build()?
                .post(endpoint)
                .bearer_auth(&token)
                .json(&payload)
                .send()
                .await?;
            Ok::<reqwest::Response, anyhow::Error>(res)
        }
    };
    let res = match send_offer(&ws).await {
        Ok(r) => r,
        Err(first_err) => {
            if let Ok(Some(pinned)) = vcore_remote::refresh_tls_pin(&s.db, &ws).await {
                send_offer(&pinned).await?
            } else {
                return Err(first_err);
            }
        }
    };
    let status = res.status();
    let body_bytes = res.bytes().await?;
    if !status.is_success() {
        let reason = serde_json::from_slice::<Value>(&body_bytes)
            .ok()
            .and_then(|v| v["error"].as_str().map(String::from))
            .unwrap_or_else(|| format!("HTTP {status}"));
        bail!("Remote client rejected update: {reason}");
    }
    let mut parsed: Value = serde_json::from_slice(&body_bytes).unwrap_or_else(|_| json!({ "ok": true }));
    if parsed.is_object() && parsed.get("version").is_none() {
        parsed["version"] = file["version"].clone();
    }
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_node_major_versions() {
        assert_eq!(parse_major_version("v22.23.4"), Some(22));
        assert_eq!(parse_major_version("v24.24.0\n"), Some(24));
        assert_eq!(parse_major_version("18.19.0"), Some(18));
        assert_eq!(parse_major_version(""), None);
        assert_eq!(parse_major_version("unknown"), None);
    }

    #[tokio::test]
    async fn preflight_report_exposes_node_download_and_actionable_checks() {
        let dir = std::env::temp_dir().join(format!(
            "vcore-agent-preflight-{}",
            vcore_core::new_uuid_v7()
        ));
        let report = preflight_report(&dir).await;
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(report["nodeDownloadUrl"], NODE_DOWNLOAD_URL);
        assert_eq!(report["node"]["downloadUrl"], NODE_DOWNLOAD_URL);
        assert!(report["node"]["ok"].is_boolean());
        assert!(report["npm"]["ok"].is_boolean());
        assert!(report["source"]["ok"].is_boolean());
        assert!(report["dpcoreDeps"]["ok"].is_boolean());
        assert!(report["workspaceDeps"]["ok"].is_boolean());
        if report["node"]["ok"] != true {
            assert!(!report["node"]["error"].as_str().unwrap_or("").is_empty());
        }
        let issues = preflight_issues(&report, "linux-agent");
        if report["node"]["ok"] != true {
            assert!(issues.iter().any(|s| s.contains(NODE_DOWNLOAD_URL)), "{issues:?}");
        }
    }
}
