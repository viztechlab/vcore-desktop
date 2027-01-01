//! Unified registry and execution adapters for built-in external CLI coding
//! agents (Antigravity, Claude Code, OpenAI Codex, GitHub Copilot, Gemini CLI,
//! OpenCode ACP, Cursor CLI, Kiro CLI, Qwen Code, and Cline CLI).
//!
//! Each CLI agent supports three execution modes:
//! - Native: runs the CLI directly in the workspace with its own tools and auth.
//! - VCORE MCP: runs the CLI locally in a scratch folder bound to VCORE's
//!   ephemeral loopback HTTP MCP workspace server (`vcore_local` / `vcore_remote`).
//! - Hybrid: combines native CLI tools with VCORE MCP tools, gating supported
//!   native permission requests through VCORE's approval prompt.

use anyhow::{anyhow, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, Notify};

use crate::acp_client::{stream_acp_workspace_mcp, AcpLaunchSpec};
use crate::cli_sessions::{
    build_prompt_plan, clear_session, format_bounded_replay, get_session, make_session_key,
    record_completed_turn, DEFAULT_MAX_REPLAY_CHARS,
};
use crate::types::{DiscoveredModel, LlmEvent, LlmRequest, UsageStats};

static EPHEMERAL_SEQ: AtomicU64 = AtomicU64::new(0);

/// Lightweight RAII temporary directory (avoids adding a `tempfile` dependency
/// to `vcore-llm`).
pub(crate) struct EphemeralDir(PathBuf);

impl EphemeralDir {
    pub(crate) fn new(prefix: &str) -> Result<Self> {
        let seq = EPHEMERAL_SEQ.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let path = std::env::temp_dir().join(format!("{prefix}-{pid}-{seq}-{ts}"));
        std::fs::create_dir_all(&path)?;
        Ok(Self(path))
    }

    pub(crate) fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for EphemeralDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// All built-in CLI agent provider types (including `antigravity`).
pub const CLI_AGENT_PROVIDERS: &[&str] = &[
    "antigravity",
    "claude_code",
    "codex_cli",
    "copilot_cli",
    "gemini_cli",
    "opencode_acp",
    "cursor_cli",
    "kiro_cli",
    "qwen_code",
    "cline_cli",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliAgentStatus {
    pub provider_type: String,
    pub display_name: String,
    pub binary_name: String,
    pub installed: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub install_hint: Option<String>,
    pub supports_acp: bool,
    pub supports_native: bool,
    pub supports_mcp: bool,
    pub supports_hybrid: bool,
}

#[derive(Debug, Clone, Copy)]
struct CliAgentDescriptor {
    provider_type: &'static str,
    display_name: &'static str,
    short_name: &'static str,
    binary_names: &'static [&'static str],
    version_args: &'static [&'static str],
    install_hint: &'static str,
    acp_args: Option<&'static [&'static str]>,
    acp_headers_as_object: bool,
    acp_supports_set_model: bool,
}

const DESCRIPTORS: &[CliAgentDescriptor] = &[
    CliAgentDescriptor {
        provider_type: "antigravity",
        display_name: "Antigravity",
        short_name: "AGY",
        binary_names: &["agy", "antigravity"],
        version_args: &["--version"],
        install_hint: "Install the official Antigravity CLI (agy), then run `agy` in your terminal to sign in with Google.",
        acp_args: Some(&["acp", "--sandbox"]),
        acp_headers_as_object: false,
        acp_supports_set_model: true,
    },
    CliAgentDescriptor {
        provider_type: "claude_code",
        display_name: "Claude Code",
        short_name: "Claude",
        binary_names: &["claude"],
        version_args: &["--version"],
        install_hint: "Install Claude Code (`npm i -g @anthropic-ai/claude-code` or native installer), then run `claude` to sign in.",
        acp_args: None,
        acp_headers_as_object: false,
        acp_supports_set_model: false,
    },
    CliAgentDescriptor {
        provider_type: "codex_cli",
        display_name: "OpenAI Codex CLI",
        short_name: "Codex",
        binary_names: &["codex"],
        version_args: &["--version"],
        install_hint: "Install OpenAI Codex CLI (`npm i -g @openai/codex`), then run `codex login` to sign in.",
        acp_args: None,
        acp_headers_as_object: false,
        acp_supports_set_model: true,
    },
    CliAgentDescriptor {
        provider_type: "copilot_cli",
        display_name: "GitHub Copilot CLI",
        short_name: "Copilot",
        binary_names: &["copilot"],
        version_args: &["--version"],
        install_hint: "Install GitHub Copilot CLI (`npm i -g @github/copilot` or `winget install GitHub.Copilot`), then run `copilot` to sign in.",
        acp_args: Some(&["--acp"]),
        acp_headers_as_object: true,
        acp_supports_set_model: true,
    },
    CliAgentDescriptor {
        provider_type: "gemini_cli",
        display_name: "Gemini CLI",
        short_name: "Gemini CLI",
        binary_names: &["gemini"],
        version_args: &["--version"],
        install_hint: "Install Google Gemini CLI (`npm i -g @google/gemini-cli`), then run `gemini` in your terminal to sign in.",
        acp_args: Some(&["--acp"]),
        acp_headers_as_object: false,
        acp_supports_set_model: true,
    },
    CliAgentDescriptor {
        provider_type: "opencode_acp",
        display_name: "OpenCode ACP",
        short_name: "OpenCode",
        binary_names: &["opencode", "opencode-cli"],
        version_args: &["--version"],
        install_hint: "Install OpenCode CLI (`npm i -g opencode-ai` or official installer) and configure a provider.",
        acp_args: Some(&["acp"]),
        acp_headers_as_object: false,
        acp_supports_set_model: true,
    },
    CliAgentDescriptor {
        provider_type: "cursor_cli",
        display_name: "Cursor CLI",
        short_name: "Cursor",
        binary_names: &["cursor-agent", "agent"],
        version_args: &["--version"],
        install_hint: "Install Cursor CLI (`cursor-agent`) from cursor.com/cli, then sign in with `cursor-agent login`.",
        acp_args: Some(&["agent", "acp"]),
        acp_headers_as_object: false,
        acp_supports_set_model: true,
    },
    CliAgentDescriptor {
        provider_type: "kiro_cli",
        display_name: "Kiro CLI",
        short_name: "Kiro",
        binary_names: &["kiro-cli"],
        version_args: &["--version"],
        install_hint: "Install Amazon Kiro CLI (`kiro-cli`) from kiro.dev, then run `kiro-cli login`.",
        acp_args: Some(&["acp"]),
        acp_headers_as_object: false,
        acp_supports_set_model: true,
    },
    CliAgentDescriptor {
        provider_type: "qwen_code",
        display_name: "Qwen Code CLI",
        short_name: "Qwen Code",
        binary_names: &["qwen"],
        version_args: &["--version"],
        install_hint: "Install Qwen Code CLI (`npm i -g @qwen-code/qwen-code`), then run `qwen` to sign in.",
        acp_args: Some(&["--acp"]),
        acp_headers_as_object: false,
        acp_supports_set_model: true,
    },
    CliAgentDescriptor {
        provider_type: "cline_cli",
        display_name: "Cline CLI",
        short_name: "Cline",
        binary_names: &["cline"],
        version_args: &["--version"],
        install_hint: "Install Cline CLI (`npm i -g cline`), then run `cline auth` to sign in.",
        acp_args: Some(&["acp"]),
        acp_headers_as_object: false,
        acp_supports_set_model: true,
    },
];

