use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;
use tokio::process::Command;
use vcore_core::path_guard::resolve_contained_path;

pub mod binding;
pub mod isolation;
pub use binding::*;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileEntry {
    pub path: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub initialized: bool,
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub remote_url: Option<String>,
    #[serde(default)]
    pub remotes: Vec<String>,
    pub ahead: i32,
    pub behind: i32,
    pub staged: Vec<GitFileEntry>,
    pub unstaged: Vec<GitFileEntry>,
    pub untracked: Vec<GitFileEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchInfo {
    pub name: String,
    pub current: bool,
    pub is_remote: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiff {
    pub path: String,
    pub staged: bool,
    pub unified: String,
    pub original: String,
    pub modified: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommit {
    pub hash: String,
    pub short_hash: String,
    pub parents: Vec<String>,
    pub author: String,
    pub date: String,
    pub subject: String,
    pub refs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitFile {
    pub status: String,
    pub path: String,
}

async fn run_git_env(root: &Path, args: &[&str], envs: &[(String, String)]) -> Result<String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(root)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0");
    for (key, value) in envs {
        cmd.env(key, value);
    }
    #[cfg(windows)]
    cmd.creation_flags(vcore_core::CREATE_NO_WINDOW);
    let out = cmd.output().await?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        return Err(anyhow!(if stderr.is_empty() { stdout } else { stderr }));
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// Create a linked checkout from committed HEAD without changing the source index.
pub async fn add_worktree(root: &Path, destination: &Path, branch: &str) -> Result<()> {
    if !root.join(".git").exists() || destination.try_exists()? || !destination.is_absolute() {
        return Err(anyhow!("Choose the root of a Git repository and a new checkout directory."));
    }
    let path = destination.to_str().ok_or_else(|| anyhow!("Invalid worktree path"))?;
    run_git(root, &["worktree", "add", "-b", branch, "--", path, "HEAD"]).await?;
    Ok(())
}

async fn run_git(root: &Path, args: &[&str]) -> Result<String> {
    run_git_env(root, args, &[]).await
}

fn validate_rel_paths(root: &Path, paths: &[String]) -> Result<Vec<String>> {
    let mut validated = Vec::with_capacity(paths.len());
    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Lexical + canonicalize containment check inside workspace root
        let _ = resolve_contained_path(root, trimmed)?;
        validated.push(trimmed.replace('\\', "/"));
    }
    Ok(validated)
}

pub async fn init(root: &Path) -> Result<GitStatus> {
    let _ = run_git(root, &["init"]).await?;
    status(root).await
}

/// Lazy header summary. Count tracked lines against HEAD once, even for partially staged files.
pub async fn line_counts(root: &Path) -> Result<(u64, u64)> {
    let data = run_git(root, &["diff", "--no-ext-diff", "--no-textconv", "--numstat", "HEAD", "--"]).await?;
    let mut counts = (0, 0);
    for line in data.lines() {
        let mut fields = line.split('\t');
        counts.0 += fields.next().and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
        counts.1 += fields.next().and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
    }
    Ok(counts)
}

pub async fn status(root: &Path) -> Result<GitStatus> {
    if !root.join(".git").exists() {
        // Check parent repo fallback in case workspace is a subdir
        if run_git(root, &["rev-parse", "--is-inside-work-tree"]).await.is_err() {
            return Ok(GitStatus::default());
        }
    }

    let raw = run_git(root, &["status", "--porcelain=v2", "--branch"]).await?;
    let mut st = GitStatus {
        initialized: true,
        ..Default::default()
    };

    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("# branch.head ") {
            st.branch = Some(rest.trim().to_string());
        } else if let Some(rest) = line.strip_prefix("# branch.upstream ") {
            st.upstream = Some(rest.trim().to_string());
        } else if let Some(rest) = line.strip_prefix("# branch.ab ") {
            for part in rest.split_whitespace() {
                if let Some(a) = part.strip_prefix('+') {
                    st.ahead = a.parse().unwrap_or(0);
                } else if let Some(b) = part.strip_prefix('-') {
                    st.behind = b.parse().unwrap_or(0);
                }
            }
        } else if let Some(path) = line.strip_prefix("? ") {
            st.untracked.push(GitFileEntry {
                path: path.trim().to_string(),
                status: "?".into(),
            });
        } else if line.starts_with("1 ") || line.starts_with("2 ") {
            let parts: Vec<&str> = line.splitn(if line.starts_with("2 ") { 10 } else { 9 }, ' ').collect();
            let xy = parts.get(1).copied().unwrap_or("..");
            let raw_path = parts.last().copied().unwrap_or("");
            let path = raw_path
                .split('\t')
                .next()
                .unwrap_or(raw_path)
                .to_string();
            let mut chars = xy.chars();
            let x = chars.next().unwrap_or('.');
            let y = chars.next().unwrap_or('.');
            if x != '.' {
                st.staged.push(GitFileEntry {
                    path: path.clone(),
                    status: x.to_string(),
                });
            }
            if y != '.' {
                st.unstaged.push(GitFileEntry {
                    path,
                    status: y.to_string(),
                });
            }
        } else if line.starts_with("u ") {
            let parts: Vec<&str> = line.splitn(11, ' ').collect();
            if let Some(path) = parts.last() {
                st.unstaged.push(GitFileEntry {
                    path: path.to_string(),
                    status: "U".into(),
                });
            }
        }
    }

    if let Ok(remote_out) = run_git(root, &["remote"]).await {
        st.remotes = remote_out
            .lines()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
    }
    if let Ok(url_out) = run_git(root, &["remote", "get-url", "origin"]).await {
        let u = url_out.trim();
        if !u.is_empty() {
            st.remote_url = Some(u.to_string());
        }
    }

    Ok(st)
}

pub async fn diff(root: &Path, rel_path: &str, staged: bool) -> Result<GitDiff> {
    let valid = resolve_contained_path(root, rel_path)?;
    let posix = rel_path.replace('\\', "/");

    let unified = if staged {
        run_git(root, &["diff", "--cached", "--", &posix]).await?
    } else {
        let tracked = run_git(root, &["diff", "--", &posix]).await?;
        if tracked.is_empty() && valid.is_file()
            && !run_git(root, &["ls-files", "--others", "--exclude-standard", "--", &posix]).await?.is_empty() {
            // Untracked file synthetic unified diff
            let body = std::fs::read_to_string(&valid).unwrap_or_default();
            let line_count = body.lines().count();
            let plus_lines: String = body.lines().map(|l| format!("+{l}\n")).collect();
            format!("--- /dev/null\n+++ b/{posix}\n@@ -0,0 +1,{line_count} @@\n{plus_lines}")
        } else {
            tracked
        }
    };

    let head_spec = if staged { format!("HEAD:{posix}") } else { format!(":{posix}") };
    let original = run_git(root, &["show", &head_spec]).await.unwrap_or_default();
    let modified = if staged {
        let index_spec = format!(":{posix}");
        run_git(root, &["show", &index_spec]).await.unwrap_or_default()
    } else {
        std::fs::read_to_string(&valid).unwrap_or_default()
    };

    Ok(GitDiff {
        path: posix,
        staged,
        unified,
        original,
        modified,
    })
}

pub async fn stage(root: &Path, paths: &[String]) -> Result<GitStatus> {
    if paths.is_empty() {
        let _ = run_git(root, &["add", "-A"]).await?;
    } else {
        let validated = validate_rel_paths(root, paths)?;
        let mut args = vec!["add", "--"];
        let refs: Vec<&str> = validated.iter().map(String::as_str).collect();
        args.extend(refs);
        let _ = run_git(root, &args).await?;
    }
    status(root).await
}

pub async fn unstage(root: &Path, paths: &[String]) -> Result<GitStatus> {
    if paths.is_empty() {
        let _ = run_git(root, &["reset", "HEAD"]).await;
    } else {
        let validated = validate_rel_paths(root, paths)?;
        let mut args = vec!["reset", "HEAD", "--"];
        let refs: Vec<&str> = validated.iter().map(String::as_str).collect();
        args.extend(refs);
        let _ = run_git(root, &args).await?;
    }
    status(root).await
}

pub async fn discard(root: &Path, paths: &[String]) -> Result<GitStatus> {
    let validated = validate_rel_paths(root, paths)?;
    for p in &validated {
        let target = resolve_contained_path(root, p)?;
        if run_git(root, &["ls-files", "--error-unmatch", "--", p]).await.is_ok() {
            let _ = run_git(root, &["checkout", "--", p]).await?;
        } else if target.is_file() {
            std::fs::remove_file(&target)?;
        }
    }
    status(root).await
}

pub async fn commit(root: &Path, message: &str) -> Result<String> {
    let msg = message.trim();
    if msg.is_empty() {
        return Err(anyhow!("commit message is required"));
    }
    run_git(root, &["commit", "-m", msg]).await
}

pub async fn commit_amend(root: &Path, message: Option<&str>) -> Result<String> {
    if let Some(msg) = message.map(str::trim).filter(|s| !s.is_empty()) {
        run_git(root, &["commit", "--amend", "-m", msg]).await
    } else {
        run_git(root, &["commit", "--amend", "--no-edit"]).await
    }
}

pub async fn branches(root: &Path) -> Result<Vec<GitBranchInfo>> {
    // `for-each-ref` with a tab separator is the portable form: older/newer
    // Windows Git builds disagree about `%xNN` hex escapes in `--format`.
    let raw = match run_git(
        root,
        &[
            "for-each-ref",
            "--format=%(HEAD)%09%(refname)",
            "refs/heads",
            "refs/remotes",
        ],
    )
    .await
    {
        Ok(out) => out,
        Err(_) => return Ok(Vec::new()),
    };
    let mut items = Vec::new();
    for line in raw.lines() {
        let Some((head, full)) = line.split_once('\t') else {
            continue;
        };
        let full = full.trim();
        if let Some(name) = full.strip_prefix("refs/heads/") {
            if name.is_empty() {
                continue;
            }
            items.push(GitBranchInfo {
                name: name.to_string(),
                current: head.trim() == "*",
                is_remote: false,
            });
        } else if let Some(name) = full.strip_prefix("refs/remotes/") {
            if name.is_empty() || name.ends_with("/HEAD") {
                continue;
            }
            items.push(GitBranchInfo {
                name: name.to_string(),
                current: false,
                is_remote: true,
            });
        }
    }
    Ok(items)
}

pub async fn create_branch(root: &Path, name: &str, checkout: bool) -> Result<GitStatus> {
    let b = name.trim();
    if b.is_empty() || b.starts_with('-') || b.contains("..") || b.contains(' ') {
        return Err(anyhow!("invalid branch name"));
    }
    if checkout {
        let _ = run_git(root, &["checkout", "-b", b]).await?;
    } else {
        let _ = run_git(root, &["branch", b]).await?;
    }
    status(root).await
}

pub async fn switch_branch(root: &Path, name: &str) -> Result<GitStatus> {
    let b = name.trim();
    if b.is_empty() || b.starts_with('-') {
        return Err(anyhow!("invalid branch name"));
    }
    if run_git(
        root,
        &["show-ref", "--verify", "--quiet", &format!("refs/heads/{b}")],
    )
    .await
    .is_ok()
    {
        let _ = run_git(root, &["checkout", b]).await?;
        return status(root).await;
    }
    // A remote-only branch (or a remote-prefixed name like origin/foo) becomes
    // a local tracking branch. `git checkout foo` alone would fail because the
    // ref does not exist locally yet.
    let refs = run_git(
        root,
        &["for-each-ref", "--format=%(refname:short)", "refs/remotes"],
    )
    .await
    .unwrap_or_default();
    let remote_ref = refs
        .lines()
        .map(str::trim)
        .filter(|r| !r.is_empty() && !r.ends_with("/HEAD"))
        .find(|r| *r == b || r.ends_with(&format!("/{b}")));
    if let Some(remote_ref) = remote_ref {
        let local_name = remote_ref
            .split_once('/')
            .map(|(_, rest)| rest)
            .unwrap_or(remote_ref);
        let _ = run_git(root, &["checkout", "-b", local_name, "--track", remote_ref]).await?;
        return status(root).await;
    }
    // Let git produce its normal error for an unknown branch.
    let _ = run_git(root, &["checkout", b]).await?;
    status(root).await
}

pub async fn merge_ref(root: &Path, target: &str) -> Result<String> {
    let t = target.trim();
    if t.is_empty() || t.starts_with('-') {
        return Err(anyhow!("invalid merge target"));
    }
    run_git(root, &["merge", t]).await
}

/// Path of the linked worktree that currently has `branch` checked out, if any.
pub async fn worktree_for_branch(root: &Path, branch: &str) -> Result<Option<std::path::PathBuf>> {
    let raw = run_git(root, &["worktree", "list", "--porcelain"]).await?;
    let wanted = format!("branch refs/heads/{branch}");
    let mut current: Option<std::path::PathBuf> = None;
    let mut found = None;
    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("worktree ") {
            current = Some(std::path::PathBuf::from(rest.trim()));
        } else if line.trim() == wanted {
            found = current.clone();
        } else if line.trim().is_empty() {
            current = None;
        }
    }
    Ok(found)
}

/// `git worktree remove --force` - discards uncommitted files in that checkout.
pub async fn remove_worktree(root: &Path, path: &Path) -> Result<()> {
    let p = path.to_str().ok_or_else(|| anyhow!("Invalid worktree path"))?;
    run_git(root, &["worktree", "remove", "--force", "--", p]).await?;
    Ok(())
}

pub async fn delete_branch(root: &Path, name: &str, force: bool) -> Result<()> {
    let b = name.trim();
    if b.is_empty() || b.starts_with('-') || b.contains("..") || b.contains(' ') {
        return Err(anyhow!("invalid branch name"));
    }
    let current = run_git(root, &["branch", "--show-current"]).await.unwrap_or_default();
    if current.trim() == b {
        return Err(anyhow!("Cannot delete the current branch. Switch to another branch first."));
    }
    let flag = if force { "-D" } else { "-d" };
    run_git(root, &["branch", flag, b]).await?;
    Ok(())
}

pub async fn commit_diff(root: &Path, hash: &str, rel_path: &str) -> Result<GitDiff> {
    if !hash.chars().all(|c| c.is_ascii_hexdigit()) || hash.len() < 4 {
        return Err(anyhow!("invalid commit hash"));
    }
    let posix = rel_path.replace('\\', "/");
    let unified = run_git(root, &["show", "--format=", hash, "--", &posix]).await?;
    let prev_spec = format!("{hash}^:{posix}");
    let curr_spec = format!("{hash}:{posix}");
    let original = run_git(root, &["show", &prev_spec]).await.unwrap_or_default();
    let modified = run_git(root, &["show", &curr_spec]).await.unwrap_or_default();
    Ok(GitDiff {
        path: posix,
        staged: false,
        unified,
        original,
        modified,
    })
}

pub async fn remote_set(root: &Path, name: &str, url: &str) -> Result<GitStatus> {
    let rn = name.trim();
    let ru = url.trim();
    if rn.is_empty() || rn.starts_with('-') {
        return Err(anyhow!("invalid remote name"));
    }
    if ru.is_empty() {
        return Err(anyhow!("remote URL is required"));
    }
    if run_git(root, &["remote", "get-url", rn]).await.is_ok() {
        let _ = run_git(root, &["remote", "set-url", rn, ru]).await?;
    } else {
        let _ = run_git(root, &["remote", "add", rn, ru]).await?;
    }
    status(root).await
}

pub async fn remote_remove(root: &Path, name: &str) -> Result<GitStatus> {
    let rn = name.trim();
    if rn.is_empty() || rn.starts_with('-') {
        return Err(anyhow!("invalid remote name"));
    }
    let _ = run_git(root, &["remote", "remove", rn]).await?;
    status(root).await
}

pub async fn sync(root: &Path) -> Result<String> {
    sync_env(root, &[]).await
}

pub async fn sync_env(root: &Path, envs: &[(String, String)]) -> Result<String> {
    let pulled = run_git_env(root, &["pull"], envs).await.unwrap_or_default();
    let pushed = run_git_env(root, &["push"], envs).await?;
    Ok(format!("{}\n{}", pulled.trim(), pushed.trim()).trim().to_string())
}

/// Clone a repository into an empty workspace root, parking VCORE's own runtime
/// folders for the duration of the clone. Auth travels in `envs` (per-process
/// `http.extraheader`), never in the stored remote URL.
pub async fn clone_into_root(
    root: &Path,
    url: &str,
    envs: &[(String, String)],
) -> Result<String> {
    let url = url.trim();
    if url.is_empty() {
        return Err(anyhow!("Repository URL is required"));
    }
    let low = url.to_ascii_lowercase();
    if low.starts_with("ext::") || low.starts_with("file:") {
        return Err(anyhow!("That repository URL is not allowed. Use an https:// or SSH git URL."));
    }
    if root.join(".git").exists() && status(root).await.map(|s| s.initialized).unwrap_or(false) {
        return Err(anyhow!(
            "This workspace already has a Git repository. Use Connect to attach it to a remote."
        ));
    }
    const RUNTIME_DIRS: [&str; 3] = [".vcore", ".skills", ".mcp"];
    let mut leftovers: Vec<String> = Vec::new();
    if let Ok(rd) = std::fs::read_dir(root) {
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !RUNTIME_DIRS.contains(&name.as_str()) {
                leftovers.push(name);
            }
        }
    }
    if !leftovers.is_empty() {
        let shown = leftovers.iter().take(5).cloned().collect::<Vec<_>>().join(", ");
        return Err(anyhow!(
            "Workspace is not empty ({shown}). Clone fills an empty folder - clear it first, or use Connect to attach the existing repo to a remote."
        ));
    }
    let parent = root.parent().unwrap_or(root);
    let mut parked: Vec<(std::path::PathBuf, std::path::PathBuf)> = Vec::new();
    for name in RUNTIME_DIRS {
        let from = root.join(name);
        if from.exists() {
            let to = parent.join(format!(
                "{}.clone-park-{}",
                name,
                uuid::Uuid::now_v7()
            ));
            if std::fs::rename(&from, &to).is_ok() {
                parked.push((from, to));
            }
        }
    }
    let result = run_git_env(root, &["clone", "--progress", url, "."], envs).await;
    for (from, to) in parked {
        if from.exists() {
            let _ = std::fs::remove_dir_all(&from);
        }
        let _ = std::fs::rename(&to, &from);
    }
    result?;
    let _ = run_git(root, &["config", "core.autocrlf", "true"]).await;
    let _ = run_git(root, &["config", "core.longpaths", "true"]).await;
    Ok("Repository cloned.".to_string())
}

