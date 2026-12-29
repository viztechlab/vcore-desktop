use crate::catalog::{ToolMetadata, ToolTier};
use serde_json::json;

pub fn definitions() -> Vec<ToolMetadata> {
    let tools = [
        ("template_list", true, "", "List built-in artifact starters."),
        ("list", true, "filter", "Find personal and shared artifacts. Filter active, archived or all."),
        ("create", false, "title template alias kind description dataEntry htmlContent", "Create an artifact in this chat workspace. Edit artifacts/<slug>/app with file tools. CRUD and API include SQLite migrations. Lint, build and verify Dev before offering a release."),
        ("update", false, "slug title description alias autoStart dataEntry", "Update metadata or database write access. Changing dataEntry restarts running slots."),
        ("share", false, "slug userId everyone revoke publicEnabled", "Grant or revoke Live access. Enable public access only on explicit request."),
        ("duplicate", false, "slug title alias", "Copy source as a new private draft without user data."),
        ("delete", false, "slug mode confirm", "Archive by default. Restore archived source or purge permanently with confirm equal to slug."),
        ("build", false, "slug", "Build the working tree and return a content hash."),
        ("lint", false, "slug", "Check HTML assets or run TypeScript without emitting."),
        ("dev_start", false, "slug", "Build and start Dev. Inspect the returned preview URL with the browser."),
        ("dev_stop", false, "slug", "Stop Dev without affecting Live."),
        ("status", true, "slug", "Inspect runtime, storage and unreleased changes."),
        ("logs", true, "slug slot lines", "Read recent slot logs."),
        ("db_status", true, "slug slot", "Inspect the running slot database and migrations."),
        ("db_query", false, "slug slot sql params write", "Execute one parameterized SQLite statement. Writes require write=true and data entry enabled."),
        ("db_migrate", false, "slug", "Apply pending Dev migrations. Live migrations run at release."),
        ("db_reset_dev", false, "slug confirm", "Replace Dev data from Live after confirmation. Set confirm to slug."),
        ("release", false, "slug", "Publish a checked snapshot only when requested. Keeps sharing settings."),
        ("releases", true, "slug", "List available release IDs."),
        ("rollback", false, "slug releaseId", "Switch Live to an older release. Database contents are preserved."),
];
    tools
        .into_iter()
        .map(|(op, read_only, keys, description)| {
            let mut props = json!({});
            for field in keys.split_whitespace() {
                props[field] = match field {
                    "dataEntry" | "write" | "autoStart" | "revoke" | "everyone"
                    | "publicEnabled" => json!({"type":"boolean"}),
                    "lines" => json!({"type":"integer"}),
                    "params" => json!({"type":"array","items":{}}),
                    "slot" => json!({"type":"string","enum":["dev","live"]}),
                    "template" => json!({"type":"string","enum":["blank","crud","api","landing"]}),
                    "mode" => json!({"type":"string","enum":["archive","restore","purge"]}),
                    _ => json!({"type":"string"}),
                };
            }
            let required = match op {
                "list" | "template_list" => vec![],
                "create" => vec!["title"],
                "rollback" => vec!["slug", "releaseId"],
                "db_query" => vec!["slug", "sql"],
                _ => vec!["slug"],
            };
            let parameters = json!({"type":"object","properties":props,"required":required});
            ToolMetadata {
                name: format!("artifact_{op}"),
                category: "artifacts".into(),
                tier: ToolTier::Situated,
                read_only,
                description: description.into(),
                parameters,
            }
        })
        .collect()
}
