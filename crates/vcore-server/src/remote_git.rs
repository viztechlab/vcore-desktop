//! Source Control bridge for remote PC workspaces (`remote_threads`).
//!
//! Mirrors DPCORE's `cowork-git.service.ts` (`gitRemote`):
//! - Windows/Linux EXE agent (`transport == "exe"`): calls `/api/git/<action>` on the remote agent.
//! - Linux SSH (`transport == "ssh"`): calls the `sc` action in `ssh_workspace.py`.

use axum::http::HeaderMap;
use serde_json::{json, Value};
use vcore_git::{GitBranchInfo, GitCommit, GitCommitFile, GitDiff, GitFileEntry, GitStatus};
use vcore_remote::{
    get_workspace,
    workspace::{binding, execute, git_http, relative, ssh},
    RemoteWorkspaceDto,
};

use crate::{AppError, AppState};

fn bad(e: impl std::fmt::Display) -> AppError {
    AppError::bad_request(e.to_string())
}

pub(crate) async fn remote_target(
    state: &AppState,
    thread_id: &str,
) -> Result<Option<(RemoteWorkspaceDto, String)>, AppError> {
    let Some((remote_id, root)) = binding(&state.db, thread_id).await.map_err(bad)? else {
        return Ok(None);
    };
    let ws = get_workspace(&state.db, &remote_id).await.map_err(bad)?;
    Ok(Some((ws, root)))
}

async fn ssh_sc(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    path: &str,
    args: Value,
) -> Result<Value, AppError> {
    ssh(
        &state.db,
        &state.master_key,
        ws,
        json!({ "action": "sc", "root": root, "path": path, "args": args }),
    )
    .await
    .map_err(bad)
}

async fn exe_get(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    action: &str,
    query: &[(&str, &str)],
) -> Result<Value, AppError> {
    git_http(
        &state.db,
        &state.master_key,
        ws,
        action,
        reqwest::Method::GET,
        query,
        None,
    )
    .await
    .map_err(bad)
}

async fn exe_post(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    action: &str,
    body: Value,
) -> Result<Value, AppError> {
    git_http(
        &state.db,
        &state.master_key,
        ws,
        action,
        reqwest::Method::POST,
        &[],
        Some(body),
    )
    .await
    .map_err(bad)
}

fn check_exe_ok(res: &Value, fallback: &str) -> Result<(), AppError> {
    if res.get("ok").and_then(|v| v.as_bool()) == Some(false) {
        let msg = res
            .get("error")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(fallback);
        return Err(AppError::bad_request(msg.to_string()));
    }
    Ok(())
}

fn build_synthetic_diff(path: &str, original: &str, modified: &str) -> String {
    if original == modified {
        return String::new();
    }
    let orig_lines: Vec<&str> = if original.is_empty() {
        Vec::new()
    } else {
        original.lines().collect()
    };
    let mod_lines: Vec<&str> = if modified.is_empty() {
        Vec::new()
    } else {
        modified.lines().collect()
    };
    let mut out = String::new();
    out.push_str(&format!(
        "--- {}\n",
        if orig_lines.is_empty() {
            "/dev/null".to_string()
        } else {
            format!("a/{path}")
        }
    ));
    out.push_str(&format!(
        "+++ {}\n",
        if mod_lines.is_empty() {
            "/dev/null".to_string()
        } else {
            format!("b/{path}")
        }
    ));
    out.push_str(&format!(
        "@@ -{},{} +{},{} @@\n",
        if orig_lines.is_empty() { 0 } else { 1 },
        orig_lines.len(),
        if mod_lines.is_empty() { 0 } else { 1 },
        mod_lines.len()
    ));
    for line in orig_lines {
        out.push('-');
        out.push_str(line);
        out.push('\n');
    }
    for line in mod_lines {
        out.push('+');
        out.push_str(line);
        out.push('\n');
    }
    out
}

