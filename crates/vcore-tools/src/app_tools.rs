//! On-demand VCORE Desktop guide + settings tool.
//!
//! Token-efficiency design:
//! - the system prompt only carries one short pointer line;
//! - the guide lives in compact markdown sections embedded in the binary and
//!   is fetched one section at a time via `vcore_setup_guide` (Situated tier,
//!   discovered through `tool_search`);
//! - `vcore_settings` is only a thin schema here - actual reads/writes run in
//!   `vcore-server` through `ToolContext::host_call`, using the same server
//!   handlers and encryption as the UI. Secrets are write-only.

use crate::catalog::{ToolContext, ToolMetadata, ToolTier};
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};

struct GuideSection {
    id: &'static str,
    title: &'static str,
    summary: &'static str,
    content: &'static str,
}

const SECTIONS: &[GuideSection] = &[
    GuideSection {
        id: "vcore",
        title: "Official VCORE skill",
        summary: "Active profile paths, provider setup, skills, database backup and upgrades.",
        content: include_str!("../../../skills/official/vcore/SKILL.md"),
    },
    GuideSection {
        id: "overview",
        title: "Overview & how to use this guide",
        summary: "Settings map, safe editing workflow, secret handling.",
        content: include_str!("guides/overview.md"),
    },
    GuideSection {
        id: "ai-backends",
        title: "AI Backends & Providers",
        summary: "Add/test providers, OAuth vs API key, models, fallbacks, multimodal, image generation.",
        content: include_str!("guides/ai-backends.md"),
    },
    GuideSection {
        id: "remote-workspaces",
        title: "Remote Workspaces, Portable EXE & Agents",
        summary: "Windows portable client, SSH agents, local generation, cached startup, updates, auto-start.",
        content: include_str!("guides/remote-workspaces.md"),
    },
    GuideSection {
        id: "notifications-email",
        title: "Notifications & Email (SMTP)",
        summary: "Desktop notification categories and SMTP config/test.",
        content: include_str!("guides/notifications-email.md"),
    },
    GuideSection {
        id: "downloads",
        title: "Downloads folder",
        summary: "Per-device Save As folder and reset to system default.",
        content: include_str!("guides/downloads.md"),
    },
    GuideSection {
        id: "profile-users",
        title: "Profile & Users",
        summary: "Profile fields, local users, avatar assignment.",
        content: include_str!("guides/profile-users.md"),
    },
    GuideSection {
        id: "mode-network",
        title: "Mode & Network",
        summary: "LOCAL / HOST / JOIN modes, Team port, join URL, LAN discovery.",
        content: include_str!("guides/mode-network.md"),
    },
    GuideSection {
        id: "studio-extensions",
        title: "VCORE AI Studio",
        summary: "Assistants, Skills, MCP, Vault, Workflows, Scheduler, Artifacts, Channels.",
        content: include_str!("guides/studio-extensions.md"),
    },
    GuideSection {
        id: "storage-updates",
        title: "Storage, Maintenance & Updates",
        summary: "WAL sweep, desktop updater, data/cache paths.",
        content: include_str!("guides/storage-updates.md"),
    },
    GuideSection {
        id: "troubleshooting",
        title: "Troubleshooting",
        summary: "Common fixes: server offline, modes, providers, remote clients, agents, email, notifications.",
        content: include_str!("guides/troubleshooting.md"),
    },
];

/// Hard cap for one guide read: enough for one topic without flooding context.
const MAX_SECTION_CHARS: usize = 4500;
const MAX_SEARCH_MATCHES: usize = 3;
const MAX_SNIPPET_CHARS: usize = 280;

