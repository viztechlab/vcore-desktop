use crate::catalog::{ToolContext, ToolMetadata, ToolTier};
use anyhow::Result;
use serde_json::{json, Value};
use tokio::process::Command;

pub fn definitions() -> Vec<ToolMetadata> {
    vec![
        ToolMetadata {
            name: "git_status".into(),
            category: "git".into(),
            tier: ToolTier::Core,
            read_only: true,
            description: "Inspect repository branch, staged, modified, and untracked files.".into(),
            parameters: json!({ "type": "object", "properties": {} }),
        },
        ToolMetadata {
            name: "git_diff".into(),
            category: "git".into(),
            tier: ToolTier::Core,
            read_only: true,
            description: "Show unified git diff for workspace changes.".into(),
            parameters: json!({
                "type": "object",
                "properties": { "path": { "type": "string" }, "staged": { "type": "boolean" } }
            }),
        },
        ToolMetadata {
            name: "git_log".into(),
            category: "git".into(),
            tier: ToolTier::Core,
            read_only: true,
            description: "Show recent git commit history.".into(),
            parameters: json!({
                "type": "object",
                "properties": { "limit": { "type": "integer" } }
            }),
        },
        ToolMetadata {
            name: "browser_open".into(),
            category: "browser".into(),
            tier: ToolTier::Core,
            read_only: false,
            description: "Open a URL live in the user's Internal Browser panel (WebView2) or Remote Agent browser so the user can view and interact with it.".into(),
            parameters: json!({
                "type": "object",
                "properties": { "url": { "type": "string" }, "lane": { "type": "string", "enum": ["native", "agent"] } },
                "required": ["url"]
            }),
        },
        ToolMetadata {
            name: "preview_open".into(),
            category: "preview".into(),
            tier: ToolTier::Core,
            read_only: true,
            description: "Open a workspace file (HTML, Markdown, PDF, image, Office doc, or code) in the user's side-by-side Preview panel.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Workspace-relative file path to preview." },
                    "title": { "type": "string" }
                },
                "required": ["path"]
            }),
        },
        ToolMetadata {
            name: "question".into(),
            category: "interaction".into(),
            tier: ToolTier::Core,
            read_only: true,
            description: "Ask the user one or more structured questions mid-run and PAUSE until they answer. Always pass ALL related questions together inside a single `questions` array - do NOT call `question` multiple times in parallel. `custom` (default true) automatically adds a \"Type your own answer\" input (do NOT add an \"Other\" option manually). Set `multiple: true` or `type: \"checkbox\"` for multi-select. Put your recommended option first and append \"(Recommended)\" to its label.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "questions": {
                        "type": "array",
                        "description": "One or more questions to ask together in a single prompt card.",
                        "items": {
                            "type": "object",
                            "properties": {
                                "question": { "type": "string", "description": "Complete question text." },
                                "header": { "type": "string", "description": "Very short label (max 30 chars)." },
                                "type": {
                                    "type": "string",
                                    "enum": ["radio", "checkbox", "combobox", "menu"],
                                    "description": "Input style: radio (single, default), checkbox (multiple), combobox (searchable single), menu."
                                },
                                "options": {
                                    "type": "array",
                                    "description": "Available choices.",
                                    "items": {
                                        "type": "object",
                                        "properties": {
                                            "label": { "type": "string", "description": "Display text (1-5 words)." },
                                            "description": { "type": "string", "description": "Explanation of the choice." },
                                            "badge": { "type": "string", "description": "Optional short tag (e.g. Popular, New)." },
                                            "swatch": { "type": "string", "description": "Optional hex color dot (e.g. #3b82f6)." },
                                            "swatches": {
                                                "type": "array",
                                                "items": { "type": "string" },
                                                "description": "Optional palette of hex color swatches."
                                            },
                                            "imageUrl": { "type": "string", "description": "Optional thumbnail image URL for the choice." },
                                            "disabled": { "type": "boolean" }
                                        },
                                        "required": ["label", "description"]
                                    }
                                },
                                "multiple": { "type": "boolean", "description": "Allow selecting multiple choices (checkbox style)." },
                                "custom": { "type": "boolean", "description": "Allow typing a custom answer / Other (default: true)." }
                            },
                            "required": ["question", "header", "options"]
                        }
                    }
                },
                "required": ["questions"]
            }),
        },
        ToolMetadata {
            name: "task".into(),
            category: "orchestration".into(),
            tier: ToolTier::Core,
            read_only: false,
            description: "Launch a focused subagent for a complex multi-step sub-task (supports up to 2 nested levels; multiple `task` calls in one turn run in parallel). Returns one concise summary message plus `sessionId` to the parent agent. Pass `session_id` to continue an existing subagent with its prior conversation history. Use subagent_type='explore' for read-only research or 'general'/'coder' for full workspace work.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "description": { "type": "string", "description": "Short 3-5 word summary of the sub-task" },
                    "prompt": { "type": "string", "description": "Complete instructions for the subagent to execute" },
                    "subagent_type": { "type": "string", "description": "Agent profile: 'general' (default), 'explore' (read-only), 'plan' (read-only), 'coder', or an assistant code" },
                    "assistant": { "type": "string", "description": "Optional alias for subagent_type" },
                    "session_id": { "type": "string", "description": "Optional previous subagent sessionId/taskId to continue with full prior history" }
                },
                "required": ["prompt"]
            }),
        },
        ToolMetadata {
            name: "swarm".into(),
            category: "orchestration".into(),
            tier: ToolTier::Rare,
            read_only: false,
            description: "Coordinate parallel sub-tasks across multiple worker roles.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "goal": { "type": "string" },
                    "workers": { "type": "array", "items": { "type": "string" } }
                },
                "required": ["goal"]
            }),
        },
    ]
}