pub async fn remove_repo(root: &Path) -> Result<()> {
    let git_dir = root.join(".git");
    if git_dir.is_dir() {
        std::fs::remove_dir_all(&git_dir)?;
    } else if git_dir.is_file() {
        std::fs::remove_file(&git_dir)?;
    } else {
        return Err(anyhow!("no .git directory found in workspace root"));
    }
    Ok(())
}

pub async fn log(root: &Path, limit: usize) -> Result<Vec<GitCommit>> {
    log_filtered(root, limit, None).await
}

pub async fn log_filtered(
    root: &Path,
    limit: usize,
    branches: Option<&[String]>,
) -> Result<Vec<GitCommit>> {
    let lim = limit.clamp(1, 200).to_string();
    let mut args: Vec<String> = vec![
        "log".into(),
        "--format=%H%x1f%h%x1f%P%x1f%an%x1f%aI%x1f%s%x1f%D".into(),
        "--topo-order".into(),
        "-n".into(),
        lim,
    ];
    if let Some(list) = branches.filter(|l| !l.is_empty()) {
        for b in list {
            let trimmed = b.trim();
            if !trimmed.is_empty() && !trimmed.starts_with('-') {
                args.push(trimmed.to_string());
            }
        }
    } else {
        args.push("--all".into());
    }
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let raw = match run_git(root, &arg_refs).await {
        Ok(out) => out,
        Err(_) => return Ok(Vec::new()),
    };

    let mut commits = Vec::new();
    for line in raw.lines() {
        let cols: Vec<&str> = line.split('\x1f').collect();
        if cols.len() < 6 {
            continue;
        }
        let parents = cols[2]
            .split_whitespace()
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .collect();
        let refs = cols
            .get(6)
            .unwrap_or(&"")
            .split(',')
            .map(|r| r.trim().to_string())
            .filter(|r| !r.is_empty())
            .collect();
        commits.push(GitCommit {
            hash: cols[0].to_string(),
            short_hash: cols[1].to_string(),
            parents,
            author: cols[3].to_string(),
            date: cols[4].to_string(),
            subject: cols[5].to_string(),
            refs,
        });
    }
    Ok(commits)
}

