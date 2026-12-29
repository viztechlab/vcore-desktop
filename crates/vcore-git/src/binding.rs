//! Repository git credential binding + machine-wide git login.
//!
//! Concept ported from DPCORE `remote-workspace/git-binding.js` and
//! `git-machine-login.js`:
//!
//! * `system`      - the machine's own git credential chain answers (default)
//! * `https-token` - `.git/config` gets our credential helper; the token itself
//!                    lives only in server memory and is served over loopback
//! * `ssh-key`     - `.git/config` gets `core.sshCommand = ssh -i <key> ...`
//!
//! A machine-wide login (what `gh auth login` / `glab auth login` would do)
//! goes through git's own `store` helper into `~/.git-credentials`.

use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

pub const HELPER_MARK: &str = "git-credential-vcore";
const MARK_USE_HTTP_PATH: &str = "vcore.credentialUseHttpPath";
const MARK_SSH_COMMAND: &str = "vcore.sshCommand";
const MARK_SSH_PREVIOUS: &str = "vcore.sshCommandPrevious";
const MARK_MACHINE_HELPER: &str = "vcore.machineLogin.storeHelper";
const MARK_MACHINE_PREVIOUS: &str = "vcore.machineLogin.previousHelpers";
pub const TRANSPORTS: [&str; 3] = ["system", "https-token", "ssh-key"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitRemoteInfo {
    /// `https`, `ssh` or `other`.
    pub kind: String,
    pub host: String,
    pub path: String,
    #[serde(default)]
    pub user: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBindingSnapshot {
    pub initialized: bool,
    pub remote_url: Option<String>,
    pub remote: Option<GitRemoteInfo>,
    pub transport: String,
    pub ssh_key_path: Option<String>,
    pub helper_installed: bool,
    pub ssh_command_ours: bool,
    #[serde(default)]
    pub machine_helpers: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MachineLoginStatus {
    pub host: String,
    pub logged_in: bool,
    pub username: Option<String>,
    pub store_helper: bool,
}

pub fn clean_repo_path(raw: &str) -> String {
    let mut s = raw.trim().trim_start_matches('/').trim_end_matches('/').to_string();
    if s.len() >= 4 && s[s.len() - 4..].eq_ignore_ascii_case(".git") {
        s.truncate(s.len() - 4);
    }
    s.trim_end_matches('/').to_string()
}

/// Parse an HTTPS/HTTP/SSH git remote into host + repo path.
pub fn parse_git_remote(raw: &str) -> Option<GitRemoteInfo> {
    let value = raw.trim();
    if value.is_empty() {
        return None;
    }
    if let Some(idx) = value.find("://") {
        let scheme = value[..idx].to_ascii_lowercase();
        let rest = &value[idx + 3..];
        let (authority, path_raw) = match rest.find('/') {
            Some(i) => (&rest[..i], &rest[i + 1..]),
            None => (rest, ""),
        };
        let (user, host_port) = match authority.rsplit_once('@') {
            Some((u, h)) => (Some(u.to_string()), h),
            None => (None, authority),
        };
        let host_only = if let Some(inner) = host_port.strip_prefix('[') {
            inner.split(']').next().unwrap_or(host_port)
        } else {
            host_port.split(':').next().unwrap_or(host_port)
        };
        let kind = match scheme.as_str() {
            "https" | "http" => "https",
            "ssh" => "ssh",
            _ => "other",
        };
        return Some(GitRemoteInfo {
            kind: kind.to_string(),
            host: host_only.to_ascii_lowercase(),
            path: clean_repo_path(path_raw),
            user: user.filter(|u| !u.is_empty()),
        });
    }
    // scp-like: git@github.com:owner/repo.git
    if let Some(colon) = value.find(':') {
        let (left, right) = value.split_at(colon);
        let path_raw = &right[1..];
        if !left.contains('/') && !left.contains('\\') {
            let (user, host_raw) = match left.rsplit_once('@') {
                Some((u, h)) => (Some(u.to_string()), h),
                None => (None, left),
            };
            if !host_raw.is_empty() {
                return Some(GitRemoteInfo {
                    kind: "ssh".to_string(),
                    host: host_raw.to_ascii_lowercase(),
                    path: clean_repo_path(path_raw),
                    user: user.filter(|u| !u.is_empty()),
                });
            }
        }
    }
    Some(GitRemoteInfo {
        kind: "other".to_string(),
        host: String::new(),
        path: String::new(),
        user: None,
    })
}

fn is_our_helper(value: &str, marker: &str) -> bool {
    value.starts_with('!') && value.contains(marker)
}

pub fn home_dir() -> PathBuf {
    if let Ok(p) = std::env::var("USERPROFILE") {
        if !p.trim().is_empty() {
            return PathBuf::from(p);
        }
    }
    if let Ok(p) = std::env::var("HOME") {
        if !p.trim().is_empty() {
            return PathBuf::from(p);
        }
    }
    PathBuf::from(".")
}

pub fn expand_home(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        return home_dir().join(rest).to_string_lossy().to_string();
    }
    trimmed.to_string()
}

struct GitOutput {
    code: i32,
    stdout: String,
    stderr: String,
}

async fn run_git_raw(
    args: &[&str],
    cwd: Option<&Path>,
    stdin_data: Option<&str>,
) -> Result<GitOutput> {
    let mut cmd = Command::new("git");
    if let Some(cwd) = cwd {
        cmd.arg("-C").arg(cwd);
    }
    cmd.args(args);
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.stdin(if stdin_data.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    });
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(vcore_core::CREATE_NO_WINDOW);
    let mut child = cmd
        .spawn()
        .context("git is not installed or not on PATH")?;
    if let Some(data) = stdin_data {
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| anyhow!("git stdin unavailable"))?;
        stdin.write_all(data.as_bytes()).await?;
        drop(stdin);
    }
    let out = child.wait_with_output().await?;
    Ok(GitOutput {
        code: out.status.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&out.stdout).to_string(),
        stderr: String::from_utf8_lossy(&out.stderr).to_string(),
    })
}