async fn exe_remote_url(state: &AppState, ws: &RemoteWorkspaceDto, root: &str) -> Option<String> {
    let res = exe_post(state, ws, "remote", json!({ "cwd": root, "action": "get" }))
        .await
        .ok()?;
    res.get("url")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

async fn exe_auth_token(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    headers: &HeaderMap,
) -> Option<String> {
    let user = crate::resolve_request_user(state, headers).await.ok()?;
    let url = exe_remote_url(state, ws, root).await?;
    crate::git_credentials::token_for_url(state, &user.id, &url)
        .await
        .ok()
        .flatten()
}

pub(crate) async fn status(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
) -> Result<GitStatus, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(state, ws, root, "", json!({ "op": "status" })).await?;
        return serde_json::from_value(val).map_err(bad);
    }

    let raw = exe_get(state, ws, "status", &[("cwd", root)]).await?;
    let initialized = raw
        .get("initialized")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if !initialized {
        return Ok(GitStatus::default());
    }

    let mut st = GitStatus {
        initialized: true,
        branch: raw
            .get("branch")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        upstream: raw
            .get("tracking")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        ahead: raw.get("ahead").and_then(|v| v.as_i64()).unwrap_or(0) as i32,
        behind: raw.get("behind").and_then(|v| v.as_i64()).unwrap_or(0) as i32,
        ..Default::default()
    };

    if let Some(entries) = raw.get("status").and_then(|v| v.as_array()) {
        for entry in entries {
            let Some(path) = entry.get("path").and_then(|v| v.as_str()) else {
                continue;
            };
            let idx = entry.get("index").and_then(|v| v.as_str()).unwrap_or(" ");
            let wt = entry.get("worktree").and_then(|v| v.as_str()).unwrap_or(" ");
            if idx == "?" && wt == "?" {
                st.untracked.push(GitFileEntry {
                    path: path.to_string(),
                    status: "?".into(),
                });
                continue;
            }
            if !idx.is_empty() && idx != " " && idx != "." && idx != "?" {
                st.staged.push(GitFileEntry {
                    path: path.to_string(),
                    status: idx.to_string(),
                });
            }
            if !wt.is_empty() && wt != " " && wt != "." && wt != "?" {
                st.unstaged.push(GitFileEntry {
                    path: path.to_string(),
                    status: wt.to_string(),
                });
            }
        }
    }

    if let Some(url) = exe_remote_url(state, ws, root).await {
        st.remote_url = Some(url);
        st.remotes = vec!["origin".into()];
    }

    Ok(st)
}

pub(crate) async fn branches(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
) -> Result<Vec<GitBranchInfo>, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(state, ws, root, "", json!({ "op": "branches" })).await?;
        return serde_json::from_value(val).map_err(bad);
    }

    let raw = exe_get(state, ws, "status", &[("cwd", root)]).await?;
    if !raw
        .get("initialized")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return Ok(Vec::new());
    }
    let current = raw.get("branch").and_then(|v| v.as_str()).unwrap_or("");
    let mut items = Vec::new();
    if let Some(local) = raw.get("branches").and_then(|v| v.as_array()) {
        for b in local {
            if let Some(name) = b.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                items.push(GitBranchInfo {
                    name: name.to_string(),
                    current: name == current,
                    is_remote: false,
                });
            }
        }
    }
    if let Some(remote) = raw.get("remoteBranches").and_then(|v| v.as_array()) {
        for b in remote {
            if let Some(name) = b
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty() && !s.ends_with("/HEAD"))
            {
                items.push(GitBranchInfo {
                    name: name.to_string(),
                    current: false,
                    is_remote: true,
                });
            }
        }
    }
    Ok(items)
}