pub fn definitions() -> Vec<ToolMetadata> {
    let mut definitions=vec![
        ToolMetadata {
            name: "vcore_setup_guide".into(),
            category: "vcore".into(),
            tier: ToolTier::Situated,
            read_only: true,
            description: "On-demand VCORE Desktop setup guide. action=list lists topics; search finds matching topics; read returns ONE concise topic (bounded) covering install/settings, AI backends/providers, remote workspaces/portable EXE/SSH agents, notifications/SMTP email, downloads, profile/users, modes/network, AI Studio, storage/updates and troubleshooting. Call this before guessing VCORE Desktop UI steps; only read the section you need.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "search", "read"], "description": "list topics, search topics by keyword, or read one section" },
                    "query": { "type": "string", "description": "Keywords for action=search" },
                    "section": { "type": "string", "description": "Section id from action=list for action=read" }
                },
                "required": ["action"]
            }),
        },
        ToolMetadata {
            name: "vcore_settings".into(),
            category: "vcore".into(),
            tier: ToolTier::Situated,
            read_only: false,
            description: "Read and edit VCORE Desktop settings safely. action=list lists editable areas; get/list reads current values (secrets redacted); set/update changes fields; create/delete/test/run act on one area. Areas: installation (active paths), database (migration status or run with data.operation=backup), skills (list/create), providers (AI backends), provider-groups, mail (SMTP), profile, users, remote-workspaces, mode (LOCAL/HOST/JOIN), downloads, notifications (desktop prefs), maintenance (WAL sweep). Use vcore_setup_guide first when unsure which fields or UI path apply. Secrets (apiKey, password, token, sshAuth) are write-only and never returned.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "get", "set", "create", "update", "delete", "test", "run"] },
                    "area": { "type": "string", "description": "installation | database | skills | providers | provider-groups | mail | profile | users | remote-workspaces | mode | downloads | notifications | maintenance" },
                    "id": { "type": "string", "description": "Target id for provider, provider group, user or remote workspace" },
                    "data": { "type": "object", "description": "Fields to write (camelCase); secrets are write-only" }
                },
                "required": ["action"]
            }),
        },
        ToolMetadata {
            name: "automation".into(),
            category: "vcore".into(),
            tier: ToolTier::Core,
            read_only: false,
            description: "Manage VCORE Automation jobs (trigger -> action). action=list/get/create/update/delete/pause/resume/run/runs/emit. data for create/update: {name, trigger:{type:'cron',cron:'0 9 * * *',tz} | {type:'every',every:'15 minutes'} | {type:'at',at:'in 10 minutes'} | {type:'event',event:'workflow.completed'}, tz, action:{type:'prompt',prompt,threadId,senderName?} | {type:'shell',command,cwd} | {type:'workflow',workflowId,input} | {type:'code',code}, expiresAt?, timeoutSecs?}. For run: data:{input}. For emit: data:{event,payload}. Template prompts/commands support {{input.x}}, {{event}}, {{payload}}, {{state}}.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "get", "create", "update", "delete", "pause", "resume", "run", "runs", "emit"] },
                    "id": { "type": "string", "description": "Automation id for get/update/delete/pause/resume/run/runs" },
                    "data": { "type": "object", "description": "Payload fields (camelCase). create/update fields match CreateAutomationReq; run uses {input}; emit uses {event,payload}" }
                },
                "required": ["action"]
            }),
        },
    ];
    definitions.extend(crate::artifact_tools::definitions());
    definitions
}

pub fn handles(name: &str) -> bool {
    name.starts_with("artifact_")
        || name.starts_with("sql_")
        || matches!(name, "pilot_verify" | "vcore_setup_guide" | "vcore_settings" | "automation")
}

pub async fn execute(name: &str, args: Value, ctx: &ToolContext) -> Result<Value> {
    if let Some(op)=name.strip_prefix("artifact_") {
        let call=ctx.host_call.as_ref().ok_or_else(||anyhow!("Artifacts require a personal desktop workspace"))?;
        return call(json!({"__tool":"artifacts","op":op,"args":args,"thread":ctx.thread_id})).await;
    }
    if name.starts_with("sql_") {
        let call = ctx
            .host_call
            .as_ref()
            .ok_or_else(|| anyhow!("Database Studio tools are only available inside Database Studio."))?;
        return call(json!({"__tool":"database_studio","op":name,"args":args,"thread":ctx.thread_id})).await;
    }
    match name {
        "pilot_verify" => {
            let call = ctx.host_call.as_ref().ok_or_else(||anyhow!("Pilot requires VCORE Desktop."))?;
            call(json!({"__tool":"pilot_verify","check":args["check"]})).await
        }
        "vcore_setup_guide" => guide(args),
        "vcore_settings" => {
            anyhow::ensure!(ctx.is_admin, "Desktop settings require a local administrator.");
            let Some(call) = ctx.host_call.as_ref() else {
                bail!("VCORE settings are only available inside VCORE Desktop in an Agent run.");
            };
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if action.is_empty() {
                bail!("action is required (list, get, set, create, update, delete, test or run).");
            }
            let mut args = args;
            if let Some(obj) = args.as_object_mut() { obj.remove("__tool"); }
            call(args).await
        }
        "automation" => {
            let Some(call) = ctx.host_call.as_ref() else {
                bail!("Automations are only available inside VCORE Desktop in an Agent run.");
            };
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if action.is_empty() {
                bail!("action is required (list, get, create, update, delete, pause, resume, run, runs or emit).");
            }
            let mut forwarded = args.clone();
            if let Some(obj) = forwarded.as_object_mut() {
                obj.insert("__tool".into(), json!("automation"));
            }
            call(forwarded).await
        }
        _ => Err(anyhow!("unknown VCORE app tool")),
    }
}