fn split_config_values(stdout: &str) -> Vec<String> {
    let mut lines: Vec<String> = stdout
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l).to_string())
        .collect();
    if lines.last().map(|s| s.is_empty()).unwrap_or(false) {
        lines.pop();
    }
    lines
}

async fn config_get_all(root: &Path, key: &str) -> Result<Vec<String>> {
    let out = run_git_raw(&["config", "--local", "--get-all", key], Some(root), None).await?;
    if out.code != 0 {
        return Ok(Vec::new());
    }
    Ok(split_config_values(&out.stdout))
}

async fn config_get_one(root: &Path, key: &str) -> Result<Option<String>> {
    let out = run_git_raw(&["config", "--local", "--get", key], Some(root), None).await?;
    if out.code != 0 {
        return Ok(None);
    }
    let value = out.stdout.trim_end_matches(['\r', '\n']).to_string();
    Ok(Some(value))
}

async fn config_set_one(root: &Path, key: &str, value: &str) -> Result<()> {
    let out = run_git_raw(&["config", "--local", key, value], Some(root), None).await?;
    if out.code != 0 {
        bail!(
            "{}",
            out.stderr.trim()
                .if_empty(|| format!("Failed to write {key}."))
        );
    }
    Ok(())
}

async fn config_add_one(root: &Path, key: &str, value: &str) -> Result<()> {
    let out = run_git_raw(&["config", "--local", "--add", key, value], Some(root), None).await?;
    if out.code != 0 {
        bail!(
            "{}",
            out.stderr.trim()
                .if_empty(|| format!("Failed to add {key}."))
        );
    }
    Ok(())
}

async fn config_unset(root: &Path, key: &str) -> Result<()> {
    let out = run_git_raw(&["config", "--local", "--unset-all", key], Some(root), None).await?;
    if out.code != 0 && out.code != 5 {
        bail!(
            "{}",
            out.stderr.trim()
                .if_empty(|| format!("Failed to clear {key}."))
        );
    }
    Ok(())
}