pub(crate) async fn log(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    limit: usize,
    branches_filter: &[String],
) -> Result<Vec<GitCommit>, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(
            state,
            ws,
            root,
            "",
            json!({ "op": "log", "limit": limit, "branches": branches_filter }),
        )
        .await?;
        return serde_json::from_value(val).map_err(bad);
    }

    let lim = limit.clamp(1, 200).to_string();
    let br_joined = branches_filter.join(",");
    let mut query: Vec<(&str, &str)> = vec![("cwd", root), ("limit", &lim)];
    if !br_joined.is_empty() {
        query.push(("branches", &br_joined));
    }
    let raw = exe_get(state, ws, "log", &query).await?;
    let mut out = Vec::new();
    if let Some(commits) = raw.get("commits").and_then(|v| v.as_array()) {
        for c in commits {
            let hash = c
                .get("hash")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if hash.is_empty() {
                continue;
            }
            let short_hash = hash.chars().take(7).collect();
            let parents = c
                .get("parents")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|p| p.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            let refs = c
                .get("refs")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|r| r.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            out.push(GitCommit {
                hash,
                short_hash,
                parents,
                author: c
                    .get("author")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                date: c
                    .get("date")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                subject: c
                    .get("subject")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                refs,
            });
        }
    }
    Ok(out)
}

pub(crate) async fn commit_files(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    hash: &str,
) -> Result<Vec<GitCommitFile>, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(
            state,
            ws,
            root,
            "",
            json!({ "op": "commit-files", "hash": hash }),
        )
        .await?;
        return serde_json::from_value(val).map_err(bad);
    }

    let raw = exe_get(state, ws, "commit-files", &[("cwd", root), ("hash", hash)]).await?;
    let mut files = Vec::new();
    if let Some(arr) = raw.get("files").and_then(|v| v.as_array()) {
        for item in arr {
            let path = item
                .get("file")
                .or_else(|| item.get("path"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let status = item.get("status").and_then(|v| v.as_str()).unwrap_or("M");
            if !path.is_empty() {
                files.push(GitCommitFile {
                    status: status.to_string(),
                    path: path.to_string(),
                });
            }
        }
    }
    Ok(files)
}

pub(crate) async fn diff(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    path: &str,
    staged: bool,
) -> Result<GitDiff, AppError> {
    let rel = relative(path).map_err(bad)?;
    if ws.transport == "ssh" {
        let val = ssh_sc(
            state,
            ws,
            root,
            &rel,
            json!({ "op": "diff", "staged": staged }),
        )
        .await?;
        return serde_json::from_value(val).map_err(bad);
    }

    let original = exe_get(
        state,
        ws,
        "show",
        &[("cwd", root), ("hash", "HEAD"), ("path", &rel)],
    )
    .await
    .ok()
    .and_then(|v| v.get("content").and_then(|c| c.as_str()).map(String::from))
    .unwrap_or_default();

    let (mut unified, modified) = if staged {
        let uni = exe_get(
            state,
            ws,
            "inspect",
            &[("cwd", root), ("action", "staged"), ("path", &rel)],
        )
        .await
        .ok()
        .and_then(|v| v.get("stdout").and_then(|c| c.as_str()).map(String::from))
        .unwrap_or_default();
        let mod_text = exe_get(
            state,
            ws,
            "show",
            &[("cwd", root), ("hash", ":0"), ("path", &rel)],
        )
        .await
        .ok()
        .and_then(|v| v.get("content").and_then(|c| c.as_str()).map(String::from))
        .unwrap_or_default();
        (uni, mod_text)
    } else {
        let uni = exe_get(state, ws, "diff", &[("cwd", root), ("path", &rel)])
            .await
            .ok()
            .and_then(|v| v.get("diff").and_then(|c| c.as_str()).map(String::from))
            .unwrap_or_default();
        let target = (ws.id.clone(), root.to_string());
        let mod_text = execute(
            &state.db,
            &state.master_key,
            &target,
            "read",
            &json!({ "path": rel }),
        )
        .await
        .ok()
        .and_then(|v| v.get("content").and_then(|c| c.as_str()).map(String::from))
        .unwrap_or_default();
        (uni, mod_text)
    };

    if unified.trim().is_empty() && original != modified {
        unified = build_synthetic_diff(&rel, &original, &modified);
    }

    Ok(GitDiff {
        path: rel,
        staged,
        unified,
        original,
        modified,
    })
}

pub(crate) async fn commit_diff(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    hash: &str,
    path: &str,
) -> Result<GitDiff, AppError> {
    let rel = relative(path).map_err(bad)?;
    if ws.transport == "ssh" {
        let val = ssh_sc(
            state,
            ws,
            root,
            &rel,
            json!({ "op": "commit-diff", "hash": hash }),
        )
        .await?;
        return serde_json::from_value(val).map_err(bad);
    }

    let parent_ref = format!("{hash}~1");
    let original = exe_get(
        state,
        ws,
        "show",
        &[("cwd", root), ("hash", &parent_ref), ("path", &rel)],
    )
    .await
    .ok()
    .and_then(|v| v.get("content").and_then(|c| c.as_str()).map(String::from))
    .unwrap_or_default();
    let modified = exe_get(
        state,
        ws,
        "show",
        &[("cwd", root), ("hash", hash), ("path", &rel)],
    )
    .await
    .ok()
    .and_then(|v| v.get("content").and_then(|c| c.as_str()).map(String::from))
    .unwrap_or_default();
    let unified = build_synthetic_diff(&rel, &original, &modified);

    Ok(GitDiff {
        path: rel,
        staged: false,
        unified,
        original,
        modified,
    })
}

pub(crate) async fn init(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
) -> Result<GitStatus, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(state, ws, root, "", json!({ "op": "init" })).await?;
        return serde_json::from_value(val).map_err(bad);
    }
    let res = exe_post(state, ws, "init", json!({ "cwd": root })).await?;
    check_exe_ok(&res, "git init failed.")?;
    status(state, ws, root).await
}