fn section_json(section: &GuideSection) -> Value {
    json!({ "id": section.id, "title": section.title, "summary": section.summary })
}

fn truncate_chars(text: &str, max: usize) -> (String, bool) {
    let mut out = String::new();
    let mut count = 0;
    for ch in text.chars() {
        if count >= max {
            return (out, true);
        }
        out.push(ch);
        count += 1;
    }
    (out, false)
}

fn snippet_around(content: &str, tokens: &[String]) -> String {
    let flat: Vec<char> = content.chars().collect();
    let lower: String = content.to_lowercase();
    let mut byte_hit: Option<usize> = None;
    for tok in tokens {
        if let Some(pos) = lower.find(tok.as_str()) {
            byte_hit = Some(byte_hit.map_or(pos, |cur| cur.min(pos)));
        }
    }
    let char_hit = byte_hit
        .map(|pos| lower[..pos].chars().count())
        .unwrap_or(0);
    let start = char_hit.saturating_sub(MAX_SNIPPET_CHARS / 3);
    let end = (start + MAX_SNIPPET_CHARS).min(flat.len());
    let mut out = String::new();
    if start > 0 {
        out.push_str("...");
    }
    for ch in &flat[start..end] {
        out.push(*ch);
    }
    if end < flat.len() {
        out.push_str("...");
    }
    out.replace('\n', " ")
}

