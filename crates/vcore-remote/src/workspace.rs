use crate::{get_workspace, resolve_decrypted_token, RemoteWorkspaceDto};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{process::Stdio, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use vcore_db::DbPool;

pub async fn binding(db: &DbPool, thread: &str) -> Result<Option<(String, String)>> {
    Ok(
        sqlx::query_as("SELECT remote,folder FROM remote_threads WHERE thread=?")
            .bind(thread)
            .fetch_optional(db.pool())
            .await?,
    )
}
fn resolve_identity_path(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    ensure!(
        !trimmed.contains(['\0', '\n', '\r']),
        "Invalid SSH key file path"
    );
    let expanded = if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        let home = std::env::var("USERPROFILE")
            .or_else(|_| std::env::var("HOME"))
            .context("Cannot resolve home directory for SSH key")?;
        std::path::Path::new(&home).join(rest).to_string_lossy().to_string()
    } else {
        trimmed.to_string()
    };
    ensure!(
        std::path::Path::new(&expanded).is_file(),
        "SSH key file not found: {}",
        expanded
    );
    Ok(expanded)
}

const ASKPASS_MODE_ENV: &str = "VCORE_SSH_ASKPASS_MODE";
const ASKPASS_SECRET_ENV: &str = "VCORE_SSH_ASKPASS_SECRET";