pub async fn commit_files(root: &Path, hash: &str) -> Result<Vec<GitCommitFile>> {
    if !hash.chars().all(|c| c.is_ascii_hexdigit()) || hash.len() < 4 {
        return Err(anyhow!("invalid commit hash"));
    }
    let raw = run_git(root, &["show", "--name-status", "--format=", hash]).await?;
    let mut files = Vec::new();
    for line in raw.lines() {
        let mut parts = line.splitn(2, '\t');
        if let (Some(status), Some(path)) = (parts.next(), parts.next()) {
            files.push(GitCommitFile {
                status: status.trim().to_string(),
                path: path.trim().to_string(),
            });
        }
    }
    Ok(files)
}

pub async fn fetch(root: &Path) -> Result<String> {
    fetch_env(root, &[]).await
}

pub async fn fetch_env(root: &Path, envs: &[(String, String)]) -> Result<String> {
    run_git_env(root, &["fetch", "--all", "--prune"], envs).await
}

pub async fn pull(root: &Path) -> Result<String> {
    pull_env(root, &[]).await
}

pub async fn pull_env(root: &Path, envs: &[(String, String)]) -> Result<String> {
    run_git_env(root, &["pull"], envs).await
}

pub async fn push(root: &Path) -> Result<String> {
    push_env(root, &[]).await
}