fn guide(args: Value) -> Result<Value> {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_else(|| "list".into());
    match action.as_str() {
        "list" => Ok(json!({
            "sections": SECTIONS.iter().map(section_json).collect::<Vec<_>>(),
            "hint": "Call action:\"read\" with one section id, or action:\"search\" with keywords."
        })),
        "search" => {
            let query = args
                .get("query")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if query.is_empty() {
                bail!("query is required for action=search.");
            }
            let tokens: Vec<String> = query
                .to_lowercase()
                .split(|c: char| !(c.is_alphanumeric() || c == '_' || c == '-'))
                .filter(|t| !t.is_empty())
                .map(str::to_string)
                .collect();
            if tokens.is_empty() {
                bail!("query has no searchable words.");
            }
            let mut scored: Vec<(usize, &GuideSection)> = SECTIONS
                .iter()
                .filter_map(|s| {
                    let title = s.title.to_lowercase();
                    let id = s.id.to_lowercase();
                    let summary = s.summary.to_lowercase();
                    let content = s.content.to_lowercase();
                    let mut score = 0usize;
                    for tok in &tokens {
                        if id == *tok || title.contains(tok.as_str()) {
                            score += 5;
                        }
                        if summary.contains(tok.as_str()) {
                            score += 3;
                        }
                        if content.contains(tok.as_str()) {
                            score += 1;
                        }
                    }
                    (score > 0).then_some((score, s))
                })
                .collect();
            scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.id.cmp(b.1.id)));
            let matches: Vec<Value> = scored
                .into_iter()
                .take(MAX_SEARCH_MATCHES)
                .map(|(score, s)| {
                    let (snippet, more) = truncate_chars(&snippet_around(s.content, &tokens), MAX_SNIPPET_CHARS);
                    json!({
                        "id": s.id,
                        "title": s.title,
                        "summary": s.summary,
                        "snippet": snippet,
                        "snippetTruncated": more,
                        "score": score
                    })
                })
                .collect();
            let mut out = json!({ "matches": matches });
            if out["matches"].as_array().map(|a| a.is_empty()).unwrap_or(true) {
                out["note"] = json!("No section matched. Call action:\"list\" to see all topic ids.");
            } else {
                out["hint"] = json!("Read only the section you need with action:\"read\" and section:<id>.");
            }
            Ok(out)
        }
        "read" => {
            let wanted = args
                .get("section")
                .or_else(|| args.get("id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if wanted.is_empty() {
                bail!("section is required for action=read (use action:\"list\" for ids).");
            }
            let Some(section) = SECTIONS
                .iter()
                .find(|s| s.id.eq_ignore_ascii_case(wanted))
            else {
                let ids: Vec<&str> = SECTIONS.iter().map(|s| s.id).collect();
                bail!("Unknown section '{wanted}'. Available: {}", ids.join(", "));
            };
            let (content, truncated) = truncate_chars(section.content.trim(), MAX_SECTION_CHARS);
            Ok(json!({
                "id": section.id,
                "title": section.title,
                "content": content,
                "truncated": truncated
            }))
        }
        other => bail!("Unknown action '{other}'. Use list, search or read."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;
    use std::path::PathBuf;

    async fn ctx() -> ToolContext {
        let db = vcore_db::DbPool::open_in_memory().await.unwrap();
        ToolContext {
            versions: None,
            on_terminal: None,
            on_background: None,
            on_progress: None,
            terminals: Default::default(),
            thread_id: "guide-test".into(),
            workspace_root: PathBuf::from("."),
            db,
            is_admin: true,
            mode: "agent".into(),
            image_gen: None,
            host_call: None,
        }
    }

    #[tokio::test]
    async fn guide_is_on_demand_bounded_and_searchable() {
        let c = ctx().await;
        let list = execute("vcore_setup_guide", json!({"action":"list"}), &c).await.unwrap();
        let ids: Vec<&str> = list["sections"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|s| s["id"].as_str())
            .collect();
        assert!(ids.contains(&"ai-backends"));
        assert!(ids.contains(&"remote-workspaces"));
        assert!(ids.contains(&"troubleshooting"));
        assert!(list.to_string().len() < 2500, "section index should stay tiny");

        let hits = execute("vcore_setup_guide", json!({"action":"search","query":"smtp email"}), &c)
            .await
            .unwrap();
        assert_eq!(hits["matches"][0]["id"], "notifications-email");
        assert!(hits["matches"].as_array().unwrap().len() <= MAX_SEARCH_MATCHES);

        let read = execute("vcore_setup_guide", json!({"action":"read","section":"ai-backends"}), &c)
            .await
            .unwrap();
        assert!(read["content"].as_str().unwrap().contains("AI Backends"));
        assert!(read["content"].as_str().unwrap().chars().count() <= MAX_SECTION_CHARS);

        let bad = execute("vcore_setup_guide", json!({"action":"read","section":"nope"}), &c)
            .await
            .unwrap_err()
            .to_string();
        assert!(bad.contains("ai-backends"), "{bad}");
    }

    #[tokio::test]
    async fn every_guide_section_stays_within_budget() {
        for s in SECTIONS {
            let len = s.content.chars().count();
            assert!(len <= MAX_SECTION_CHARS + 500, "{} is too long ({len} chars)", s.id);
        }
    }

    #[tokio::test]
    async fn settings_tool_uses_host_callback_and_is_not_read_only() {
        let reg = crate::BuiltinRegistry::new();
        let meta = reg.find("vcore_settings").unwrap();
        assert!(!meta.read_only);
        assert_eq!(meta.tier, ToolTier::Situated);
        let guide_meta = reg.find("vcore_setup_guide").unwrap();
        assert!(guide_meta.read_only);

        let mut c = ctx().await;
        let err = execute("vcore_settings", json!({"action":"list"}), &c).await.unwrap_err();
        assert!(err.to_string().contains("only available inside VCORE Desktop"));

        c.host_call = Some(std::sync::Arc::new(|args: Value| {
            Box::pin(async move { Ok(json!({ "echo": args })) })
        }));
        let out = execute("vcore_settings", json!({"action":"get","area":"mode"}), &c).await.unwrap();
        assert_eq!(out["echo"]["area"], "mode");
        c.is_admin = false;
        assert!(execute("vcore_settings", json!({"action":"get","area":"installation"}), &c).await.is_err());

        // Situated: discoverable through tool_search by natural phrase.
        let found = reg.search("vcore desktop settings setup guide");
        assert!(found.iter().any(|t| t.name == "vcore_setup_guide"), "{found:?}");
        let found = reg.search("vcore desktop settings edit providers");
        assert!(found.iter().any(|t| t.name == "vcore_settings"), "{found:?}");
        let active = reg.active_definitions("agent", &HashSet::new());
        assert!(!active.iter().any(|t| t.name == "vcore_settings"));
    }
}