/// Entry point invoked at the very start of `vcore-server` / `vcore-cowork-desktop` `main()`
/// when OpenSSH spawns this executable via `SSH_ASKPASS` + `SSH_ASKPASS_REQUIRE=force`.
pub fn run_ssh_askpass_cli() -> Option<i32> {
    if std::env::var_os(ASKPASS_MODE_ENV).is_none() {
        return None;
    }
    use std::io::Write;
    match std::env::var(ASKPASS_SECRET_ENV) {
        Ok(secret) => {
            let mut out = std::io::stdout();
            let _ = out.write_all(secret.as_bytes());
            let _ = out.write_all(b"\n");
            let _ = out.flush();
            Some(0)
        }
        Err(_) => Some(1),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SshAuth<'a> {
    /// Authenticate with an explicit private key file path or OpenSSH default / ssh-agent.
    Key(Option<&'a str>),
    /// Authenticate with username + password via OpenSSH `SSH_ASKPASS_REQUIRE=force`.
    Password(&'a str),
}

pub fn ssh_process_with_auth(
    ws: &RemoteWorkspaceDto,
    interactive: bool,
    auth: SshAuth<'_>,
) -> Result<tokio::process::Command> {
    let host = ws.ssh_host.as_deref().context("Missing host")?;
    let user = ws.ssh_username.as_deref().context("Missing SSH user")?;
    let port = ws.ssh_port.unwrap_or(22);
    for s in [user, host] {
        ensure!(
            !s.is_empty()
                && !s.starts_with('-')
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-:".contains(&b)),
            "Invalid SSH host or username"
        );
    }
    ensure!((1..=65535).contains(&port), "Invalid port");

    let mut cmd = tokio::process::Command::new("ssh");
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd.args([
        if interactive { "-tt" } else { "-T" },
        "-a",
        // Trust-on-first-use like DPCORE/VS Code Remote-SSH; OpenSSH still rejects a changed key.
        "-oStrictHostKeyChecking=accept-new",
        "-oConnectTimeout=7",
        "-oClearAllForwardings=yes",
    ]);

    match auth {
        SshAuth::Key(identity) => {
            cmd.arg("-oBatchMode=yes");
            if let Some(raw) = identity.map(str::trim).filter(|s| !s.is_empty()) {
                let key_file = resolve_identity_path(raw)?;
                cmd.args(["-i", &key_file, "-o", "IdentitiesOnly=yes"]);
            }
        }
        SshAuth::Password(password) => {
            ensure!(!password.is_empty(), "SSH password is missing for this workspace");
            ensure!(
                !password.contains(['\0', '\n', '\r']),
                "SSH password contains invalid control characters"
            );
            let askpass_exe = std::env::current_exe()
                .context("Cannot locate executable for SSH password helper")?;
            cmd.args([
                "-oPubkeyAuthentication=no",
                "-oPreferredAuthentications=password,keyboard-interactive",
                "-oPasswordAuthentication=yes",
                "-oKbdInteractiveAuthentication=yes",
                "-oNumberOfPasswordPrompts=1",
            ])
            .env("SSH_ASKPASS", askpass_exe)
            .env("SSH_ASKPASS_REQUIRE", "force")
            .env("DISPLAY", "1")
            .env(ASKPASS_MODE_ENV, "1")
            .env(ASKPASS_SECRET_ENV, password);
        }
    }

    cmd.args(["-p", &port.to_string(), "-l", user, host])
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    Ok(cmd)
}

pub fn ssh_process_with_identity(
    ws: &RemoteWorkspaceDto,
    interactive: bool,
    identity: Option<&str>,
) -> Result<tokio::process::Command> {
    ssh_process_with_auth(ws, interactive, SshAuth::Key(identity))
}

pub async fn ssh_process(
    db: &DbPool,
    key: &[u8; 32],
    ws: &RemoteWorkspaceDto,
    interactive: bool,
) -> Result<tokio::process::Command> {
    let auth = crate::resolve_decrypted_ssh_auth(db, key, &ws.id).await?;
    if ws.ssh_auth_mode.eq_ignore_ascii_case("password") {
        let pass = auth
            .as_deref()
            .filter(|s| !s.is_empty())
            .context("SSH password is missing for this workspace")?;
        ssh_process_with_auth(ws, interactive, SshAuth::Password(pass))
    } else {
        ssh_process_with_auth(ws, interactive, SshAuth::Key(auth.as_deref()))
    }
}

pub async fn ssh(
    db: &DbPool,
    key: &[u8; 32],
    ws: &RemoteWorkspaceDto,
    payload: Value,
) -> Result<Value> {
    let script = if payload["action"]=="pty" {include_str!("ssh_pty.py")}else{include_str!("ssh_workspace.py")}
        .replace("\r\n", "\n")
        .replace('\'', "'\\''");
    let mut child = ssh_process(db, key, ws, false)
        .await?
        .arg(format!("python3 -c '{script}'"))
        .spawn()
        .context("Install OpenSSH client")?;
    tokio::time::timeout(Duration::from_secs(75), async {
        let mut out = Vec::new();
        let mut err = Vec::new();
        let mut stdout = child.stdout.take().unwrap().take(4194304);
        let mut stderr = child.stderr.take().unwrap().take(8192);
        let mut stdin = child.stdin.take().unwrap();
        let bytes = serde_json::to_vec(&payload)?;
        let (_, _, _, status) = tokio::try_join!(
            async move { stdin.write_all(&bytes).await },
            stdout.read_to_end(&mut out),
            stderr.read_to_end(&mut err),
            child.wait()
        )?;
        ensure!(status.success(), "SSH: {}", String::from_utf8_lossy(&err));
        Ok(serde_json::from_slice(&out)?)
    })
    .await
    .context("SSH timed out")?
}
pub fn is_absolute_remote_path(raw: &str) -> bool {
    let p = raw.trim().replace('\\', "/");
    let win_drive = p.as_bytes().get(1..3) == Some(b":/")
        && p.as_bytes()[0].is_ascii_alphabetic();
    let unix_abs = p.starts_with('/') && !p.starts_with("//");
    win_drive || unix_abs
}

pub fn resolve_remote_path(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    ensure!(
        !trimmed.contains(['\0', '\r', '\n'])
            && !trimmed.starts_with(r"\\")
            && !trimmed.starts_with("//"),
        "Invalid remote path"
    );
    let path = trimmed.replace('\\', "/");
    ensure!(
        !path.split('/').any(|s| s == ".."),
        "Path traversal is not allowed"
    );
    if is_absolute_remote_path(&path) {
        if path == "/" {
            return Ok("/".to_string());
        }
        if path.len() == 3 && path.as_bytes().get(1..3) == Some(b":/") {
            return Ok(path);
        }
        return Ok(path.trim_end_matches('/').to_string());
    }
    relative(&path)
}

fn join_remote_path(root: &str, path: &str) -> String {
    if path.is_empty() {
        let r = root.trim_end_matches(['/', '\\']);
        return if r.is_empty() && root.starts_with('/') {
            "/".to_string()
        } else {
            r.to_string()
        };
    }
    if is_absolute_remote_path(path) {
        return path.to_string();
    }
    format!("{}/{}", root.trim_end_matches(['/', '\\']), path)
}

pub fn relative(raw: &str) -> Result<String> {
    let path = raw.replace('\\', "/");
    ensure!(
        !path.starts_with('/')
            && !path.contains([':', '\0'])
            && !path.split('/').any(|s| s == ".." || s.ends_with(' ')),
        "Use a relative workspace path"
    );
    Ok(path
        .split('/')
        .filter(|x| !x.is_empty() && *x != ".")
        .collect::<Vec<_>>()
        .join("/"))
}
pub async fn execute(
    db: &DbPool,
    key: &[u8; 32],
    (id, root): &(String, String),
    name: &str,
    args: &Value,
) -> Result<Value> {
    let ws = get_workspace(db, id).await?;
    let mut normalized = args.clone();
    if let Some(action) = match name {
        "git_status" => Some("status"), "git_log" => Some("history"),
        "git_diff" if args["staged"]==true => Some("staged"),
        "git_diff" => Some("diff"), _ => None,
    } { normalized["action"] = json!(action); }
    let args = &normalized;
    let op = match name {
        "list_files" => "list",
        "raw" => "raw",
        "read" => "text",
        "glob" => "glob",
        "grep" => "grep",
        "delete_file" => "delete",
        "move_file" => "move",
        "mkdir" => "mkdir",
        "git_inspect" | "git_status" | "git_log" | "git_diff" => "inspect",
        "binary_write" => "binary",
        "remote_fetch" => "fetch",
        "remote_browser" => "browser",
        "remote_batch" => "batch",
        "remote_pty" => "pty",
        "git" => "git",
        "lsp" => "lsp",
        "process_list" => "processes",
        "process_kill" => "kill",
        "read_file" => "read",
        "write_file" | "edit" => "write",
        "run_command" | "terminal_run" | "terminal" | "run_task" => "run",
        _ => bail!("Remote workspace does not support {name}"),
    };
    let path = resolve_remote_path(
        args[if op == "run" || op=="pty" { "cwd" } else { "path" }]
            .as_str()
            .unwrap_or(""),
    )?;
    let mut body = json!({"action":op,"root":root,"path":path,"args":args});
    if matches!(op, "delete" | "mkdir") {
        ensure!(!path.is_empty(), "Select a file");
    }
    if op == "move" {
        for k in ["from", "to"] {
            let v = resolve_remote_path(args[k].as_str().context("Missing path")?)?;
            ensure!(!v.is_empty(), "Missing path");
            body[k] = json!(v);
        }
    }
    if op == "git" {
        ensure!(
            matches!(
                args["action"].as_str(),
                Some("stage" | "unstage" | "switch_branch" | "create_branch")
            ),
            "Use terminal_run for other Git operations"
        );
        if matches!(args["action"].as_str(), Some("stage" | "unstage")) {
            let paths = args["paths"].as_array().context("Exact file paths required")?;
            ensure!(!paths.is_empty(), "Select files");
            for entry in paths {
                ensure!(
                    !relative(entry.as_str().context("Invalid path")?)?.is_empty(),
                    "Select files"
                );
            }
        }
    }
    if op == "inspect" {
        if let Some(hash) = args["hash"].as_str() {
            ensure!(
                matches!(hash.len(), 40 | 64) && hash.bytes().all(|b| b.is_ascii_hexdigit()),
                "Full commit hash required"
            );
        }
    }
    if op == "run" {
        ensure!(
            matches!(args["action"].as_str(), None | Some("run")),
            "Use a terminal session for interactive actions"
        );
        body["command"] = json!(args["command"].as_str().context("Missing command")?);
    }
    if op == "write" {
        ensure!(!path.is_empty(), "Missing filename");
        body["revision"] = args["revision"].clone();
        let content = if name == "edit" {
            let before = send(db, key, &ws, json!({"action":"read","root":root,"path":path})).await?;
            body["revision"] = before["revision"].clone();
            let text = before["content"].as_str().context("Text files only")?;
            let from = args["oldString"]
                .as_str()
                .or_else(|| args["target"].as_str())
                .context("Missing oldString / target")?;
            let to = args["newString"]
                .as_str()
                .or_else(|| args["replacement"].as_str())
                .context("Missing newString / replacement")?;
            let replace_all = args["replaceAll"] == true;
            ensure!(!from.is_empty(), "oldString / target cannot be empty");
            let count = text.matches(from).count();
            ensure!(count > 0, "Target text not found in file");
            if replace_all {
                text.replace(from, to)
            } else {
                ensure!(
                    count == 1,
                    "Target must occur exactly once (found {count} matches; pass replaceAll: true to replace all)"
                );
                text.replacen(from, to, 1)
            }
        } else {
            args["content"].as_str().context("Missing content")?.to_string()
        };
        ensure!(content.len() <= 1048576, "File exceeds 1 MiB");
        body["content"] = json!(content);
    }
    let mut out = send(db, key, &ws, body).await?;
    if op == "read" {
        let text = out["content"].as_str().context("Expected a text file")?;
        let offset = args["offset"].as_u64().unwrap_or(1).saturating_sub(1) as usize;
        let limit = args["limit"].as_u64().unwrap_or(400).min(2000) as usize;
        out = json!({"content":text.lines().skip(offset).take(limit).collect::<Vec<_>>().join("\n").chars().take(64000).collect::<String>(),"lines":text.lines().count()});
    }
    Ok(out)
}

/// Picker operations are separate from the tool dispatcher: browsing is
/// authenticated but not limited to an already selected chat directory.
pub async fn browse(
    db: &DbPool,
    key: &[u8; 32],
    ws: &RemoteWorkspaceDto,
    folder: &str,
    create: Option<&str>,
) -> Result<Value> {
    let mut dir = folder.trim().to_owned();
    ensure!(
        !dir.contains(['\0', '\r', '\n']) && !dir.split(['/', '\\']).any(|p| p == ".."),
        "Invalid remote path"
    );
    if let Some(name) = create {
        let name = name.trim();
        ensure!(
            !dir.is_empty()
                && !matches!(name, "" | "." | "..")
                && !name.contains(['/', '\\', ':', '\0', '\n', '\r']),
            "Enter a single folder name"
        );
        dir = format!("{}/{}", dir.trim_end_matches(['/', '\\']), name);
        send(
            db,
            key,
            ws,
            json!({"action":"new_dir","root":dir,"path":""}),
        )
        .await?;
    }
    let mut out = send(db, key, ws, json!({"action":"browse","root":dir,"path":""})).await?;
    ensure!(
        out["path"].is_string() && out["entries"].is_array(),
        "Agent does not support folder browsing"
    );
    let mut roots = vec![];
    if let Some(home) = out["home"].as_str() {
        roots.push(json!({"label":"Home","path":home}));
    }
    for r in out["roots"].as_array().into_iter().flatten() {
        if let Some(p) = r["path"].as_str().or(r.as_str()) {
            roots.push(json!({"label":p,"path":p}))
        }
    }
    out["roots"] = json!(roots);
    Ok(out)
}

pub async fn verify_folder(
    db: &DbPool,
    key: &[u8; 32],
    ws: &RemoteWorkspaceDto,
    folder: &str,
) -> Result<String> {
    let root = folder.trim().replace('\\', "/");
    let drive =
        root.as_bytes().get(1..3) == Some(b":/") && root.as_bytes()[0].is_ascii_alphabetic();
    ensure!(
        (root.starts_with('/') && !root.starts_with("//") || drive && ws.transport == "exe")
            && !root.contains(['\0', '\r', '\n'])
            && !root.split('/').any(|p| matches!(p, ".." | "."))
            && root.trim_end_matches('/').len() > if drive { 2 } else { 0 },
        "Choose an absolute project folder, not a drive root"
    );
    let target = (ws.id.clone(), root.clone());
    if execute(db, key, &target, "list_files", &json!({}))
        .await
        .is_err()
    {
        ensure!(ws.transport == "exe", "Cannot open that SSH directory");
        let exists = browse(db, key, ws, &root, None).await?;
        ensure!(
            exists["path"].as_str().is_some_and(|p| p
                .replace('\\', "/")
                .trim_end_matches('/')
                .eq_ignore_ascii_case(root.trim_end_matches('/'))),
            "Agent returned another folder"
        );
        send(
            db,
            key,
            ws,
            json!({"action":"register","root":root,"path":""}),
        )
        .await?;
        execute(db, key, &target, "list_files", &json!({})).await?;
    }
    Ok(root)
}

async fn send(db: &DbPool, key: &[u8; 32], ws: &RemoteWorkspaceDto, body: Value) -> Result<Value> {
    if ws.transport == "ssh" {
        let mut body=body;
        if body["action"]=="text"{body["action"]=json!("read");}
        return ssh(db, key, ws, body).await;
    }
    ensure!(ws.transport == "exe", "Unsupported transport");
    let base = ws
        .base_url
        .as_deref()
        .context("Missing URL")?
        .trim_end_matches('/');
    let url = reqwest::Url::parse(base)?;
    ensure!(
        url.scheme() == "https" || matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")),
        "Use HTTPS or a local tunnel"
    );
    let path = join_remote_path(
        body["root"].as_str().unwrap(),
        body["path"].as_str().unwrap(),
    );
    let http = http_builder(ws)?
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(72))
        .build()?;
    let op = body["action"].as_str().unwrap();
    let request = match op {
        "browse"=>http.get(format!("{base}/api/browse")).query(&[("path",body["root"].as_str().unwrap()),("home","1")]),
        "new_dir"=>http.post(format!("{base}/api/browse/mkdir")).json(&json!({"path":body["root"]})),
        "register"=>http.post(format!("{base}/api/settings")).json(&json!({"roots":[body["root"]]})),
        "raw"|"text"=>http.get(format!("{base}/api/read")).query(&[("path",&path)]),
        "delete"|"mkdir"=>http.post(format!("{base}/api/{op}")).json(&json!({"path":path})),
        "move"=>http.post(format!("{base}/api/move")).json(&json!({"from":join_remote_path(body["root"].as_str().unwrap(),body["from"].as_str().unwrap()),"to":join_remote_path(body["root"].as_str().unwrap(),body["to"].as_str().unwrap())})),
        "grep"|"glob"=>http.get(format!("{base}/api/{op}")).query(&[("path",path.as_str()),("pattern",body["args"]["pattern"].as_str().context("Missing pattern")?),("limit","150")]),
        "binary"=>http.post(format!("{base}/api/write")).json(&json!({"path":path,"base64":body["args"]["base64"]})),
        "fetch"=>http.post(format!("{base}/api/fetch")).json(&body["args"]),
        "batch"=>http.post(format!("{base}/api/workspace/batch")).json(&json!({"cwd":body["root"],"changes":body["args"]["changes"]})),
        "browser"=>{
            let action=body["args"]["action"].as_str().context("Missing browser action")?;
            ensure!(action.bytes().all(|b|b.is_ascii_lowercase()||b==b'-'),"Invalid browser action");
            http.post(format!("{base}/api/browser/{action}")).json(&body["args"])
        }
        "pty"=>{
            let mut args=body["args"].clone();
            args["cwd"]=json!(path);
            if args["shell"]=="cmd" {args["shell"]=json!("cmd.exe");}
            if args["shell"]=="powershell" {args["shell"]=json!("powershell.exe");}
            let url=format!("{base}/api/terminal/sessions");
            let action=args["action"].as_str().context("No terminal action")?;
            let id=args["sessionId"].as_str().unwrap_or("");
            ensure!(matches!(action,"create"|"list") || (!id.is_empty() && id.bytes().all(|b|b.is_ascii_hexdigit())), "Invalid session");
            let scope=args["scope"].as_str().context("Missing scope")?;
            match action{
                "create"=>http.post(url).json(&args),
                "list"=>http.get(url).query(&[("scope",scope)]),
                "close"=>http.delete(format!("{url}/{id}")).query(&[("scope",scope)]),
                "read"=>http.get(format!("{url}/{id}/output")).query(&[("scope",scope)]).query(&[("since",args["since"].as_u64().unwrap_or(0)),("waitMs",args["waitMs"].as_u64().unwrap_or(0).min(30000))]),
                "input"|"focus"|"release"|"run"=>http.post(format!("{url}/{id}/{action}")).json(&args),
                _=>bail!("Unsupported PTY action")
            }
        },
        "processes"=>http.get(format!("{base}/api/exec/processes")),
        "kill"=>http.post(format!("{base}/api/exec/kill")).json(&json!({"id":body["args"].get("id").or(body["args"].get("sessionId")).context("Missing process")?})),
        "lsp"=>{let mut data=body["args"].clone();data["path"]=json!(path);http.post(format!("{base}/api/lsp")).json(&data)},
        "inspect"=>{
          let action=match body["args"]["action"].as_str(){Some("staged"|"blame")=>"inspect",Some("branches"|"status")=>"status",Some("history")=>"log",Some("files")=>"commit-files",Some("commit_diff"|"diff")=>"diff",_=>bail!("Use terminal_run for this Git inspection")};
          let mut request=http.get(format!("{base}/api/git/{action}")).query(&[("cwd",&body["root"])]);
          for field in ["action","line","path","hash","limit"]{if let Some(value)=body["args"].get(field){request=request.query(&[(field,value)]);}}
          request
        }
        "git"=>{
          let action=body["args"]["action"].as_str().unwrap();
          let (route,data)=if action.ends_with("_branch"){("branch",json!({"cwd":body["root"],"name":body["args"]["branch"],"create":action=="create_branch"}))}else{(action,json!({"cwd":body["root"],"paths":body["args"]["paths"]}))};
          http.post(format!("{base}/api/git/{route}")).json(&data)
        }
        "run" if body["args"]["background"]==true=>http.post(format!("{base}/api/exec/background")).json(&json!({"cwd":path,"command":body["command"]})),
        "read" | "list" => http.get(format!("{base}/api/{op}")).query(&[("path", &path)]),
        "write" => http
            .post(format!("{base}/api/write"))
            .json(&{
                let mut v=json!({"path":path,"content":body["content"]});
                if !body["revision"].is_null(){v["revision"]=body["revision"].clone();}
                v
            }),
        "run" => http
            .post(format!("{base}/api/exec"))
            .json(&json!({"cwd":path,"command":body["command"],"timeoutMs":60000})),
        _=>bail!("Unsupported remote operation"),
    };
    let token = resolve_decrypted_token(db, key, &ws.id).await?.context("Missing token")?;
    let mut res = request
        .bearer_auth(&token)
        .send()
        .await.map_err(|e|e.without_url())?;
    let status=res.status();
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await? {
        ensure!(bytes.len() + chunk.len() <= 4194304, "Response exceeds 4 MiB");
        bytes.extend_from_slice(&chunk);
    }
    if !status.is_success() {
        let reason=serde_json::from_slice::<Value>(&bytes).ok()
            .and_then(|v|v["error"].as_str().map(|s|s.chars().take(500).collect::<String>())).unwrap_or_default();
        bail!("Remote {op} HTTP {status}: {reason}");
    }
    if bytes.is_empty() && op == "write" {
        return Ok(json!({"ok":true}));
    }
    let result:Value=serde_json::from_slice(&bytes)?;
    if op=="pty" && body["args"]["action"]=="create" {
        // PowerShell emits its initial prompt after the session is registered.
        // Running before that makes the first prompt look like command completion.
        if let Some(id)=result["id"].as_str().filter(|s|s.bytes().all(|b|b.is_ascii_hexdigit())) {
            let mut since=0;
            let deadline=tokio::time::Instant::now()+Duration::from_secs(4);
            while tokio::time::Instant::now()<deadline {
                let Ok(response)=http.get(format!("{base}/api/terminal/sessions/{id}/output"))
                    .query(&[("scope",body["args"]["scope"].as_str().unwrap_or("")),("waitMs","800")])
                    .bearer_auth(&token)
                    .query(&[("since",since)])
                    .timeout(Duration::from_secs(2)).send().await else {break};
                if !response.status().is_success(){break;}
                let Ok(snapshot)=response.json::<Value>().await else {break};
                if snapshot["integration"]!=true || snapshot["lastExitCode"].is_number() || snapshot["exited"]==true{break;}
                since=snapshot["offset"].as_u64().unwrap_or(since);
            }
        }
    }
    Ok(result)
}
#[test]
fn remote_paths() {
    assert!(relative("../private").is_err());
    assert!(relative(r"C:\folder").is_err());
    assert_eq!(relative("./src/main.rs").unwrap(), "src/main.rs");
    assert_eq!(resolve_remote_path(r"D:\vcore-bro-test.txt").unwrap(), "D:/vcore-bro-test.txt");
    assert_eq!(resolve_remote_path("/tmp/test.txt").unwrap(), "/tmp/test.txt");
    assert!(resolve_remote_path(r"D:\..\Windows").is_err());
    assert!(resolve_remote_path(r"\\server\share\a.txt").is_err());
    assert_eq!(join_remote_path("C:/Users/me/ws", "D:/test.txt"), "D:/test.txt");
    assert_eq!(join_remote_path("C:/Users/me/ws", "src/a.rs"), "C:/Users/me/ws/src/a.rs");
    // Workspace roots keep their normalized form without a trailing slash.
    assert_eq!(join_remote_path("C:/work", ""), "C:/work");
    assert_eq!(join_remote_path("C:/work/", ""), "C:/work");
    assert_eq!(join_remote_path("/home/me/ws", ""), "/home/me/ws");
    assert_eq!(join_remote_path("/", ""), "/");
}

#[test]
fn ssh_process_supports_key_and_password_modes() {
    let ws = RemoteWorkspaceDto {
        id: "ws-1".into(),
        owner_id: "u-1".into(),
        name: "Linux Box".into(),
        transport: "ssh".into(),
        base_url: None,
        has_token: false,
        ssh_host: Some("10.0.0.10".into()),
        ssh_port: Some(2222),
        ssh_username: Some("ubuntu".into()),
        ssh_auth_mode: "key".into(),
        has_ssh_auth: false,
        ssh_host_key: None,
        agent_capabilities: json!({}),
        last_seen_at: None,
        created_at: String::new(),
        updated_at: String::new(),
    };

    let key_cmd = ssh_process_with_auth(&ws, false, SshAuth::Key(None)).unwrap();
    let key_args: Vec<String> = key_cmd
        .as_std()
        .get_args()
        .map(|a| a.to_string_lossy().to_string())
        .collect();
    assert!(key_args.iter().any(|a| a == "-oBatchMode=yes"));
    assert!(!key_args.iter().any(|a| a == "-oPubkeyAuthentication=no"));

    let pw_cmd = ssh_process_with_auth(&ws, true, SshAuth::Password("p@ss word!")).unwrap();
    let pw_args: Vec<String> = pw_cmd
        .as_std()
        .get_args()
        .map(|a| a.to_string_lossy().to_string())
        .collect();
    assert!(!pw_args.iter().any(|a| a == "-oBatchMode=yes"));
    assert!(pw_args.iter().any(|a| a == "-oPubkeyAuthentication=no"));
    assert!(pw_args.iter().any(|a| a == "-oNumberOfPasswordPrompts=1"));
    let pw_envs: std::collections::HashMap<String, String> = pw_cmd
        .as_std()
        .get_envs()
        .filter_map(|(k, v)| Some((k.to_string_lossy().to_string(), v?.to_string_lossy().to_string())))
        .collect();
    assert_eq!(pw_envs.get("SSH_ASKPASS_REQUIRE").map(String::as_str), Some("force"));
    assert_eq!(pw_envs.get(ASKPASS_MODE_ENV).map(String::as_str), Some("1"));
    assert_eq!(pw_envs.get(ASKPASS_SECRET_ENV).map(String::as_str), Some("p@ss word!"));

    assert!(ssh_process_with_auth(&ws, false, SshAuth::Password("")).is_err());
}

fn format_http_err(op: &str, err: reqwest::Error) -> anyhow::Error {
    let clean = err.without_url();
    let mut parts = vec![clean.to_string()];
    let mut cur: Option<&(dyn std::error::Error + 'static)> = std::error::Error::source(&clean);
    while let Some(src) = cur {
        let msg = src.to_string();
        if !msg.is_empty() && parts.last().map(String::as_str) != Some(msg.as_str()) {
            parts.push(msg);
        }
        cur = src.source();
    }
    anyhow::anyhow!("Remote {op}: {}", parts.join(": "))
}

pub async fn git_http(
    db: &DbPool,
    key: &[u8; 32],
    ws: &RemoteWorkspaceDto,
    action: &str,
    method: reqwest::Method,
    query: &[(&str, &str)],
    body: Option<Value>,
) -> Result<Value> {
    ensure!(ws.transport == "exe", "HTTP git requires an EXE remote workspace");
    let base = ws
        .base_url
        .as_deref()
        .context("Missing URL")?
        .trim_end_matches('/');
    let url = reqwest::Url::parse(base)?;
    ensure!(
        url.scheme() == "https" || matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")),
        "Use HTTPS or a local tunnel"
    );
    let token = resolve_decrypted_token(db, key, &ws.id)
        .await?
        .context("Missing token")?;
    let endpoint = format!("{base}/api/git/{action}");

    let send_once = |target_ws: &RemoteWorkspaceDto| {
        let target_ws = target_ws.clone();
        let endpoint = endpoint.clone();
        let method = method.clone();
        let body = body.clone();
        let token = token.clone();
        let action_label = format!("git {action}");
        let query_owned: Vec<(String, String)> = query
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect();
        async move {
            let http = http_builder(&target_ws)?
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(72))
                .build()?;
            let mut request = http.request(method, endpoint);
            if !query_owned.is_empty() {
                request = request.query(&query_owned);
            }
            if let Some(payload) = body {
                request = request.json(&payload);
            }
            request
                .bearer_auth(&token)
                .send()
                .await
                .map_err(|e| format_http_err(&action_label, e))
        }
    };

    let mut res = match send_once(ws).await {
        Ok(r) => r,
        Err(first_err) => {
            if let Ok(Some(pinned_ws)) = crate::store::refresh_tls_pin(db, ws).await {
                send_once(&pinned_ws).await?
            } else {
                return Err(first_err);
            }
        }
    };
    let status = res.status();
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await? {
        ensure!(bytes.len() + chunk.len() <= 4194304, "Response exceeds 4 MiB");
        bytes.extend_from_slice(&chunk);
    }
    if !status.is_success() {
        let reason = serde_json::from_slice::<Value>(&bytes)
            .ok()
            .and_then(|v| {
                v["error"]
                    .as_str()
                    .map(|s| s.chars().take(500).collect::<String>())
            })
            .unwrap_or_default();
        bail!("Remote git {action} HTTP {status}: {reason}");
    }
    if bytes.is_empty() {
        return Ok(json!({ "ok": true }));
    }
    Ok(serde_json::from_slice(&bytes)?)
}

pub fn http_builder(ws: &RemoteWorkspaceDto) -> Result<reqwest::ClientBuilder> {
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none());
    if let Some(hex) = ws
        .ssh_host_key
        .as_deref()
        .and_then(|value| value.strip_prefix("tls:"))
    {
        builder = builder
            .tls_built_in_root_certs(false)
            .add_root_certificate(reqwest::Certificate::from_der(&hex::decode(hex)?)?);
    }
    Ok(builder)
}
