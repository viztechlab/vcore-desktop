use anyhow::{anyhow, Result};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;
use vcore_core::crypto::seal;
use vcore_db::DbPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerDto {
    pub id: String,
    pub name: String,
    pub transport: String,
    pub role: String,
    pub url: Option<String>,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub is_active: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpTemplateDto {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub notes: Option<String>,
    pub transport: String,
    pub icon: Option<String>,
    pub category: String,
    pub homepage: Option<String>,
    pub base_url: Option<String>,
    pub auth_type: String,
    pub api_key_required: bool,
    pub is_featured: bool,
    pub tools_json: Value,
    pub is_official: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CatalogEntry {
    slug: String,
    name: String,
    description: String,
    notes: Option<String>,
    icon: Option<String>,
    category: Option<String>,
    homepage: Option<String>,
    transport: String,
    base_url: Option<String>,
    auth_type: Option<String>,
    #[serde(default)]
    api_key_required: bool,
    #[serde(default)]
    is_featured: bool,
    #[serde(default)]
    tools: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateMcpServerReq {
    pub name: String,
    #[serde(default = "default_transport")]
    pub transport: String,
    pub role: Option<String>,
    pub url: Option<String>,
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    pub env: Option<Value>,
    pub headers: Option<Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMcpServerReq {
    pub name: Option<String>,
    pub transport: Option<String>,
    pub role: Option<String>,
    pub url: Option<String>,
    pub command: Option<String>,
    pub args: Option<Vec<String>>,
    pub env: Option<Value>,
    pub headers: Option<Value>,
    pub is_active: Option<bool>,
}

fn default_transport() -> String {
    "streamable-http".into()
}

const EXTRA_LOCAL_TEMPLATES: &[(&str, &str, &str, &str, &str, &str, &str)] = &[
    ("filesystem", "Filesystem", "Local sandboxed file read, search, and directory inspection.", "stdio", "/assets/mcp-icons/vercel.svg", "code", r#"["read_file","list_directory","search_files"]"#),
    ("postgres", "PostgreSQL", "Read-only SQL introspection and parameterized queries.", "stdio", "/assets/mcp-icons/supabase.svg", "databases", r#"["query","list_tables","describe_table"]"#),
    ("fetch", "Web Fetch", "Fetch HTTP pages and convert HTML cleanly to Markdown.", "stdio", "/assets/mcp-icons/cloudflare.svg", "more", r#"["fetch"]"#),
    ("playwright", "Playwright", "Headless Chromium automation and DOM assertions.", "stdio", "/assets/mcp-icons/browserbase.webp", "code", r#"["browser_navigate","browser_click","browser_snapshot"]"#),
];

fn load_official_catalog() -> Vec<McpTemplateDto> {
    let raw = include_str!("official_catalog.json");
    let entries: Vec<CatalogEntry> = serde_json::from_str(raw).unwrap_or_default();
    let mut out: Vec<McpTemplateDto> = entries
        .into_iter()
        .map(|e| McpTemplateDto {
            id: format!("official-{}", e.slug),
            slug: e.slug,
            name: e.name,
            description: e.description,
            notes: e.notes,
            transport: e.transport,
            icon: e.icon,
            category: e.category.unwrap_or_else(|| "more".into()),
            homepage: e.homepage,
            base_url: e.base_url,
            auth_type: e.auth_type.unwrap_or_else(|| "none".into()),
            api_key_required: e.api_key_required,
            is_featured: e.is_featured,
            tools_json: json!(e.tools),
            is_official: true,
        })
        .collect();

    for (slug, name, desc, transport, icon, cat, tools) in EXTRA_LOCAL_TEMPLATES {
        if !out.iter().any(|x| x.slug == *slug) {
            out.push(McpTemplateDto {
                id: format!("official-{slug}"),
                slug: (*slug).to_string(),
                name: (*name).to_string(),
                description: (*desc).to_string(),
                notes: None,
                transport: (*transport).to_string(),
                icon: Some((*icon).to_string()),
                category: (*cat).to_string(),
                homepage: None,
                base_url: None,
                auth_type: "none".into(),
                api_key_required: false,
                is_featured: false,
                tools_json: serde_json::from_str(tools).unwrap_or_else(|_| json!([])),
                is_official: true,
            });
        }
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

pub async fn ensure_official_templates(_db: &DbPool) -> Result<()> {
    Ok(())
}

pub async fn list_templates(db: &DbPool) -> Result<Vec<McpTemplateDto>> {
    let mut items = load_official_catalog();
    let rows: Vec<(String, String, String, String, String, Option<String>, String, i64)> =
        sqlx::query_as(
            "SELECT id, slug, name, description, transport, icon, tools_json, is_official
             FROM cowork_mcp_templates WHERE is_official = 0 ORDER BY name ASC",
        )
        .fetch_all(db.pool())
        .await?;
    for r in rows {
        items.push(McpTemplateDto {
            id: r.0,
            slug: r.1,
            name: r.2,
            description: r.3,
            notes: None,
            transport: r.4,
            icon: r.5,
            category: "custom".into(),
            homepage: None,
            base_url: None,
            auth_type: "none".into(),
            api_key_required: false,
            is_featured: false,
            tools_json: serde_json::from_str(&r.6).unwrap_or_else(|_| json!([])),
            is_official: r.7 != 0,
        });
    }
    Ok(items)
}

pub async fn list_servers(db: &DbPool) -> Result<Vec<McpServerDto>> {
    let rows: Vec<(String, String, String, String, Option<String>, Option<String>, Option<String>, i64, String, String)> =
        sqlx::query_as(
            "SELECT id, name, transport, role, url, command, args_json, is_active, created_at, updated_at
             FROM cowork_mcp_servers ORDER BY created_at DESC",
        )
        .fetch_all(db.pool())
        .await?;

    Ok(rows
        .into_iter()
        .map(|r| McpServerDto {
            id: r.0,
            name: r.1,
            transport: r.2,
            role: r.3,
            url: r.4,
            command: r.5,
            args: r
                .6
                .as_deref()
                .and_then(|s| serde_json::from_str(s).ok())
                .unwrap_or_default(),
            is_active: r.7 != 0,
            created_at: r.8,
            updated_at: r.9,
        })
        .collect())
}

pub async fn create_server(
    db: &DbPool,
    key: &[u8; 32],
    owner_id: &str,
    req: CreateMcpServerReq,
) -> Result<McpServerDto> {
    let name = req.name.trim();
    if name.is_empty() {
        return Err(anyhow!("MCP server name is required"));
    }
    let id = Uuid::now_v7().to_string();
    let now = Utc::now().to_rfc3339();
    let role = req.role.unwrap_or_else(|| "MAIN".into());
    let args_str = serde_json::to_string(&req.args)?;
    let env_enc = match req.env {
        Some(v) => Some(seal(key, v.to_string().as_bytes())?),
        None => None,
    };
    let hdr_enc = match req.headers {
        Some(v) => Some(seal(key, v.to_string().as_bytes())?),
        None => None,
    };

    sqlx::query(
        "INSERT INTO cowork_mcp_servers
         (id, name, transport, role, url, command, args_json, env_encrypted, headers_encrypted, owner_id, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
    )
    .bind(&id)
    .bind(name)
    .bind(&req.transport)
    .bind(&role)
    .bind(req.url.as_deref().map(str::trim))
    .bind(req.command.as_deref().map(str::trim))
    .bind(&args_str)
    .bind(env_enc)
    .bind(hdr_enc)
    .bind(owner_id)
    .bind(&now)
    .bind(&now)
    .execute(db.pool())
    .await?;

    Ok(McpServerDto {
        id,
        name: name.to_string(),
        transport: req.transport,
        role,
        url: req.url,
        command: req.command,
        args: req.args,
        is_active: true,
        created_at: now.clone(),
        updated_at: now,
    })
}

pub async fn update_server(
    db: &DbPool,
    key: &[u8; 32],
    id: &str,
    req: UpdateMcpServerReq,
) -> Result<McpServerDto> {
    let row: Option<(String, String, String, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, i64, String)> =
        sqlx::query_as(
            "SELECT name, transport, role, url, command, args_json, env_encrypted, headers_encrypted, is_active, created_at
             FROM cowork_mcp_servers WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(db.pool())
        .await?;
    let Some(cur) = row else {
        return Err(anyhow!("MCP server not found"));
    };

    let name = req.name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or(cur.0);
    let transport = req.transport.unwrap_or(cur.1);
    let role = req.role.unwrap_or(cur.2);
    let url = if req.url.is_some() { req.url.map(|s| s.trim().to_string()) } else { cur.3 };
    let command = if req.command.is_some() { req.command.map(|s| s.trim().to_string()) } else { cur.4 };
    let args: Vec<String> = req.args.unwrap_or_else(|| {
        cur.5.as_deref().and_then(|s| serde_json::from_str(s).ok()).unwrap_or_default()
    });
    let args_str = serde_json::to_string(&args)?;
    let env_enc = match req.env {
        Some(v) => Some(seal(key, v.to_string().as_bytes())?),
        None => cur.6,
    };
    let hdr_enc = match req.headers {
        Some(v) => Some(seal(key, v.to_string().as_bytes())?),
        None => cur.7,
    };
    let is_active = req.is_active.unwrap_or(cur.8 != 0);
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "UPDATE cowork_mcp_servers
         SET name = ?, transport = ?, role = ?, url = ?, command = ?, args_json = ?, env_encrypted = ?, headers_encrypted = ?, is_active = ?, updated_at = ?
         WHERE id = ?",
    )
    .bind(&name)
    .bind(&transport)
    .bind(&role)
    .bind(&url)
    .bind(&command)
    .bind(&args_str)
    .bind(env_enc)
    .bind(hdr_enc)
    .bind(if is_active { 1 } else { 0 })
    .bind(&now)
    .bind(id)
    .execute(db.pool())
    .await?;

    Ok(McpServerDto {
        id: id.to_string(),
        name,
        transport,
        role,
        url,
        command,
        args,
        is_active,
        created_at: cur.9,
        updated_at: now,
    })
}

pub async fn delete_server(db: &DbPool, id: &str) -> Result<()> {
    sqlx::query("DELETE FROM cowork_mcp_servers WHERE id = ?")
        .bind(id)
        .execute(db.pool())
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use vcore_core::crypto::derive_key;

    #[tokio::test]
    async fn mcp_templates_seed_and_server_crud() {
        let db = DbPool::open_in_memory().await.unwrap();
        let templates = list_templates(&db).await.unwrap();
        assert!(templates.len() >= 150);

        let (owner_id,): (String,) = sqlx::query_as("SELECT id FROM users LIMIT 1")
            .fetch_one(db.pool())
            .await
            .unwrap();
        let key = derive_key(b"mcp-test");
        let created = create_server(
            &db,
            &key,
            &owner_id,
            CreateMcpServerReq {
                name: "Context7".into(),
                transport: "streamable-http".into(),
                role: Some("MAIN".into()),
                url: Some("https://mcp.context7.com/mcp".into()),
                command: None,
                args: vec![],
                env: None,
                headers: Some(json!({"Authorization": "Bearer test"})),
            },
        )
        .await
        .unwrap();
        assert_eq!(list_servers(&db).await.unwrap().len(), 1);
        delete_server(&db, &created.id).await.unwrap();
        assert!(list_servers(&db).await.unwrap().is_empty());
    }
}