trait IfEmpty {
    fn if_empty(self, fallback: impl FnOnce() -> String) -> String;
}
impl IfEmpty for &str {
    fn if_empty(self, fallback: impl FnOnce() -> String) -> String {
        if self.is_empty() {
            fallback()
        } else {
            self.to_string()
        }
    }
}

pub fn build_ssh_command(key_path: Option<&str>) -> Result<String> {
    let key = key_path.unwrap_or("").trim();
    if key.is_empty() {
        return Ok("ssh -o BatchMode=yes".to_string());
    }
    if key.contains('"') || key.contains('\n') || key.contains('\r') {
        bail!("The SSH key path contains a quote or a newline, which cannot be written into core.sshCommand.");
    }
    Ok(format!(
        "ssh -i \"{key}\" -o IdentitiesOnly=yes -o BatchMode=yes"
    ))
}

pub fn parse_ssh_command_key(command: &str) -> Option<String> {
    let marker = "-i \"";
    let start = command.find(marker)? + marker.len();
    let rest = &command[start..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}

/// Read the repository's current binding straight from its own `.git/config`.
pub async fn binding_read(root: &Path, helper_marker: &str) -> Result<GitBindingSnapshot> {
    let inside = run_git_raw(
        &["rev-parse", "--is-inside-work-tree"],
        Some(root),
        None,
    )
    .await?;
    let initialized = inside.code == 0 && inside.stdout.trim() == "true";
    if !initialized {
        return Ok(GitBindingSnapshot {
            initialized: false,
            remote_url: None,
            remote: None,
            transport: "system".to_string(),
            ssh_key_path: None,
            helper_installed: false,
            ssh_command_ours: false,
            machine_helpers: Vec::new(),
        });
    }
    let url_out = run_git_raw(&["remote", "get-url", "origin"], Some(root), None).await?;
    let remote_url = if url_out.code == 0 {
        let t = url_out.stdout.trim();
        if t.is_empty() {
            None
        } else {
            Some(t.to_string())
        }
    } else {
        None
    };
    let remote = remote_url.as_deref().and_then(parse_git_remote);
    let helpers = config_get_all(root, "credential.helper")
        .await
        .unwrap_or_default();
    let helper_installed = helpers
        .iter()
        .any(|v| is_our_helper(v, helper_marker));
    let ssh_command = config_get_one(root, "core.sshCommand").await?;
    let ssh_marker = config_get_one(root, MARK_SSH_COMMAND).await?;
    let ssh_ours = match (&ssh_command, &ssh_marker) {
        (Some(c), Some(m)) => !c.is_empty() && c == m,
        _ => false,
    };
    let transport = if helper_installed {
        "https-token"
    } else if ssh_ours {
        "ssh-key"
    } else {
        "system"
    };
    let ssh_key_path = if ssh_ours {
        ssh_command.as_deref().and_then(parse_ssh_command_key)
    } else {
        None
    };
    let machine_helpers = helpers
        .into_iter()
        .filter(|v| !v.is_empty() && !is_our_helper(v, helper_marker))
        .collect();
    Ok(GitBindingSnapshot {
        initialized: true,
        remote_url,
        remote,
        transport: transport.to_string(),
        ssh_key_path,
        helper_installed,
        ssh_command_ours: ssh_ours,
        machine_helpers,
    })
}

/// Write (or clear) the repository binding and return the fresh state.
pub async fn apply_git_binding(
    root: &Path,
    transport: &str,
    ssh_key_path: Option<&str>,
    helper_command: Option<&str>,
    helper_marker: &str,
) -> Result<GitBindingSnapshot> {
    if !TRANSPORTS.contains(&transport) {
        bail!("transport must be one of: {}", TRANSPORTS.join(", "));
    }
    let before = binding_read(root, helper_marker).await?;
    if !before.initialized {
        bail!("That folder is not a git repository.");
    }
    let kind = before
        .remote
        .as_ref()
        .map(|r| r.kind.as_str())
        .unwrap_or("other");
    if transport == "https-token" && kind != "https" {
        bail!(
            "{}",
            if kind == "ssh" {
                "This repository's origin is SSH, so an access token cannot answer for it. Change the remote to https:// first, or bind an SSH key."
            } else {
                "This repository's origin is not an HTTPS URL, so an access token cannot answer for it. Change the remote to https:// first, or bind an SSH key."
            }
        );
    }
    if transport == "ssh-key" && kind != "ssh" {
        bail!(
            "{}",
            if kind == "https" {
                "This repository's origin is HTTPS, so an SSH key cannot answer for it. Change the remote to git@host:owner/repo first, or bind an access token."
            } else {
                "This repository's origin is not an SSH URL, so an SSH key cannot answer for it. Change the remote to git@host:owner/repo first, or bind an access token."
            }
        );
    }
    if transport == "https-token" && helper_command.map(str::trim).unwrap_or("").is_empty() {
        bail!("The credential helper is not available on this machine yet.");
    }

    // --- credential.helper: our entry, always after an empty reset -----------
    let current = config_get_all(root, "credential.helper").await?;
    let mut others: Vec<String> = Vec::new();
    for value in &current {
        if !is_our_helper(value, helper_marker) {
            others.push(value.clone());
            continue;
        }
        if others.last().map(|s| s.is_empty()).unwrap_or(false) {
            others.pop();
        }
    }
    let mut wanted = others;
    if transport == "https-token" {
        wanted.push(String::new());
        wanted.push(helper_command.unwrap_or("").trim().to_string());
    }
    if current != wanted {
        config_unset(root, "credential.helper").await?;
        for value in &wanted {
            config_add_one(root, "credential.helper", value).await?;
        }
    }

    // --- credential.useHttpPath: only ours ---------------------------------
    let owned_path = config_get_one(root, MARK_USE_HTTP_PATH).await?;
    if transport == "https-token" && owned_path.is_none() {
        if config_get_one(root, "credential.useHttpPath").await?.is_none() {
            config_set_one(root, "credential.useHttpPath", "true").await?;
            config_set_one(root, MARK_USE_HTTP_PATH, "true").await?;
        }
    } else if transport != "https-token" && owned_path.is_some() {
        config_unset(root, "credential.useHttpPath").await?;
        config_unset(root, MARK_USE_HTTP_PATH).await?;
    }

    // --- core.sshCommand: only the exact value we wrote ---------------------
    let ssh_marker = config_get_one(root, MARK_SSH_COMMAND).await?;
    if transport == "ssh-key" {
        let key = expand_home(ssh_key_path.unwrap_or(""));
        let command = build_ssh_command(Some(&key))?;
        let current_ssh = config_get_one(root, "core.sshCommand").await?;
        let ours = match (&current_ssh, &ssh_marker) {
            (Some(c), Some(m)) => c == m,
            _ => false,
        };
        if !ours {
            if let Some(cur) = current_ssh.as_deref().filter(|c| !c.is_empty()) {
                config_set_one(root, MARK_SSH_PREVIOUS, cur).await?;
            } else {
                config_unset(root, MARK_SSH_PREVIOUS).await?;
            }
        }
        config_set_one(root, "core.sshCommand", &command).await?;
        config_set_one(root, MARK_SSH_COMMAND, &command).await?;
    } else if ssh_marker.is_some() {
        let current_ssh = config_get_one(root, "core.sshCommand").await?;
        let previous = config_get_one(root, MARK_SSH_PREVIOUS).await?;
        if current_ssh.as_deref() == ssh_marker.as_deref() {
            if let Some(prev) = previous.as_deref().filter(|p| !p.is_empty()) {
                config_set_one(root, "core.sshCommand", prev).await?;
            } else {
                config_unset(root, "core.sshCommand").await?;
            }
        }
        config_unset(root, MARK_SSH_COMMAND).await?;
        config_unset(root, MARK_SSH_PREVIOUS).await?;
    }

    binding_read(root, helper_marker).await
}

// ---------------------------------------------------------------------------
// Machine-wide login: git's own `store` helper (~/.git-credentials)
// ---------------------------------------------------------------------------

fn is_store_helper(value: &str) -> bool {
    let v = value.trim();
    v == "store" || v.starts_with("store ")
}

fn temp_dir() -> PathBuf {
    std::env::temp_dir()
}

async fn config_global_get_all(key: &str) -> Result<Vec<String>> {
    let out = run_git_raw(
        &["config", "--global", "--get-all", key],
        Some(&temp_dir()),
        None,
    )
    .await?;
    if out.code != 0 {
        return Ok(Vec::new());
    }
    Ok(split_config_values(&out.stdout)
        .into_iter()
        .filter(|v| !v.is_empty())
        .collect())
}

async fn config_global_get_one(key: &str) -> Result<Option<String>> {
    let out = run_git_raw(
        &["config", "--global", "--get", key],
        Some(&temp_dir()),
        None,
    )
    .await?;
    if out.code != 0 {
        return Ok(None);
    }
    Ok(Some(out.stdout.trim_end_matches(['\r', '\n']).to_string()))
}

async fn config_global_unset(key: &str) -> Result<()> {
    let _ = run_git_raw(
        &["config", "--global", "--unset-all", key],
        Some(&temp_dir()),
        None,
    )
    .await?;
    Ok(())
}

async fn config_global_set(key: &str, value: &str) -> Result<()> {
    let out = run_git_raw(
        &["config", "--global", key, value],
        Some(&temp_dir()),
        None,
    )
    .await?;
    if out.code != 0 {
        bail!(
            "{}",
            out.stderr
                .trim()
                .if_empty(|| format!("Failed to write global {key}."))
        );
    }
    Ok(())
}

async fn config_global_add(key: &str, value: &str) -> Result<()> {
    let out = run_git_raw(
        &["config", "--global", "--add", key, value],
        Some(&temp_dir()),
        None,
    )
    .await?;
    if out.code != 0 {
        bail!(
            "{}",
            out.stderr
                .trim()
                .if_empty(|| format!("Failed to add global {key}."))
        );
    }
    Ok(())
}

fn parse_credential_output(text: &str) -> (Option<String>, Option<String>) {
    let mut username = None;
    let mut password = None;
    for line in text.lines() {
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        match k.trim() {
            "username" => username = Some(v.trim().to_string()),
            "password" => password = Some(v.trim().to_string()),
            _ => {}
        }
    }
    (username, password)
}

pub async fn machine_login_status(host: &str) -> Result<MachineLoginStatus> {
    let target = host.trim().to_lowercase();
    let target = if target.is_empty() {
        "github.com".to_string()
    } else {
        target
    };
    let input = format!("protocol=https\nhost={target}\n\n");
    let out = run_git_raw(
        &[
            "-c",
            "credential.helper=",
            "-c",
            "credential.helper=store",
            "credential",
            "fill",
        ],
        Some(&temp_dir()),
        Some(&input),
    )
    .await?;
    let (username, password) = if out.code == 0 {
        parse_credential_output(&out.stdout)
    } else {
        (None, None)
    };
    let helpers = config_global_get_all("credential.helper").await.unwrap_or_default();
    Ok(MachineLoginStatus {
        host: target,
        logged_in: password.map(|p| !p.is_empty()).unwrap_or(false),
        username: username.filter(|u| !u.is_empty()),
        store_helper: helpers.iter().any(|v| is_store_helper(v)),
    })
}

async fn ensure_store_helper() -> Result<bool> {
    let helpers = config_global_get_all("credential.helper").await?;
    if helpers.iter().any(|v| is_store_helper(v)) {
        return Ok(false);
    }
    let effective = run_git_raw(
        &["config", "--show-origin", "--get-all", "credential.helper"],
        Some(&temp_dir()),
        None,
    )
    .await?;
    let mut others: Vec<String> = Vec::new();
    if effective.code == 0 {
        for line in effective.stdout.lines() {
            let value = line.split_once('\t').map(|(_, v)| v).unwrap_or(line).trim();
            if value.is_empty() || is_store_helper(value) {
                continue;
            }
            if !others.iter().any(|v| v == value) {
                others.push(value.to_string());
            }
        }
    }
    config_global_unset("credential.helper").await?;
    let mut wanted: Vec<String> = vec![String::new(), "store".to_string()];
    wanted.extend(others);
    for value in &wanted {
        config_global_add("credential.helper", value).await?;
    }
    config_global_set(MARK_MACHINE_HELPER, "true").await?;
    config_global_set(MARK_MACHINE_PREVIOUS, &json!(helpers).to_string()).await?;
    Ok(true)
}

pub async fn machine_login(
    host: &str,
    username: &str,
    token: &str,
) -> Result<(MachineLoginStatus, bool)> {
    let value = token.trim();
    if value.is_empty() {
        bail!("A token is required to sign in.");
    }
    if value.contains(['\r', '\n']) {
        bail!("That token contains a line break, which is not a valid credential.");
    }
    let target = host.trim().to_lowercase();
    let target = if target.is_empty() {
        "github.com".to_string()
    } else {
        target
    };
    let user = match username.trim() {
        "" => "x-access-token".to_string(),
        u => u.to_string(),
    };
    let added = ensure_store_helper().await?;
    let input = format!(
        "protocol=https\nhost={target}\nusername={user}\npassword={value}\n\n"
    );
    let out = run_git_raw(
        &[
            "-c",
            "credential.helper=",
            "-c",
            "credential.helper=store",
            "credential",
            "approve",
        ],
        Some(&temp_dir()),
        Some(&input),
    )
    .await?;
    if out.code != 0 {
        bail!(
            "{}",
            out.stderr
                .trim()
                .if_empty(|| "git could not store the credential on this machine.".to_string())
        );
    }
    let status = machine_login_status(&target).await?;
    if !status.logged_in {
        bail!("The credential was accepted but could not be read back from this machine.");
    }
    Ok((status, added))
}

pub async fn machine_logout(host: &str) -> Result<MachineLoginStatus> {
    let target = host.trim().to_lowercase();
    let target = if target.is_empty() {
        "github.com".to_string()
    } else {
        target
    };
    let input = format!("protocol=https\nhost={target}\n\n");
    let _ = run_git_raw(
        &[
            "-c",
            "credential.helper=",
            "-c",
            "credential.helper=store",
            "credential",
            "reject",
        ],
        Some(&temp_dir()),
        Some(&input),
    )
    .await?;
    let after = machine_login_status(&target).await?;
    if !after.logged_in {
        let marker = config_global_get_one(MARK_MACHINE_HELPER).await?;
        if marker.is_some() {
            let file_empty = match std::fs::read_to_string(home_dir().join(".git-credentials")) {
                Ok(text) => text.trim().is_empty(),
                Err(_) => true,
            };
            if file_empty {
                let previous_raw = config_global_get_one(MARK_MACHINE_PREVIOUS)
                    .await?
                    .unwrap_or_else(|| "[]".to_string());
                let previous: Vec<String> = serde_json::from_str(&previous_raw).unwrap_or_default();
                config_global_unset("credential.helper").await?;
                for value in &previous {
                    let _ = config_global_add("credential.helper", value).await;
                }
                config_global_unset(MARK_MACHINE_HELPER).await?;
                config_global_unset(MARK_MACHINE_PREVIOUS).await?;
            }
        }
    }
    Ok(after)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn parses_remote_urls_for_github_and_gitlab() {
        let gh = parse_git_remote("https://github.com/acme/app.git").unwrap();
        assert_eq!(gh.kind, "https");
        assert_eq!(gh.host, "github.com");
        assert_eq!(gh.path, "acme/app");

        let gl = parse_git_remote("https://oauth2:tok@gitlab.com/group/sub/repo.git").unwrap();
        assert_eq!(gl.kind, "https");
        assert_eq!(gl.host, "gitlab.com");
        assert_eq!(gl.path, "group/sub/repo");
        assert_eq!(gl.user.as_deref(), Some("oauth2:tok"));

        let ssh = parse_git_remote("git@gitlab.com:group/repo.git").unwrap();
        assert_eq!(ssh.kind, "ssh");
        assert_eq!(ssh.host, "gitlab.com");
        assert_eq!(ssh.path, "group/repo");
        assert_eq!(ssh.user.as_deref(), Some("git"));

        assert!(parse_git_remote("").is_none());
    }

    #[test]
    fn ssh_command_roundtrip_and_validation() {
        let cmd = build_ssh_command(Some("/home/me/.ssh/id_ed25519")).unwrap();
        assert_eq!(
            parse_ssh_command_key(&cmd).as_deref(),
            Some("/home/me/.ssh/id_ed25519")
        );
        assert!(build_ssh_command(Some("/bad\"key")).is_err());
    }

    async fn git(root: &Path, args: &[&str]) {
        let _ = run_git_raw(args, Some(root), None).await.unwrap();
    }

    #[tokio::test]
    async fn binding_apply_and_restore_preserve_existing_config() {
        let dir = std::env::temp_dir().join(format!("vcore-git-binding-{}", uuid::Uuid::now_v7()));
        fs::create_dir_all(&dir).unwrap();
        git(&dir, &["init", "--quiet"]).await;
        git(
            &dir,
            &["remote", "add", "origin", "https://github.com/acme/app.git"],
        )
        .await;
        // Existing user helper chain and previous ssh command must survive.
        git(&dir, &["config", "--local", "--add", "credential.helper", "manager"]).await;
        git(&dir, &["config", "--local", "core.sshCommand", "ssh -i /old/key"]).await;

        let state = apply_git_binding(
            &dir,
            "https-token",
            None,
            Some("!\"/tmp/git-credential-vcore.cmd\""),
            HELPER_MARK,
        )
        .await
        .unwrap();
        assert_eq!(state.transport, "https-token");
        assert!(state.helper_installed);
        let helpers = config_get_all(&dir, "credential.helper").await.unwrap();
        assert_eq!(
            helpers,
            vec![
                "manager".to_string(),
                String::new(),
                "!\"/tmp/git-credential-vcore.cmd\"".to_string()
            ]
        );
        assert_eq!(
            config_get_one(&dir, "credential.useHttpPath").await.unwrap().as_deref(),
            Some("true")
        );

        let restored = apply_git_binding(&dir, "system", None, None, HELPER_MARK)
            .await
            .unwrap();
        assert_eq!(restored.transport, "system");
        assert_eq!(
            config_get_all(&dir, "credential.helper").await.unwrap(),
            vec!["manager".to_string()]
        );
        assert!(config_get_one(&dir, "credential.useHttpPath").await.unwrap().is_none());
        assert_eq!(
            config_get_one(&dir, "core.sshCommand").await.unwrap().as_deref(),
            Some("ssh -i /old/key")
        );

        git(
            &dir,
            &["remote", "set-url", "origin", "git@github.com:acme/app.git"],
        )
        .await;
        let ssh_state = apply_git_binding(&dir, "ssh-key", Some("~/.ssh/id_ed25519"), None, HELPER_MARK)
            .await
            .unwrap();
        assert_eq!(ssh_state.transport, "ssh-key");
        let expected_key = expand_home("~/.ssh/id_ed25519");
        assert_eq!(ssh_state.ssh_key_path.as_deref(), Some(expected_key.as_str()));
        assert_eq!(
            config_get_one(&dir, "core.sshCommand").await.unwrap().as_deref(),
            Some(build_ssh_command(Some(&expected_key)).unwrap().as_str())
        );
        let restored = apply_git_binding(&dir, "system", None, None, HELPER_MARK)
            .await
            .unwrap();
        assert_eq!(restored.transport, "system");
        assert_eq!(
            config_get_one(&dir, "core.sshCommand").await.unwrap().as_deref(),
            Some("ssh -i /old/key")
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
