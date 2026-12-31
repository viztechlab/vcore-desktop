use crate::ToolContext;
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    process::Stdio,
    sync::{Arc, OnceLock},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::Mutex,
};

fn modules() -> Result<PathBuf> {
    let dir = std::env::current_exe()?
        .parent()
        .context("Missing application folder")?
        .to_owned();
    let mut paths = vec![
        dir.join("agent-modules"),
        dir.join("../Resources/agent-modules"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../ui/node_modules"),
    ];
    if let Some(p) = std::env::var_os("VCORE_AGENT_MODULES") {
        paths.insert(0, p.into());
    }
    paths
        .into_iter()
        .find(|p| {
            p.join("playwright-core/package.json").is_file() && p.join("typescript/package.json").is_file()
        })
        .context("Missing agent modules. Install UI dependencies or configure VCORE_AGENT_MODULES.")
}
struct Worker {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}
impl Worker {
    fn start() -> Result<Self> {
        let modules = modules()?.canonicalize()?;
        let mut cmd = Command::new("node");
        for (key, _) in std::env::vars_os() {
            let upper = key.to_string_lossy().to_ascii_uppercase();
            if upper.ends_with("_TOKEN")
                || upper.ends_with("_API_KEY")
                || upper.ends_with("_SECRET")
                || upper.ends_with("_PASSWORD")
            {
                cmd.env_remove(key);
            }
        }
        cmd.current_dir(&modules)
            .args(["-e", include_str!("automation.cjs")])
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove("DEBUG")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(vcore_core::CREATE_NO_WINDOW);
        let mut child = cmd
            .spawn()
            .context("Browser and TS language tools require Node.js on PATH")?;
        Ok(Self {
            input: child.stdin.take().unwrap(),
            output: BufReader::new(child.stdout.take().unwrap()),
            child,
        })
    }
    async fn request(&mut self, msg: Value) -> Result<Value> {
        let mut line = msg.to_string();
        line.push('\n');
        self.input.write_all(line.as_bytes()).await?;
        self.input.flush().await?;
        let mut out = String::new();
        ensure!(
            self.output.read_line(&mut out).await? > 0,
            "Automation worker ended. Check Node and browser installation."
        );
        Ok(serde_json::from_str(&out)?)
    }
}

type Slot = Arc<Mutex<Option<Worker>>>;
pub async fn call(kind: &str, a: Value, ctx: &ToolContext) -> Result<Value> {
    static BROWSERS: OnceLock<Mutex<HashMap<(String, PathBuf), Slot>>> = OnceLock::new();
    let root = ctx.workspace_root.canonicalize()?;
    if kind == "lsp" {
        let file = crate::advanced::string(&a, "path")?;
        let source = vcore_core::path_guard::resolve_contained_path(&root, file)?;
        ensure!(source.is_file(), "Invalid source path");
        let ext = source.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase();
        if !matches!(ext.as_str(),"js"|"jsx"|"ts"|"tsx"|"mjs"|"cjs"|"mts"|"cts") {
            ensure!(ctx.is_admin && ctx.versions.is_some(), "External language servers require a private local workspace");
            return crate::language_server::query(&root, &source, &a).await;
        }
    }
    let slot: Slot = if kind == "browser" {
        let mut sessions = BROWSERS.get_or_init(Default::default).lock().await;
        sessions.retain(|_, slot| {
            Arc::strong_count(slot) > 1
                || slot
                    .try_lock()
                    .map(|mut g| g.as_mut().is_some_and(|w| matches!(w.child.try_wait(), Ok(None))))
                    .unwrap_or(true)
        });
        let key = (ctx.thread_id.clone(), root.clone());
        ensure!(
            sessions.contains_key(&key) || sessions.len() < 6,
            "Close an idle browser session first"
        );
        sessions.entry(key).or_default().clone()
    } else {
        Default::default()
    };
    let mut state = slot.lock().await;
    // Take ownership so a cancelled call cannot leave an unread response for the next call.
    let mut worker = match state.take() {
        Some(w) => w,
        None => Worker::start()?,
    };
    let result = tokio::time::timeout(
        Duration::from_secs(40),
        worker.request(json!({"kind":kind,"args":a,"root":root})),
    )
    .await
    .context("Automation timed out")??;
    if kind == "browser" && a["action"] != "close" {
        *state = Some(worker);
    }
    if let Some(err) = result["error"].as_str() {
        anyhow::bail!("{err}");
    }
    let mut data = result["result"].clone();
    if let Some(png) = data["png"].as_str() {
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD.decode(png)?;
        let rel = format!("browser-{}.png", vcore_core::new_uuid_v7());
        let mut file = std::fs::File::create_new(root.join(&rel))?;
        std::io::Write::write_all(&mut file, &bytes)?;
        data = json!({"path":rel,"url":data["url"]});
    }
    Ok(data)
}