pub fn handles(name: &str) -> bool {
    matches!(
        name,
        "git_status" | "git_diff" | "git_log" | "browser_open" | "preview_open" | "question" | "task" | "swarm"
    )
}

pub async fn execute(name: &str, args: Value, ctx: &ToolContext) -> Result<Value> {
    match name {
        "git_status" => {
            let mut cmd = Command::new("git");
            cmd.arg("-C")
                .arg(&ctx.workspace_root)
                .args(["status", "--short", "--branch"])
                .env("GIT_TERMINAL_PROMPT", "0");
            #[cfg(windows)]
            cmd.creation_flags(vcore_core::CREATE_NO_WINDOW);
            let out = cmd.output().await?;
            Ok(json!({ "status": String::from_utf8_lossy(&out.stdout).to_string() }))
        }
        "git_diff" => {
            let mut cmd_args = vec!["diff"];
            if args.get("staged").and_then(|v| v.as_bool()).unwrap_or(false) {
                cmd_args.push("--cached");
            }
            let mut cmd = Command::new("git");
            cmd.arg("-C")
                .arg(&ctx.workspace_root)
                .args(&cmd_args)
                .env("GIT_TERMINAL_PROMPT", "0");
            #[cfg(windows)]
            cmd.creation_flags(vcore_core::CREATE_NO_WINDOW);
            let out = cmd.output().await?;
            Ok(json!({ "diff": String::from_utf8_lossy(&out.stdout).chars().take(16000).collect::<String>() }))
        }
        "git_log" => {
            let lim = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(15).clamp(1, 50).to_string();
            let mut cmd = Command::new("git");
            cmd.arg("-C")
                .arg(&ctx.workspace_root)
                .args(["log", "--oneline", "-n", &lim])
                .env("GIT_TERMINAL_PROMPT", "0");
            #[cfg(windows)]
            cmd.creation_flags(vcore_core::CREATE_NO_WINDOW);
            let out = cmd.output().await?;
            Ok(json!({ "log": String::from_utf8_lossy(&out.stdout).to_string() }))
        }
        "browser_open" => Ok(json!({
            "opened": true,
            "url": args.get("url"),
            "lane": args.get("lane").and_then(|v| v.as_str()).unwrap_or("native")
        })),
        "preview_open" => Ok(json!({
            "opened": true,
            "path": args.get("path"),
            "title": args.get("title")
        })),
        "question" => Ok(json!({
            "awaitingAnswer": true,
            "prompt": args.get("prompt"),
            "options": args.get("options")
        })),
        "task" => Ok(json!({
            "queued": true,
            "assistant": args.get("assistant").and_then(|v| v.as_str()).unwrap_or("coder"),
            "prompt": args.get("prompt")
        })),
        "swarm" => Ok(json!({
            "swarmReady": true,
            "goal": args.get("goal"),
            "workers": args.get("workers")
        })),
        _ => Ok(json!({ "error": "unknown dev tool" })),
    }
}