pub async fn push_env(root: &Path, envs: &[(String, String)]) -> Result<String> {
    run_git_env(root, &["push"], envs).await
}

pub async fn checkpoint_snapshot(root: &Path, _label: &str) -> Result<Option<String>> {
    // Only snapshot inside a real git repo.
    if run_git(root, &["rev-parse", "--is-inside-work-tree"]).await.is_err() {
        return Ok(None);
    }
    let res = run_git(root, &["stash", "create"]).await.unwrap_or_default();
    let oid = res.trim();
    if !oid.is_empty() {
        return Ok(Some(oid.to_string()));
    }
    // Working tree is clean - fall back to HEAD so we still have a revert target.
    let head = run_git(root, &["rev-parse", "HEAD"]).await.unwrap_or_default();
    let head = head.trim();
    if head.is_empty() {
        Ok(None)
    } else {
        Ok(Some(head.to_string()))
    }
}

pub async fn checkpoint_revert(root: &Path, oid: &str) -> Result<()> {
    if !oid.chars().all(|c| c.is_ascii_hexdigit()) || oid.len() < 7 {
        return Err(anyhow!("invalid checkpoint oid"));
    }
    let _ = run_git(root, &["checkout", oid, "--", "."]).await?;
    Ok(())
}

/// Lists tracked files that differ between the current working tree and the
/// given checkpoint commit/stash OID (used to preview what Undo will revert).
pub async fn checkpoint_changed_files(root: &Path, oid: &str) -> Result<Vec<String>> {
    if !oid.chars().all(|c| c.is_ascii_hexdigit()) || oid.len() < 7 {
        return Err(anyhow!("invalid checkpoint oid"));
    }
    if run_git(root, &["rev-parse", "--is-inside-work-tree"]).await.is_err() {
        return Ok(Vec::new());
    }
    let out = run_git(root, &["diff", "--name-only", oid])
        .await
        .unwrap_or_default();
    let files: Vec<String> = out
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(ToString::to_string)
        .collect();
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[tokio::test]
    async fn init_stage_commit_diff_and_log_in_temp_repo() {
        let dir = std::env::temp_dir().join(format!("vcore-git-{}", uuid::Uuid::now_v7()));
        fs::create_dir_all(&dir).unwrap();

        let st = init(&dir).await.unwrap();
        assert!(st.initialized);
        let _ = run_git(&dir, &["config", "user.name", "VCORE Test"]).await.unwrap();
        let _ = run_git(&dir, &["config", "user.email", "test@vcore.local"]).await.unwrap();

        fs::write(dir.join("hello.txt"), "line one\n").unwrap();
        let st2 = status(&dir).await.unwrap();
        assert_eq!(st2.untracked.len(), 1);

        let st3 = stage(&dir, &["hello.txt".into()]).await.unwrap();
        assert_eq!(st3.staged.len(), 1);

        let _ = commit(&dir, "initial commit").await.unwrap();
        fs::write(dir.join("hello.txt"), "line one\nline two\n").unwrap();

        let d = diff(&dir, "hello.txt", false).await.unwrap();
        assert!(d.unified.contains("+line two"));
        stage(&dir, &["hello.txt".into()]).await.unwrap();
        assert!(diff(&dir, "hello.txt", false).await.unwrap().unified.is_empty());
        assert!(diff(&dir, "hello.txt", true).await.unwrap().unified.contains("+line two"));
        fs::write(dir.join("hello.txt"), "line one\nline two\nline three\n").unwrap();
        let unstaged = diff(&dir, "hello.txt", false).await.unwrap();
        assert!(unstaged.original.contains("line two"));
        assert!(unstaged.unified.contains("+line three"));

        let commits = log(&dir, 10).await.unwrap();
        assert_eq!(commits.len(), 1);
        assert_eq!(commits[0].subject, "initial commit");

        let files = commit_files(&dir, &commits[0].hash).await.unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, "hello.txt");

        let _ = fs::remove_dir_all(&dir);
    }
}