pub(crate) async fn stage(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    paths: &[String],
) -> Result<GitStatus, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(
            state,
            ws,
            root,
            "",
            json!({ "op": "stage", "paths": paths }),
        )
        .await?;
        return serde_json::from_value(val).map_err(bad);
    }
    let res = exe_post(state, ws, "stage", json!({ "cwd": root, "paths": paths })).await?;
    check_exe_ok(&res, "stage failed.")?;
    status(state, ws, root).await
}

pub(crate) async fn unstage(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    paths: &[String],
) -> Result<GitStatus, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(
            state,
            ws,
            root,
            "",
            json!({ "op": "unstage", "paths": paths }),
        )
        .await?;
        return serde_json::from_value(val).map_err(bad);
    }
    let res = exe_post(state, ws, "unstage", json!({ "cwd": root, "paths": paths })).await?;
    check_exe_ok(&res, "unstage failed.")?;
    status(state, ws, root).await
}

pub(crate) async fn discard(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    paths: &[String],
) -> Result<GitStatus, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(
            state,
            ws,
            root,
            "",
            json!({ "op": "discard", "paths": paths }),
        )
        .await?;
        return serde_json::from_value(val).map_err(bad);
    }
    let res = exe_post(state, ws, "discard", json!({ "cwd": root, "paths": paths })).await?;
    check_exe_ok(&res, "discard failed.")?;
    status(state, ws, root).await
}

pub(crate) async fn commit(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    message: &str,
) -> Result<String, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(
            state,
            ws,
            root,
            "",
            json!({ "op": "commit", "message": message }),
        )
        .await?;
        return Ok(val
            .get("output")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string());
    }
    let res = exe_post(
        state,
        ws,
        "commit",
        json!({ "cwd": root, "message": message }),
    )
    .await?;
    check_exe_ok(&res, "Commit failed.")?;
    Ok(res
        .get("hash")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string())
}

pub(crate) async fn commit_amend(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    message: Option<&str>,
) -> Result<String, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(
            state,
            ws,
            root,
            "",
            json!({ "op": "commit-amend", "message": message }),
        )
        .await?;
        return Ok(val
            .get("output")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string());
    }
    let res = exe_post(
        state,
        ws,
        "amend",
        json!({ "cwd": root, "message": message.unwrap_or("") }),
    )
    .await?;
    check_exe_ok(&res, "Amend failed.")?;
    Ok(res
        .get("hash")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string())
}