fn descriptor_for(provider_type: &str) -> Option<&'static CliAgentDescriptor> {
    let key = provider_type.trim();
    DESCRIPTORS.iter().find(|d| d.provider_type == key)
}

pub fn is_cli_agent_provider(provider_type: &str) -> bool {
    descriptor_for(provider_type).is_some()
}

pub fn cli_agent_display_name(provider_type: &str) -> &'static str {
    descriptor_for(provider_type)
        .map(|d| d.display_name)
        .unwrap_or("CLI Agent")
}

pub fn cli_agent_short_name(provider_type: &str) -> &'static str {
    descriptor_for(provider_type)
        .map(|d| d.short_name)
        .unwrap_or("CLI")
}

fn find_executable_on_path(names: &[&str]) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    let exts: &[&str] = if cfg!(windows) {
        &["", ".exe", ".cmd", ".bat"]
    } else {
        &[""]
    };
    for dir in std::env::split_paths(&path_var) {
        for base in names {
            for ext in exts {
                let candidate = dir.join(format!("{base}{ext}"));
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

pub fn resolve_cli_binary(provider_type: &str) -> Option<PathBuf> {
    if provider_type == "antigravity" {
        return crate::antigravity::resolve_agy_cli_path();
    }
    let desc = descriptor_for(provider_type)?;
    if let Some(found) = find_executable_on_path(desc.binary_names) {
        return Some(found);
    }

    let mut fallbacks: Vec<PathBuf> = Vec::new();
    if cfg!(windows) {
        if let Some(appdata) = std::env::var_os("APPDATA").map(PathBuf::from) {
            let npm = appdata.join("npm");
            for name in desc.binary_names {
                fallbacks.push(npm.join(format!("{name}.cmd")));
                fallbacks.push(npm.join(format!("{name}.exe")));
            }
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
            if provider_type == "opencode_acp" {
                fallbacks.push(local.join("VCORE").join("CoworkDesktop").join("bin").join("opencode-cli.exe"));
            }
            for name in desc.binary_names {
                fallbacks.push(local.join("Programs").join(name).join(format!("{name}.exe")));
            }
        }
        if let Some(home) = std::env::var_os("USERPROFILE").map(PathBuf::from) {
            for name in desc.binary_names {
                fallbacks.push(home.join(".local").join("bin").join(format!("{name}.exe")));
                fallbacks.push(home.join(".cargo").join("bin").join(format!("{name}.exe")));
            }
        }
    } else if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        for name in desc.binary_names {
            fallbacks.push(home.join(".local").join("bin").join(name));
            fallbacks.push(home.join(".npm-global").join("bin").join(name));
            fallbacks.push(home.join(".cargo").join("bin").join(name));
            fallbacks.push(PathBuf::from("/opt/homebrew/bin").join(name));
            fallbacks.push(PathBuf::from("/usr/local/bin").join(name));
        }
    }

    fallbacks.into_iter().find(|p| p.is_file())
}

pub async fn detect_cli_agent(provider_type: &str) -> CliAgentStatus {
    if provider_type == "antigravity" {
        let agy = crate::antigravity::detect_agy_cli().await;
        return CliAgentStatus {
            provider_type: "antigravity".into(),
            display_name: "Antigravity".into(),
            binary_name: "agy".into(),
            installed: agy.installed,
            path: agy.path,
            version: agy.version,
            install_hint: agy.install_hint,
            supports_acp: true,
            supports_native: true,
            supports_mcp: true,
            supports_hybrid: true,
        };
    }

    let Some(desc) = descriptor_for(provider_type) else {
        return CliAgentStatus {
            provider_type: provider_type.into(),
            display_name: provider_type.into(),
            binary_name: provider_type.into(),
            installed: false,
            path: None,
            version: None,
            install_hint: Some("Unknown CLI agent provider.".into()),
            supports_acp: false,
            supports_native: false,
            supports_mcp: false,
            supports_hybrid: false,
        };
    };

    let Some(path) = resolve_cli_binary(provider_type) else {
        return CliAgentStatus {
            provider_type: desc.provider_type.into(),
            display_name: desc.display_name.into(),
            binary_name: desc.binary_names[0].into(),
            installed: false,
            path: None,
            version: None,
            install_hint: Some(desc.install_hint.into()),
            supports_acp: desc.acp_args.is_some(),
            supports_native: true,
            supports_mcp: true,
            supports_hybrid: true,
        };
    };

    let mut cmd = Command::new(&path);
    cmd.args(desc.version_args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let version = tokio::time::timeout(Duration::from_secs(5), cmd.output())
        .await
        .ok()
        .and_then(|res| res.ok())
        .and_then(|out| {
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let text = if !stdout.is_empty() { stdout } else { stderr };
            text.lines().next().map(|l| l.trim().chars().take(80).collect::<String>())
        })
        .filter(|s| !s.is_empty());

    CliAgentStatus {
        provider_type: desc.provider_type.into(),
        display_name: desc.display_name.into(),
        binary_name: desc.binary_names[0].into(),
        installed: true,
        path: Some(path.to_string_lossy().into_owned()),
        version,
        install_hint: None,
        supports_acp: desc.acp_args.is_some(),
        supports_native: true,
        supports_mcp: true,
        supports_hybrid: true,
    }
}

fn make_model(id: &str, display_name: &str, context_window: i64, max_tokens: i64) -> DiscoveredModel {
    DiscoveredModel {
        id: id.into(),
        display_name: Some(display_name.into()),
        context_window: Some(context_window),
        context_source: "cli".into(),
        max_tokens: Some(max_tokens),
        is_vision: true,
        supports_pdf: false,
        supports_audio: false,
        supports_video: false,
        supports_image_gen: false,
    }
}

pub async fn discover_cli_agent_models(provider_type: &str) -> Vec<DiscoveredModel> {
    match provider_type {
        "antigravity" => crate::antigravity::discover_agy_models().await,
        "claude_code" => vec![
            make_model("default", "Claude Code Default", 200_000, 16_384),
            make_model("sonnet", "Claude Sonnet (Latest)", 200_000, 16_384),
            make_model("opus", "Claude Opus (Latest)", 200_000, 16_384),
            make_model("haiku", "Claude Haiku (Latest)", 200_000, 8_192),
        ],
        "codex_cli" => vec![
            make_model("default", "Codex Default", 200_000, 16_384),
            make_model("gpt-5.4", "GPT-5.4", 200_000, 16_384),
            make_model("gpt-5-codex", "GPT-5 Codex", 200_000, 16_384),
            make_model("o3", "OpenAI o3", 200_000, 16_384),
        ],
        "copilot_cli" => vec![
            make_model("default", "Copilot Default", 128_000, 16_384),
            make_model("claude-sonnet-4.6", "Claude Sonnet 4.6", 200_000, 16_384),
            make_model("gpt-5", "GPT-5", 200_000, 16_384),
            make_model("gemini-2.5-pro", "Gemini 2.5 Pro", 200_000, 16_384),
        ],
        "gemini_cli" => vec![
            make_model("default", "Gemini CLI Default", 1_000_000, 16_384),
            make_model("gemini-2.5-pro", "Gemini 2.5 Pro", 1_000_000, 16_384),
            make_model("gemini-2.5-flash", "Gemini 2.5 Flash", 1_000_000, 16_384),
        ],
        "opencode_acp" => vec![
            make_model("default", "OpenCode Default", 200_000, 16_384),
        ],
        "cursor_cli" => vec![
            make_model("auto", "Cursor Auto", 200_000, 16_384),
            make_model("sonnet-4", "Claude Sonnet 4", 200_000, 16_384),
            make_model("gpt-5", "GPT-5", 200_000, 16_384),
        ],
        "kiro_cli" => vec![
            make_model("default", "Kiro Default", 200_000, 16_384),
            make_model("claude-sonnet-4", "Claude Sonnet 4", 200_000, 16_384),
        ],
        "qwen_code" => vec![
            make_model("default", "Qwen Code Default", 256_000, 16_384),
            make_model("qwen3-coder-plus", "Qwen3 Coder Plus", 256_000, 16_384),
        ],
        "cline_cli" => vec![
            make_model("default", "Cline Default", 200_000, 16_384),
        ],
        _ => Vec::new(),
    }
}

pub fn format_messages_for_cli_prompt(req: &LlmRequest, include_system: bool) -> String {
    let mut parts: Vec<String> = Vec::new();
    if include_system && !req.system_prompt.trim().is_empty() {
        parts.push(format!("[System]\n{}", req.system_prompt.trim()));
    }
    for m in &req.messages {
        let role = match m.role.as_str() {
            "user" => "User",
            "assistant" => "Assistant",
            "tool" => "Tool",
            "system" => "System",
            other => other,
        };
        let text = m.content.trim();
        if !text.is_empty() {
            parts.push(format!("[{role}]\n{text}"));
        }
    }
    parts.join("\n\n")
}

fn cwd_from_request(req: &LlmRequest) -> PathBuf {
    req.custom_headers
        .as_ref()
        .and_then(|h| h.get("x-vcore-cwd"))
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
}

fn permission_mode_from_request(req: &LlmRequest) -> String {
    req.custom_headers
        .as_ref()
        .and_then(|h| h.get("x-vcore-permission-mode"))
        .cloned()
        .unwrap_or_else(|| "ask".into())
}

// ============================================================================
// Claude Code CLI (`claude -p --input-format stream-json --output-format stream-json`)
// ============================================================================

const CLAUDE_NATIVE_TOOLS_TO_DISABLE: &str =
    "Bash,Read,Edit,Write,MultiEdit,Glob,Grep,LS,NotebookEdit,WebFetch,WebSearch,Task";

async fn stream_claude_code(
    req: LlmRequest,
    tx: mpsc::Sender<LlmEvent>,
    cwd: &Path,
    mcp: Option<(&str, &str, &str, bool, bool, Arc<AtomicU64>)>,
) -> Result<()> {
    let exe = resolve_cli_binary("claude_code")
        .context("Claude Code CLI (`claude`) is not installed. Install it and sign in first.")?;
    let mut cmd = Command::new(&exe);
    cmd.args([
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
    ])
    .current_dir(cwd)
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let model = req.model_id.trim();
    if !matches!(model, "" | "default" | "auto") {
        cmd.args(["--model", model]);
    }

    let mode_tag = match mcp {
        Some((_, _, _, true, true, _)) => "remote-hybrid",
        Some((_, _, _, true, false, _)) => "remote-mcp",
        Some((_, _, _, false, true, _)) => "local-hybrid",
        Some((_, _, _, false, false, _)) => "local-mcp",
        None => "native",
    };
    let thread_key = req
        .prompt_cache_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let session_key = thread_key.map(|tk| {
        make_session_key(
            tk,
            "claude_code",
            mode_tag,
            &cwd.to_string_lossy(),
        )
    });
    let existing_rec = session_key.as_deref().and_then(get_session);
    let plan = build_prompt_plan(
        &req,
        existing_rec.as_ref(),
        mcp.is_none(),
        DEFAULT_MAX_REPLAY_CHARS,
    );
    if let Some(ref sid) = plan.resuming_session_id {
        cmd.args(["--resume", sid]);
    }

    let _mcp_tempdir;
    let prompt_text = if let Some((server, url, auth, remote, hybrid, _)) = mcp {
        let dir = EphemeralDir::new("vcore-claude-mcp")?;
        let cfg_path = dir.path().join("mcp-config.json");
        let cfg_json = json!({
            "mcpServers": {
                server: {
                    "type": "http",
                    "url": url,
                    "headers": {
                        "Authorization": auth
                    }
                }
            }
        });
        std::fs::write(&cfg_path, serde_json::to_vec(&cfg_json)?)?;
        cmd.arg("--mcp-config").arg(&cfg_path).arg("--strict-mcp-config");
        if hybrid {
            cmd.args([
                "--permission-prompt-tool",
                &format!("mcp__{server}__vcore_confirm_native"),
            ]);
            if remote {
                cmd.args(["--disallowedTools", "Bash,Read,Edit,Write,MultiEdit,Glob,Grep,LS,NotebookEdit"]);
            }
        } else {
            cmd.args(["--disallowedTools", CLAUDE_NATIVE_TOOLS_TO_DISABLE]);
        }
        _mcp_tempdir = Some(dir);

        if plan.is_delta {
            plan.prompt
        } else {
            let instructions = match (remote, hybrid) {
                (true, true) => "Use vcore_remote MCP tools for all project files, Git and commands. Native web and planning tools may assist. Never use local files or shell for remote work.",
                (false, true) => "You may use native Claude Code tools and vcore_local MCP tools together in this workspace. Prefer MCP for project changes and commands.",
                (true, false) => "Use only vcore_remote MCP tools for project work. Never substitute local files or shell.",
                (false, false) => "Use only vcore_local MCP tools for project work. Your current directory is scratch space.",
            };
            format!(
                "{instructions} Use relative paths for MCP. Report unavailable or denied tools.\n\n{}",
                plan.prompt
            )
        }
    } else {
        _mcp_tempdir = None;
        let perm = permission_mode_from_request(&req);
        if perm == "allow" {
            cmd.args(["--permission-mode", "bypassPermissions"]);
        } else if perm == "deny-readonly" {
            cmd.args(["--permission-mode", "plan"]);
        }
        plan.prompt
    };

    let mut child = cmd.spawn().context("Failed to start Claude Code CLI (`claude`)")?;
    if let Some(mut stdin) = child.stdin.take() {
        let payload = json!({
            "type": "user",
            "message": {
                "role": "user",
                "content": [{ "type": "text", "text": prompt_text }]
            }
        });
        let mut bytes = serde_json::to_vec(&payload)?;
        bytes.push(b'\n');
        stdin.write_all(&bytes).await?;
        stdin.shutdown().await?;
    }

    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let stderr_task = tokio::spawn(async move {
        let mut buf = String::new();
        let mut reader = BufReader::new(stderr);
        let mut line = String::new();
        while reader.read_line(&mut line).await.unwrap_or(0) > 0 {
            if buf.len() < 8192 {
                buf.push_str(&line);
            }
            line.clear();
        }
        buf
    });

    let step_counter = mcp
        .as_ref()
        .map(|m| m.5.clone())
        .unwrap_or_else(|| Arc::new(AtomicU64::new(0)));
    let mut lines = BufReader::new(stdout).lines();
    let mut saw_text = false;
    let mut assistant_text = String::new();
    let mut captured_session_id: Option<String> = plan.resuming_session_id.clone();
    let mut tool_index: std::collections::HashMap<String, u64> = std::collections::HashMap::new();
    let mut final_usage: Option<UsageStats> = None;

    let timeout_ms = req.timeout_ms.filter(|ms| *ms > 0).unwrap_or(1_800_000);
    let read_res = tokio::time::timeout(Duration::from_millis(timeout_ms), async {
        while let Some(line) = lines.next_line().await? {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(ev) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            if let Some(sid) = ev["session_id"].as_str().filter(|s| !s.is_empty()) {
                captured_session_id = Some(sid.to_string());
            }
            parse_claude_stream_event(
                &ev,
                &tx,
                &mut saw_text,
                &mut assistant_text,
                &mut tool_index,
                &step_counter,
                &mut final_usage,
            )
            .await?;
        }
        Ok::<(), anyhow::Error>(())
    })
    .await
    .context("Claude Code CLI turn timed out")?;
    if let Err(err) = read_res {
        if plan.resuming_session_id.is_some() {
            if let Some(sk) = session_key.as_deref() {
                clear_session(sk);
            }
        }
        return Err(err);
    }

    let status = child.wait().await?;
    let err_text = stderr_task.await.unwrap_or_default();
    if !status.success() && !saw_text {
        if plan.resuming_session_id.is_some() {
            if let Some(sk) = session_key.as_deref() {
                clear_session(sk);
            }
        }
        let detail = err_text.trim();
        return Err(anyhow!(
            "Claude Code CLI exited with status {}{}",
            status,
            if detail.is_empty() {
                String::new()
            } else {
                format!(": {detail}")
            }
        ));
    }
    ensure!(
        saw_text,
        "Claude Code CLI finished without returning a response. Verify `claude` login status."
    );
    if let (Some(sk), Some(sid)) = (session_key.as_deref(), captured_session_id.as_deref()) {
        record_completed_turn(sk, sid, &req, &assistant_text);
    }
    if let Some(usage) = final_usage {
        let _ = tx.send(LlmEvent::Usage { usage }).await;
    }
    let _ = tx
        .send(LlmEvent::Done {
            finish_reason: "stop".into(),
        })
        .await;
    Ok(())
}

pub(crate) async fn parse_claude_stream_event(
    ev: &Value,
    tx: &mpsc::Sender<LlmEvent>,
    saw_text: &mut bool,
    assistant_text: &mut String,
    tool_index: &mut std::collections::HashMap<String, u64>,
    counter: &AtomicU64,
    final_usage: &mut Option<UsageStats>,
) -> Result<()> {
    match ev["type"].as_str().unwrap_or("") {
        "stream_event" => {
            let inner = &ev["event"];
            if inner["type"] == "content_block_delta" {
                let delta = &inner["delta"];
                if delta["type"] == "text_delta" {
                    if let Some(t) = delta["text"].as_str() {
                        if !t.is_empty() {
                            *saw_text = true;
                            assistant_text.push_str(t);
                            tx.send(LlmEvent::TextDelta { delta: t.into() }).await?;
                        }
                    }
                } else if delta["type"] == "thinking_delta" {
                    if let Some(t) = delta["thinking"].as_str() {
                        if !t.is_empty() {
                            tx.send(LlmEvent::ThinkingDelta { delta: t.into() }).await?;
                        }
                    }
                }
            }
        }
        "assistant" => {
            if let Some(blocks) = ev.pointer("/message/content").and_then(Value::as_array) {
                for b in blocks {
                    match b["type"].as_str().unwrap_or("") {
                        "text" => {
                            if !*saw_text {
                                if let Some(t) = b["text"].as_str() {
                                    if !t.is_empty() {
                                        *saw_text = true;
                                        assistant_text.push_str(t);
                                        tx.send(LlmEvent::TextDelta { delta: t.into() }).await?;
                                    }
                                }
                            }
                        }
                        "tool_use" => {
                            let id = b["id"].as_str().unwrap_or_default().to_string();
                            let name = b["name"].as_str().unwrap_or("tool");
                            // Skip our own MCP tools; the VCORE MCP bridge logs them with timing/diffs.
                            if name.starts_with("mcp__vcore_local__")
                                || name.starts_with("mcp__vcore_remote__")
                            {
                                continue;
                            }
                            let idx = *tool_index
                                .entry(id)
                                .or_insert_with(|| counter.fetch_add(1, Ordering::Relaxed) + 1);
                            let step = json!({
                                "step_index": idx,
                                "step_type": "tool",
                                "provider": "Claude Code",
                                "tool_name": name,
                                "state": "ACTIVE",
                                "tool_info": { "parameters": b["input"] }
                            });
                            tx.send(LlmEvent::HarnessStep { step }).await?;
                        }
                        _ => {}
                    }
                }
            }
        }
        "user" => {
            if let Some(blocks) = ev.pointer("/message/content").and_then(Value::as_array) {
                for b in blocks {
                    if b["type"] == "tool_result" {
                        if let Some(id) = b["tool_use_id"].as_str() {
                            if let Some(&idx) = tool_index.get(id) {
                                let is_err = b["is_error"].as_bool().unwrap_or(false);
                                let mut step = json!({
                                    "step_index": idx,
                                    "step_type": "tool",
                                    "provider": "Claude Code",
                                    "state": if is_err { "ERROR" } else { "DONE" },
                                    "tool_info": {}
                                });
                                if is_err {
                                    step["tool_info"]["error"] = b["content"].clone();
                                } else {
                                    step["tool_info"]["output"] = b["content"].clone();
                                }
                                tx.send(LlmEvent::HarnessStep { step }).await?;
                            }
                        }
                    }
                }
            }
        }
        "result" => {
            if ev["is_error"].as_bool() == Some(true) {
                let msg = ev["result"]
                    .as_str()
                    .unwrap_or("Claude Code CLI returned an error");
                return Err(anyhow!("{msg}"));
            }
            if !*saw_text {
                if let Some(text) = ev["result"].as_str() {
                    if !text.trim().is_empty() {
                        *saw_text = true;
                        assistant_text.push_str(text);
                        tx.send(LlmEvent::TextDelta { delta: text.into() }).await?;
                    }
                }
            }
            if let Some(u) = ev.get("usage") {
                let input = u["input_tokens"].as_u64().unwrap_or(0);
                let output = u["output_tokens"].as_u64().unwrap_or(0);
                if input > 0 || output > 0 {
                    *final_usage = Some(UsageStats {
                        input_tokens: input,
                        output_tokens: output,
                        reasoning_tokens: 0,
                        cached_read_tokens: u["cache_read_input_tokens"].as_u64().unwrap_or(0),
                        cached_write_tokens: u["cache_creation_input_tokens"].as_u64().unwrap_or(0),
                    });
                }
            }
        }
        _ => {}
    }
    Ok(())
}

// ============================================================================
// OpenAI Codex CLI (`codex exec --json --skip-git-repo-check -`)
// ============================================================================

async fn stream_codex_exec(
    req: LlmRequest,
    tx: mpsc::Sender<LlmEvent>,
    cwd: &Path,
    mcp: Option<(&str, &str, &str, bool, bool, Arc<AtomicU64>)>,
) -> Result<()> {
    let exe = resolve_cli_binary("codex_cli")
        .context("OpenAI Codex CLI (`codex`) is not installed. Install it and run `codex login` first.")?;
    let mode_tag = match mcp {
        Some((_, _, _, true, true, _)) => "remote-hybrid",
        Some((_, _, _, true, false, _)) => "remote-mcp",
        Some((_, _, _, false, true, _)) => "local-hybrid",
        Some((_, _, _, false, false, _)) => "local-mcp",
        None => "native",
    };
    let thread_key = req
        .prompt_cache_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let session_key = thread_key.map(|tk| {
        make_session_key(tk, "codex_cli", mode_tag, &cwd.to_string_lossy())
    });
    let existing_rec = session_key.as_deref().and_then(get_session);
    let plan = build_prompt_plan(
        &req,
        existing_rec.as_ref(),
        mcp.is_none(),
        DEFAULT_MAX_REPLAY_CHARS,
    );

    let mut cmd = Command::new(&exe);
    if let Some(ref tid) = plan.resuming_session_id {
        cmd.args(["exec", "resume", tid, "--json", "--skip-git-repo-check"]);
    } else {
        cmd.args(["exec", "--json", "--skip-git-repo-check"]);
    }
    cmd.current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let model = req.model_id.trim();
    if !matches!(model, "" | "default" | "auto") {
        cmd.args(["-m", model]);
    }

    let prompt_text = if let Some((server, url, auth, remote, hybrid, _)) = mcp {
        // Ephemeral per-turn HTTP MCP override via `-c` without editing `~/.codex/config.toml`.
        cmd.args([
            "-c",
            &format!("mcp_servers.{server}.url={}", serde_json::to_string(url)?),
            "-c",
            &format!(
                "mcp_servers.{server}.http_headers.Authorization={}",
                serde_json::to_string(auth)?
            ),
        ]);
        if !hybrid || remote {
            cmd.args(["--sandbox", "read-only"]);
        }
        if plan.is_delta {
            plan.prompt
        } else {
            let instructions = match (remote, hybrid) {
                (true, true) => "Use vcore_remote MCP tools for all project files, Git and commands. Never use local files or shell for remote work.",
                (false, true) => "You may use native Codex tools and vcore_local MCP tools together in this workspace. Prefer MCP for changes and commands.",
                (true, false) => "Use only vcore_remote MCP tools for project work. Never substitute local files or shell.",
                (false, false) => "Use only vcore_local MCP tools for project work. Your current directory is scratch space.",
            };
            format!("{instructions} Use relative paths for MCP.\n\n{}", plan.prompt)
        }
    } else {
        let perm = permission_mode_from_request(&req);
        if perm == "allow" {
            cmd.arg("--full-auto");
        } else if perm == "deny-readonly" {
            cmd.args(["--sandbox", "read-only"]);
        }
        plan.prompt
    };
    cmd.arg("-");

    let mut child = cmd.spawn().context("Failed to start OpenAI Codex CLI (`codex`)")?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(prompt_text.as_bytes()).await?;
        stdin.shutdown().await?;
    }

    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let stderr_task = tokio::spawn(async move {
        let mut buf = String::new();
        let mut reader = BufReader::new(stderr);
        let mut line = String::new();
        while reader.read_line(&mut line).await.unwrap_or(0) > 0 {
            if buf.len() < 8192 {
                buf.push_str(&line);
            }
            line.clear();
        }
        buf
    });

    let counter = mcp
        .as_ref()
        .map(|m| m.5.clone())
        .unwrap_or_else(|| Arc::new(AtomicU64::new(0)));
    let mut lines = BufReader::new(stdout).lines();
    let mut saw_text = false;
    let mut assistant_text = String::new();
    let mut captured_thread_id: Option<String> = plan.resuming_session_id.clone();
    let mut item_index: std::collections::HashMap<String, u64> = std::collections::HashMap::new();
    let mut final_usage: Option<UsageStats> = None;

    let timeout_ms = req.timeout_ms.filter(|ms| *ms > 0).unwrap_or(1_800_000);
    let read_res = tokio::time::timeout(Duration::from_millis(timeout_ms), async {
        while let Some(line) = lines.next_line().await? {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(ev) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            if let Some(tid) = ev["thread_id"].as_str().filter(|s| !s.is_empty()) {
                captured_thread_id = Some(tid.to_string());
            }
            parse_codex_stream_event(
                &ev,
                &tx,
                &mut saw_text,
                &mut assistant_text,
                &mut item_index,
                &counter,
                &mut final_usage,
            )
            .await?;
        }
        Ok::<(), anyhow::Error>(())
    })
    .await
    .context("OpenAI Codex CLI turn timed out")?;
    if let Err(err) = read_res {
        if plan.resuming_session_id.is_some() {
            if let Some(sk) = session_key.as_deref() {
                clear_session(sk);
            }
        }
        return Err(err);
    }

    let status = child.wait().await?;
    let err_text = stderr_task.await.unwrap_or_default();
    if !status.success() && !saw_text {
        if plan.resuming_session_id.is_some() {
            if let Some(sk) = session_key.as_deref() {
                clear_session(sk);
            }
        }
        let detail = err_text.trim();
        return Err(anyhow!(
            "OpenAI Codex CLI exited with status {}{}",
            status,
            if detail.is_empty() {
                String::new()
            } else {
                format!(": {detail}")
            }
        ));
    }
    ensure!(
        saw_text,
        "OpenAI Codex CLI finished without returning a response. Verify `codex login` status."
    );
    if let (Some(sk), Some(tid)) = (session_key.as_deref(), captured_thread_id.as_deref()) {
        record_completed_turn(sk, tid, &req, &assistant_text);
    }
    if let Some(usage) = final_usage {
        let _ = tx.send(LlmEvent::Usage { usage }).await;
    }
    let _ = tx
        .send(LlmEvent::Done {
            finish_reason: "stop".into(),
        })
        .await;
    Ok(())
}

pub(crate) async fn parse_codex_stream_event(
    ev: &Value,
    tx: &mpsc::Sender<LlmEvent>,
    saw_text: &mut bool,
    assistant_text: &mut String,
    item_index: &mut std::collections::HashMap<String, u64>,
    counter: &AtomicU64,
    final_usage: &mut Option<UsageStats>,
) -> Result<()> {
    match ev["type"].as_str().unwrap_or("") {
        "item.started" | "item.updated" | "item.completed" => {
            let done = ev["type"] == "item.completed";
            let item = &ev["item"];
            let item_type = item["type"].as_str().unwrap_or("");
            match item_type {
                "agent_message" => {
                    if done {
                        if let Some(text) = item["text"].as_str() {
                            if !text.is_empty() {
                                *saw_text = true;
                                assistant_text.push_str(text);
                                tx.send(LlmEvent::TextDelta { delta: text.into() }).await?;
                            }
                        }
                    }
                }
                "reasoning" => {
                    if done {
                        if let Some(text) = item["text"].as_str() {
                            if !text.is_empty() {
                                tx.send(LlmEvent::ThinkingDelta { delta: text.into() }).await?;
                            }
                        }
                    }
                }
                "command_execution" | "file_change" | "mcp_tool_call" | "web_search" => {
                    let id = item["id"].as_str().unwrap_or_default().to_string();
                    if item["server"].as_str().is_some_and(|s| s == "vcore_local" || s == "vcore_remote") {
                        return Ok(());
                    }
                    let idx = *item_index
                        .entry(id)
                        .or_insert_with(|| counter.fetch_add(1, Ordering::Relaxed) + 1);
                    let tool_name = item["tool"]
                        .as_str()
                        .or_else(|| item["command"].as_str())
                        .unwrap_or(item_type);
                    let failed = item["status"].as_str() == Some("failed")
                        || item["exit_code"].as_i64().is_some_and(|c| c != 0);
                    let mut step = json!({
                        "step_index": idx,
                        "step_type": "tool",
                        "provider": "OpenAI Codex CLI",
                        "tool_name": tool_name,
                        "state": if !done { "ACTIVE" } else if failed { "ERROR" } else { "DONE" },
                        "tool_info": {
                            "parameters": item.get("arguments").cloned().unwrap_or_else(|| json!({ "command": item["command"], "changes": item["changes"] }))
                        }
                    });
                    if done {
                        if failed {
                            step["tool_info"]["error"] = item
                                .get("error")
                                .or_else(|| item.get("aggregated_output"))
                                .cloned()
                                .unwrap_or_else(|| json!("Codex tool failed"));
                        } else {
                            step["tool_info"]["output"] = item
                                .get("aggregated_output")
                                .or_else(|| item.get("result"))
                                .cloned()
                                .unwrap_or(Value::Null);
                        }
                    }
                    tx.send(LlmEvent::HarnessStep { step }).await?;
                }
                _ => {}
            }
        }
        "turn.completed" => {
            if let Some(u) = ev.get("usage") {
                let input = u["input_tokens"].as_u64().unwrap_or(0);
                let output = u["output_tokens"].as_u64().unwrap_or(0);
                if input > 0 || output > 0 {
                    *final_usage = Some(UsageStats {
                        input_tokens: input,
                        output_tokens: output,
                        reasoning_tokens: 0,
                        cached_read_tokens: u["cached_input_tokens"].as_u64().unwrap_or(0),
                        cached_write_tokens: 0,
                    });
                }
            }
        }
        "turn.failed" | "error" => {
            let msg = ev
                .pointer("/error/message")
                .or_else(|| ev.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("Codex CLI turn failed");
            return Err(anyhow!("{msg}"));
        }
        _ => {}
    }
    Ok(())
}

// ============================================================================
// Generic Headless Stream-JSON Runner (Gemini, Copilot, OpenCode, Cursor,
// Kiro, Qwen Code, Cline)
// ============================================================================

async fn stream_generic_headless_cli(
    desc: &'static CliAgentDescriptor,
    req: LlmRequest,
    tx: mpsc::Sender<LlmEvent>,
) -> Result<()> {
    let exe = resolve_cli_binary(desc.provider_type).with_context(|| {
        format!(
            "{} (`{}`) is not installed. {}",
            desc.display_name, desc.binary_names[0], desc.install_hint
        )
    })?;
    let cwd = cwd_from_request(&req);
    let model = req.model_id.trim();
    let has_model = !matches!(model, "" | "default" | "auto");
    let perm = permission_mode_from_request(&req);
    let supports_resume = desc.provider_type == "gemini_cli";
    let thread_key = req
        .prompt_cache_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let session_key = if supports_resume {
        thread_key.map(|tk| {
            make_session_key(tk, desc.provider_type, "native", &cwd.to_string_lossy())
        })
    } else {
        None
    };
    let existing_rec = session_key.as_deref().and_then(get_session);
    let plan = build_prompt_plan(&req, existing_rec.as_ref(), true, DEFAULT_MAX_REPLAY_CHARS);
    let prompt_text = if supports_resume {
        plan.prompt.clone()
    } else {
        format_bounded_replay(&req.system_prompt, &req.messages, true, DEFAULT_MAX_REPLAY_CHARS)
    };

    let mut cmd = Command::new(&exe);
    cmd.current_dir(&cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    match desc.provider_type {
        "gemini_cli" | "qwen_code" => {
            cmd.args(["-p", "", "--output-format", "stream-json"]);
            if let Some(ref sid) = plan.resuming_session_id {
                if desc.provider_type == "gemini_cli" {
                    cmd.args(["--resume", sid]);
                }
            }
            if has_model {
                cmd.args(["-m", model]);
            }
            if perm == "allow" {
                cmd.arg("--yolo");
            }
        }
        "copilot_cli" => {
            cmd.args(["-p", "", "--format", "json"]);
            if has_model {
                cmd.args(["--model", model]);
            }
            if perm == "allow" {
                cmd.arg("--allow-all-tools");
            }
        }
        "opencode_acp" => {
            cmd.args(["run", "--format", "json"]);
            if has_model {
                cmd.args(["-m", model]);
            }
        }
        "cursor_cli" => {
            cmd.args([
                "--print",
                "--output-format",
                "stream-json",
                "--stream-partial-output",
                "--trust",
            ]);
            if has_model {
                cmd.args(["--model", model]);
            }
        }
        "kiro_cli" => {
            cmd.args(["chat", "--no-interactive"]);
            if has_model {
                cmd.args(["--model", model]);
            }
        }
        "cline_cli" => {
            cmd.arg("--json");
            if perm == "allow" {
                cmd.arg("--auto-approve");
            }
        }
        _ => return Err(anyhow!("Unsupported headless CLI provider {}", desc.provider_type)),
    }

    let mut child = cmd
        .spawn()
        .with_context(|| format!("Failed to start {} ({})", desc.display_name, exe.display()))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(prompt_text.as_bytes()).await?;
        stdin.shutdown().await?;
    }

    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let stderr_task = tokio::spawn(async move {
        let mut buf = String::new();
        let mut reader = BufReader::new(stderr);
        let mut line = String::new();
        while reader.read_line(&mut line).await.unwrap_or(0) > 0 {
            if buf.len() < 8192 {
                buf.push_str(&line);
            }
            line.clear();
        }
        buf
    });

    let counter = AtomicU64::new(0);
    let mut lines = BufReader::new(stdout).lines();
    let mut saw_text = false;
    let mut assistant_text = String::new();
    let mut captured_session_id: Option<String> = plan.resuming_session_id.clone();
    let mut final_usage: Option<UsageStats> = None;

    let timeout_ms = req.timeout_ms.filter(|ms| *ms > 0).unwrap_or(1_800_000);
    let read_res = tokio::time::timeout(Duration::from_millis(timeout_ms), async {
        while let Some(line) = lines.next_line().await? {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(ev) = serde_json::from_str::<Value>(trimmed) {
                if let Some(sid) = ev["session_id"]
                    .as_str()
                    .or_else(|| ev["sessionId"].as_str())
                    .filter(|s| !s.is_empty())
                {
                    captured_session_id = Some(sid.to_string());
                }
                parse_generic_cli_event(
                    desc.display_name,
                    &ev,
                    &tx,
                    &mut saw_text,
                    &mut assistant_text,
                    &counter,
                    &mut final_usage,
                )
                .await?;
            } else {
                // Plain text fallback (e.g., `kiro-cli chat --no-interactive`).
                saw_text = true;
                assistant_text.push_str(&line);
                assistant_text.push('\n');
                tx.send(LlmEvent::TextDelta {
                    delta: format!("{line}\n"),
                })
                .await?;
            }
        }
        Ok::<(), anyhow::Error>(())
    })
    .await
    .with_context(|| format!("{} turn timed out", desc.display_name))?;
    if let Err(err) = read_res {
        if plan.resuming_session_id.is_some() {
            if let Some(sk) = session_key.as_deref() {
                clear_session(sk);
            }
        }
        return Err(err);
    }

    let status = child.wait().await?;
    let err_text = stderr_task.await.unwrap_or_default();
    if !status.success() && !saw_text {
        if plan.resuming_session_id.is_some() {
            if let Some(sk) = session_key.as_deref() {
                clear_session(sk);
            }
        }
        let detail = err_text.trim();
        return Err(anyhow!(
            "{} exited with status {}{}",
            desc.display_name,
            status,
            if detail.is_empty() {
                String::new()
            } else {
                format!(": {detail}")
            }
        ));
    }
    ensure!(
        saw_text,
        "{} finished without returning a response. Verify local sign-in.",
        desc.display_name
    );
    if let (Some(sk), Some(sid)) = (session_key.as_deref(), captured_session_id.as_deref()) {
        record_completed_turn(sk, sid, &req, &assistant_text);
    }
    if let Some(usage) = final_usage {
        let _ = tx.send(LlmEvent::Usage { usage }).await;
    }
    let _ = tx
        .send(LlmEvent::Done {
            finish_reason: "stop".into(),
        })
        .await;
    Ok(())
}

async fn parse_generic_cli_event(
    display_name: &str,
    ev: &Value,
    tx: &mpsc::Sender<LlmEvent>,
    saw_text: &mut bool,
    assistant_text: &mut String,
    counter: &AtomicU64,
    final_usage: &mut Option<UsageStats>,
) -> Result<()> {
    let ev_type = ev["type"].as_str().unwrap_or("");
    if ev_type == "error" || ev["is_error"].as_bool() == Some(true) {
        let msg = ev["message"]
            .as_str()
            .or_else(|| ev.pointer("/error/message").and_then(Value::as_str))
            .or_else(|| ev["result"].as_str())
            .unwrap_or("CLI agent returned an error");
        return Err(anyhow!("{display_name}: {msg}"));
    }

    // Tool events (`tool_use`, `tool_call`, `tool_result`).
    if matches!(ev_type, "tool_use" | "tool_call" | "tool_result") {
        let idx = counter.fetch_add(1, Ordering::Relaxed) + 1;
        let done = ev_type == "tool_result"
            || matches!(ev["status"].as_str(), Some("completed" | "failed" | "error"));
        let failed = matches!(ev["status"].as_str(), Some("failed" | "error"))
            || ev["is_error"].as_bool() == Some(true);
        let step = json!({
            "step_index": idx,
            "step_type": "tool",
            "provider": display_name,
            "tool_name": ev["tool_name"].as_str().or_else(|| ev["name"].as_str()).unwrap_or("tool"),
            "state": if !done { "ACTIVE" } else if failed { "ERROR" } else { "DONE" },
            "tool_info": {
                "parameters": ev.get("parameters").or_else(|| ev.get("input")).cloned().unwrap_or(Value::Null),
                "output": if !failed { ev.get("output").or_else(|| ev.get("result")).cloned().unwrap_or(Value::Null) } else { Value::Null },
                "error": if failed { ev.get("error").or_else(|| ev.get("output")).cloned().unwrap_or_else(|| json!("Tool failed")) } else { Value::Null }
            }
        });
        tx.send(LlmEvent::HarnessStep { step }).await?;
        return Ok(());
    }

    // Assistant text deltas across Gemini/Cursor/OpenCode/Copilot/Cline JSON shapes.
    let role = ev["role"].as_str().unwrap_or("");
    let text = if ev_type == "message" && role == "assistant" {
        ev["content"].as_str()
    } else if ev_type == "assistant" {
        ev.pointer("/message/content/0/text")
            .and_then(Value::as_str)
            .or_else(|| ev["text"].as_str())
    } else if ev_type == "text" || ev_type == "delta" || ev_type == "content" {
        ev["text"]
            .as_str()
            .or_else(|| ev["delta"].as_str())
            .or_else(|| ev["content"].as_str())
            .or_else(|| ev.pointer("/part/text").and_then(Value::as_str))
    } else if ev_type == "result" && !*saw_text {
        ev["result"]
            .as_str()
            .or_else(|| ev["response"].as_str())
            .or_else(|| ev["text"].as_str())
    } else {
        ev["delta"].as_str()
    };

    if let Some(t) = text.filter(|s| !s.is_empty()) {
        *saw_text = true;
        assistant_text.push_str(t);
        tx.send(LlmEvent::TextDelta { delta: t.into() }).await?;
    }

    if let Some(u) = ev.get("usage").or_else(|| ev.pointer("/stats")) {
        let input = u["input_tokens"]
            .as_u64()
            .or_else(|| u["inputTokens"].as_u64())
            .unwrap_or(0);
        let output = u["output_tokens"]
            .as_u64()
            .or_else(|| u["outputTokens"].as_u64())
            .unwrap_or(0);
        if input > 0 || output > 0 {
            *final_usage = Some(UsageStats {
                input_tokens: input,
                output_tokens: output,
                reasoning_tokens: u["reasoning_tokens"].as_u64().unwrap_or(0),
                cached_read_tokens: u["cached_read_tokens"]
                    .as_u64()
                    .or_else(|| u["cached"].as_u64())
                    .unwrap_or(0),
                cached_write_tokens: 0,
            });
        }
    }
    Ok(())
}

// ============================================================================
// Public Entry Points
// ============================================================================

/// Streams a native headless turn for any built-in CLI agent provider.
pub async fn stream_cli_agent_native(req: LlmRequest, tx: mpsc::Sender<LlmEvent>) -> Result<()> {
    match req.provider_type.as_str() {
        "antigravity" => crate::antigravity::stream_antigravity_cli(req, tx).await,
        "claude_code" => {
            let cwd = cwd_from_request(&req);
            stream_claude_code(req, tx, &cwd, None).await
        }
        "codex_cli" => {
            let cwd = cwd_from_request(&req);
            stream_codex_exec(req, tx, &cwd, None).await
        }
        other => {
            let desc = descriptor_for(other)
                .ok_or_else(|| anyhow!("Unsupported CLI agent provider: {other}"))?;
            stream_generic_headless_cli(desc, req, tx).await
        }
    }
}

/// Streams a VCORE MCP or Hybrid turn for any built-in CLI agent provider.
pub async fn stream_cli_agent_mcp<Fut: std::future::Future<Output = bool> + Send + 'static>(
    req: LlmRequest,
    tx: mpsc::Sender<LlmEvent>,
    root: &Path,
    url: String,
    auth: String,
    ready: Arc<Notify>,
    remote: bool,
    hybrid: bool,
    counter: Arc<AtomicU64>,
    confirm: impl Fn(Value) -> Fut + Send + Sync + 'static,
) -> Result<()> {
    let provider = req.provider_type.as_str();
    let server = if remote {
        "vcore_remote"
    } else {
        "vcore_local"
    };

    if provider == "claude_code" {
        return stream_claude_code(req, tx, root, Some((server, &url, &auth, remote, hybrid, counter)))
            .await;
    }

    if provider == "codex_cli" {
        // Prefer the official `codex-acp` adapter when installed for full ACP
        // permission gating and persistent session pooling, otherwise use `codex exec`
        // with ephemeral `-c` MCP config and `exec resume`.
        if let Some(acp_bin) = find_executable_on_path(&["codex-acp"]) {
            let spec = AcpLaunchSpec {
                provider_type: "codex_cli",
                display_name: "OpenAI Codex CLI",
                binary: acp_bin,
                args: Vec::new(),
                headers_as_object: false,
                supports_set_model: true,
            };
            return stream_acp_workspace_mcp(
                spec, req, tx, root, url, auth, ready, remote, hybrid, counter, confirm,
            )
            .await;
        }
        return stream_codex_exec(req, tx, root, Some((server, &url, &auth, remote, hybrid, counter)))
            .await;
    }

    let desc = descriptor_for(provider)
        .ok_or_else(|| anyhow!("Unsupported CLI agent provider: {provider}"))?;
    let acp_args = desc
        .acp_args
        .ok_or_else(|| anyhow!("{} does not support ACP mode", desc.display_name))?;
    let exe = resolve_cli_binary(provider).with_context(|| {
        format!(
            "Install {} locally and sign in before using VCORE MCP. {}",
            desc.display_name, desc.install_hint
        )
    })?;
    let spec = AcpLaunchSpec {
        provider_type: desc.provider_type,
        display_name: desc.display_name,
        binary: exe,
        args: acp_args.iter().map(|s| (*s).to_string()).collect(),
        headers_as_object: desc.acp_headers_as_object,
        supports_set_model: desc.acp_supports_set_model,
    };
    stream_acp_workspace_mcp(
        spec, req, tx, root, url, auth, ready, remote, hybrid, counter, confirm,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_covers_all_builtin_cli_agents() {
        for p in CLI_AGENT_PROVIDERS {
            assert!(is_cli_agent_provider(p), "missing {p}");
            assert!(!cli_agent_display_name(p).is_empty());
            assert!(!cli_agent_short_name(p).is_empty());
        }
        assert!(!is_cli_agent_provider("openai"));
        assert!(!is_cli_agent_provider("anthropic"));
    }

    #[tokio::test]
    async fn claude_stream_parser_handles_deltas_tools_and_usage() {
        let (tx, mut rx) = mpsc::channel(16);
        let mut saw_text = false;
        let mut assistant_text = String::new();
        let mut tool_index = std::collections::HashMap::new();
        let counter = AtomicU64::new(0);
        let mut usage = None;

        for ev in [
            json!({"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"hi "}}}),
            json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls"}}]}}),
            json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok","is_error":false}]}}),
            json!({"type":"result","is_error":false,"result":"hi ","usage":{"input_tokens":10,"output_tokens":5}}),
        ] {
            parse_claude_stream_event(&ev, &tx, &mut saw_text, &mut assistant_text, &mut tool_index, &counter, &mut usage)
                .await
                .unwrap();
        }
        assert!(saw_text);
        assert_eq!(assistant_text, "hi ");
        assert_eq!(usage.unwrap().output_tokens, 5);
        let mut saw_delta = false;
        let mut steps = 0;
        while let Ok(ev) = rx.try_recv() {
            match ev {
                LlmEvent::TextDelta { delta } if delta == "hi " => saw_delta = true,
                LlmEvent::HarnessStep { .. } => steps += 1,
                _ => {}
            }
        }
        assert!(saw_delta);
        assert_eq!(steps, 2);
    }

    #[tokio::test]
    async fn codex_stream_parser_handles_messages_tools_and_usage() {
        let (tx, mut rx) = mpsc::channel(16);
        let mut saw_text = false;
        let mut assistant_text = String::new();
        let mut item_index = std::collections::HashMap::new();
        let counter = AtomicU64::new(0);
        let mut usage = None;

        for ev in [
            json!({"type":"item.started","item":{"id":"i1","type":"command_execution","command":"git status"}}),
            json!({"type":"item.completed","item":{"id":"i1","type":"command_execution","command":"git status","exit_code":0,"aggregated_output":"clean"}}),
            json!({"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"All clean"}}),
            json!({"type":"turn.completed","usage":{"input_tokens":20,"output_tokens":4,"cached_input_tokens":10}}),
        ] {
            parse_codex_stream_event(&ev, &tx, &mut saw_text, &mut assistant_text, &mut item_index, &counter, &mut usage)
                .await
                .unwrap();
        }
        assert!(saw_text);
        assert_eq!(assistant_text, "All clean");
        let u = usage.unwrap();
        assert_eq!((u.input_tokens, u.output_tokens, u.cached_read_tokens), (20, 4, 10));
        let mut steps = 0;
        while let Ok(ev) = rx.try_recv() {
            if matches!(ev, LlmEvent::HarnessStep { .. }) {
                steps += 1;
            }
        }
        assert_eq!(steps, 2);
    }
}