pub(crate) async fn branch_create(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    name: &str,
    checkout: bool,
) -> Result<GitStatus, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(
            state,
            ws,
            root,
            "",
            json!({ "op": "branch-create", "name": name, "checkout": checkout }),
        )
        .await?;
        return serde_json::from_value(val).map_err(bad);
    }
    let res = exe_post(
        state,
        ws,
        "branch",
        json!({ "cwd": root, "name": name, "create": true }),
    )
    .await?;
    check_exe_ok(&res, "Branch creation failed.")?;
    status(state, ws, root).await
}

pub(crate) async fn branch_switch(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    name: &str,
) -> Result<GitStatus, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(
            state,
            ws,
            root,
            "",
            json!({ "op": "branch-switch", "name": name }),
        )
        .await?;
        return serde_json::from_value(val).map_err(bad);
    }
    let res = exe_post(
        state,
        ws,
        "branch",
        json!({ "cwd": root, "name": name, "create": false }),
    )
    .await?;
    check_exe_ok(&res, "Branch switch failed.")?;
    status(state, ws, root).await
}

pub(crate) async fn branch_delete(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    name: &str,
    force: bool,
) -> Result<GitStatus, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(
            state,
            ws,
            root,
            "",
            json!({ "op": "branch-delete", "name": name, "force": force }),
        )
        .await?;
        return serde_json::from_value(val).map_err(bad);
    }
    Err(bad(
        "Deleting a branch needs an updated vcore-workspace agent on that machine.",
    ))
}

pub(crate) async fn merge(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    target: &str,
) -> Result<String, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(
            state,
            ws,
            root,
            "",
            json!({ "op": "merge", "target": target }),
        )
        .await?;
        return Ok(val
            .get("output")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string());
    }
    let res = exe_post(state, ws, "merge", json!({ "cwd": root, "ref": target })).await?;
    check_exe_ok(&res, "Merge failed.")?;
    Ok(String::new())
}

pub(crate) async fn remote_set(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    name: &str,
    url: &str,
) -> Result<GitStatus, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(
            state,
            ws,
            root,
            "",
            json!({ "op": "remote-set", "name": name, "url": url }),
        )
        .await?;
        return serde_json::from_value(val).map_err(bad);
    }
    let set_res = exe_post(
        state,
        ws,
        "remote",
        json!({ "cwd": root, "action": "set-url", "url": url }),
    )
    .await?;
    if set_res.get("ok").and_then(|v| v.as_bool()) == Some(false) {
        let add_res = exe_post(
            state,
            ws,
            "remote",
            json!({ "cwd": root, "action": "add", "url": url }),
        )
        .await?;
        check_exe_ok(&add_res, "Failed to set remote.")?;
    }
    status(state, ws, root).await
}

pub(crate) async fn remote_remove(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    name: &str,
) -> Result<GitStatus, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(
            state,
            ws,
            root,
            "",
            json!({ "op": "remote-remove", "name": name }),
        )
        .await?;
        return serde_json::from_value(val).map_err(bad);
    }
    let res = exe_post(
        state,
        ws,
        "remote",
        json!({ "cwd": root, "action": "remove" }),
    )
    .await?;
    check_exe_ok(&res, "Failed to remove remote.")?;
    status(state, ws, root).await
}

async fn exe_network_op(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    headers: &HeaderMap,
    action: &str,
) -> Result<String, AppError> {
    let token = exe_auth_token(state, ws, root, headers).await;
    let mut body = json!({ "cwd": root });
    if let Some(t) = token {
        body["token"] = json!(t);
    }
    let res = exe_post(state, ws, action, body).await?;
    check_exe_ok(&res, &format!("{action} failed."))?;
    Ok(String::new())
}

pub(crate) async fn fetch(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    headers: &HeaderMap,
) -> Result<String, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(state, ws, root, "", json!({ "op": "fetch" })).await?;
        return Ok(val
            .get("output")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string());
    }
    exe_network_op(state, ws, root, headers, "fetch").await
}

pub(crate) async fn pull(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    headers: &HeaderMap,
) -> Result<String, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(state, ws, root, "", json!({ "op": "pull" })).await?;
        return Ok(val
            .get("output")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string());
    }
    exe_network_op(state, ws, root, headers, "pull").await
}

pub(crate) async fn push(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    headers: &HeaderMap,
) -> Result<String, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(state, ws, root, "", json!({ "op": "push" })).await?;
        return Ok(val
            .get("output")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string());
    }
    exe_network_op(state, ws, root, headers, "push").await
}

pub(crate) async fn sync(
    state: &AppState,
    ws: &RemoteWorkspaceDto,
    root: &str,
    headers: &HeaderMap,
) -> Result<String, AppError> {
    if ws.transport == "ssh" {
        let val = ssh_sc(state, ws, root, "", json!({ "op": "sync" })).await?;
        return Ok(val
            .get("output")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string());
    }
    exe_network_op(state, ws, root, headers, "pull").await?;
    exe_network_op(state, ws, root, headers, "push").await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Body,
        extract::Query,
        http::{Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use std::collections::HashMap;
    use tower::ServiceExt;

    #[tokio::test]
    async fn exe_remote_source_control_roundtrip() -> anyhow::Result<()> {
        let mock_agent = Router::new()
            .route(
                "/api/list",
                get(|| async { Json(json!([{ "name": "README.md", "isDir": false }])) }),
            )
            .route(
                "/api/read",
                get(|| async { Json(json!({ "content": "hello modified\n" })) }),
            )
            .route(
                "/api/git/status",
                get(|Query(q): Query<HashMap<String, String>>| async move {
                    assert_eq!(q.get("cwd").map(String::as_str), Some("C:/work"));
                    Json(json!({
                        "initialized": true,
                        "branch": "main",
                        "branches": ["main", "dev"],
                        "remoteBranches": ["origin/main", "origin/HEAD"],
                        "tracking": "origin/main",
                        "ahead": 2,
                        "behind": 1,
                        "status": [
                            { "path": "staged.txt", "index": "M", "worktree": " " },
                            { "path": "dirty.txt", "index": " ", "worktree": "M" },
                            { "path": "new.txt", "index": "?", "worktree": "?" }
                        ]
                    }))
                }),
            )
            .route(
                "/api/git/remote",
                post(|Json(body): Json<Value>| async move {
                    assert_eq!(body["cwd"], "C:/work");
                    if body["action"] == "get" {
                        Json(json!({ "ok": true, "url": "https://github.com/acme/demo.git" }))
                    } else {
                        Json(json!({ "ok": true }))
                    }
                }),
            )
            .route(
                "/api/git/log",
                get(|| async {
                    Json(json!({
                        "commits": [{
                            "hash": "0123456789abcdef0123456789abcdef01234567",
                            "parents": [],
                            "author": "Alice",
                            "date": "2026-12-29",
                            "refs": ["main", "HEAD"],
                            "subject": "Initial commit",
                            "graph": "* "
                        }]
                    }))
                }),
            )
            .route(
                "/api/git/commit-files",
                get(|| async {
                    Json(json!({
                        "files": [{ "file": "README.md", "status": "A" }]
                    }))
                }),
            )
            .route(
                "/api/git/diff",
                get(|| async {
                    Json(json!({ "diff": "--- a/dirty.txt\n+++ b/dirty.txt\n@@ -1 +1 @@\n-old\n+new\n" }))
                }),
            )
            .route(
                "/api/git/show",
                get(|| async { Json(json!({ "content": "hello original\n" })) }),
            )
            .route(
                "/api/git/stage",
                post(|Json(body): Json<Value>| async move {
                    assert_eq!(body["cwd"], "C:/work");
                    assert_eq!(body["paths"], json!(["dirty.txt"]));
                    Json(json!({ "ok": true }))
                }),
            )
            .route(
                "/api/git/commit",
                post(|Json(body): Json<Value>| async move {
                    assert_eq!(body["message"], "feat: remote");
                    Json(json!({ "ok": true, "hash": "abcdef1234567890" }))
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let url = format!("http://{}", listener.local_addr()?);
        let agent_task = tokio::spawn(async move {
            axum::serve(listener, mock_agent).await.unwrap();
        });

        let state = AppState::new(
            vcore_db::DbPool::open_in_memory().await?,
            vcore_core::AppConfig::from_env(),
        );
        let user: String = sqlx::query_scalar("SELECT id FROM users LIMIT 1")
            .fetch_one(state.db.pool())
            .await?;
        let (ws, _) = vcore_remote::create_workspace(
            &state.db,
            &state.master_key,
            &user,
            serde_json::from_value(json!({
                "name": "Remote PC",
                "transport": "exe",
                "baseUrl": url,
                "token": "tok-1"
            }))?,
        )
        .await?;

        let thread_id = vcore_core::new_uuid_v7();
        let now = chrono::Utc::now().to_rfc3339();
        sqlx::query("INSERT INTO cowork_threads(id,type,title,owner_id,settings_json,workspace_key,created_at,updated_at) VALUES(?,'ai','Remote',?,'{}',?,?,?)")
            .bind(&thread_id)
            .bind(&user)
            .bind(format!("remote:{}:C:/work", ws.id))
            .bind(&now)
            .bind(&now)
            .execute(state.db.pool())
            .await?;
        sqlx::query("INSERT INTO remote_threads(thread,remote,folder) VALUES(?,?,?)")
            .bind(&thread_id)
            .bind(&ws.id)
            .bind("C:/work")
            .execute(state.db.pool())
            .await?;

        let app = crate::git_routes::routes()
            .route_layer(axum::middleware::from_fn_with_state(
                state.clone(),
                crate::live::git_proxy,
            ))
            .with_state(state.clone());

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/ai-cowork/threads/{thread_id}/sc/status"))
                    .body(Body::empty())?,
            )
            .await?;
        assert_eq!(res.status(), StatusCode::OK);
        let st: GitStatus = serde_json::from_slice(&axum::body::to_bytes(res.into_body(), usize::MAX).await?)?;
        assert!(st.initialized);
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert_eq!(st.upstream.as_deref(), Some("origin/main"));
        assert_eq!(st.ahead, 2);
        assert_eq!(st.behind, 1);
        assert_eq!(st.remote_url.as_deref(), Some("https://github.com/acme/demo.git"));
        assert_eq!(st.staged.len(), 1);
        assert_eq!(st.unstaged.len(), 1);
        assert_eq!(st.untracked.len(), 1);

        let br_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/ai-cowork/threads/{thread_id}/sc/branches"))
                    .body(Body::empty())?,
            )
            .await?;
        assert_eq!(br_res.status(), StatusCode::OK);
        let brs: Vec<GitBranchInfo> =
            serde_json::from_slice(&axum::body::to_bytes(br_res.into_body(), usize::MAX).await?)?;
        assert_eq!(brs.len(), 3); // main, dev, origin/main (origin/HEAD filtered)

        let log_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/ai-cowork/threads/{thread_id}/sc/log?limit=20"))
                    .body(Body::empty())?,
            )
            .await?;
        assert_eq!(log_res.status(), StatusCode::OK);
        let commits: Vec<GitCommit> =
            serde_json::from_slice(&axum::body::to_bytes(log_res.into_body(), usize::MAX).await?)?;
        assert_eq!(commits.len(), 1);
        assert_eq!(commits[0].short_hash, "0123456");

        let stage_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/ai-cowork/threads/{thread_id}/sc/stage"))
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"paths":["dirty.txt"]}"#))?,
            )
            .await?;
        assert_eq!(stage_res.status(), StatusCode::OK);

        let commit_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/ai-cowork/threads/{thread_id}/sc/commit"))
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"message":"feat: remote"}"#))?,
            )
            .await?;
        assert_eq!(commit_res.status(), StatusCode::OK);

        agent_task.abort();
        Ok(())
    }

    #[tokio::test]
    async fn exe_remote_uninitialized_repo_and_init() -> anyhow::Result<()> {
        let initialized = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let init_status = initialized.clone();
        let init_post = initialized.clone();

        let mock_agent = Router::new()
            .route(
                "/api/git/status",
                get(move || {
                    let flag = init_status.clone();
                    async move {
                        if !flag.load(std::sync::atomic::Ordering::SeqCst) {
                            Json(json!({
                                "initialized": false,
                                "branch": "main",
                                "branches": [],
                                "status": []
                            }))
                        } else {
                            Json(json!({
                                "initialized": true,
                                "branch": "main",
                                "branches": ["main"],
                                "remoteBranches": [],
                                "tracking": null,
                                "ahead": 0,
                                "behind": 0,
                                "status": []
                            }))
                        }
                    }
                }),
            )
            .route(
                "/api/git/init",
                post(move || {
                    let flag = init_post.clone();
                    async move {
                        flag.store(true, std::sync::atomic::Ordering::SeqCst);
                        Json(json!({ "ok": true }))
                    }
                }),
            )
            .route(
                "/api/git/remote",
                post(|| async { Json(json!({ "ok": false, "url": null })) }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let url = format!("http://{}", listener.local_addr()?);
        let agent_task = tokio::spawn(async move {
            axum::serve(listener, mock_agent).await.unwrap();
        });

        let state = AppState::new(
            vcore_db::DbPool::open_in_memory().await?,
            vcore_core::AppConfig::from_env(),
        );
        let user: String = sqlx::query_scalar("SELECT id FROM users LIMIT 1")
            .fetch_one(state.db.pool())
            .await?;
        let (ws, _) = vcore_remote::create_workspace(
            &state.db,
            &state.master_key,
            &user,
            serde_json::from_value(json!({
                "name": "Remote Empty",
                "transport": "exe",
                "baseUrl": url,
                "token": "tok-empty"
            }))?,
        )
        .await?;
        let thread_id = vcore_core::new_uuid_v7();
        let now = chrono::Utc::now().to_rfc3339();
        sqlx::query("INSERT INTO cowork_threads(id,type,title,owner_id,settings_json,workspace_key,created_at,updated_at) VALUES(?,'ai','Remote Empty',?,'{}',?,?,?)")
            .bind(&thread_id)
            .bind(&user)
            .bind(format!("remote:{}:C:/empty", ws.id))
            .bind(&now)
            .bind(&now)
            .execute(state.db.pool())
            .await?;
        sqlx::query("INSERT INTO remote_threads(thread,remote,folder) VALUES(?,?,?)")
            .bind(&thread_id)
            .bind(&ws.id)
            .bind("C:/empty")
            .execute(state.db.pool())
            .await?;

        let app = crate::git_routes::routes()
            .route_layer(axum::middleware::from_fn_with_state(
                state.clone(),
                crate::live::git_proxy,
            ))
            .with_state(state.clone());

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/ai-cowork/threads/{thread_id}/sc/status"))
                    .body(Body::empty())?,
            )
            .await?;
        assert_eq!(res.status(), StatusCode::OK);
        let st: GitStatus = serde_json::from_slice(&axum::body::to_bytes(res.into_body(), usize::MAX).await?)?;
        assert!(!st.initialized);

        let init_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/ai-cowork/threads/{thread_id}/sc/init"))
                    .body(Body::empty())?,
            )
            .await?;
        assert_eq!(init_res.status(), StatusCode::OK);
        let st_after: GitStatus =
            serde_json::from_slice(&axum::body::to_bytes(init_res.into_body(), usize::MAX).await?)?;
        assert!(st_after.initialized);
        assert_eq!(st_after.branch.as_deref(), Some("main"));

        agent_task.abort();
        Ok(())
    }
}
