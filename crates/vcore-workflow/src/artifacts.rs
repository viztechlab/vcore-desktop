use anyhow::{anyhow, Result};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::path::Path;
use uuid::Uuid;
use vcore_core::path_guard::resolve_contained_path;
use vcore_db::DbPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactDto {
    pub id: String,
    pub slug: String,
    pub alias: Option<String>,
    pub title: String,
    pub description: Option<String>,
    pub kind: String,
    pub entry: String,
    pub folder: String,
    pub public_enabled: bool,
    pub released_id: Option<String>,
    pub released_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateArtifactReq {
    pub title: String,
    pub alias: Option<String>,
    pub description: Option<String>,
    pub kind: Option<String>,
    pub html_content: Option<String>,
}

pub async fn list_artifacts(db: &DbPool) -> Result<Vec<ArtifactDto>> {
    let rows: Vec<(String, String, Option<String>, String, Option<String>, String, String, String, i64, Option<String>, Option<String>, String)> =
        sqlx::query_as(
            "SELECT id, slug, alias, title, description, kind, entry, folder, public_enabled, released_id, released_at, created_at
             FROM cowork_artifacts WHERE archived_at IS NULL ORDER BY created_at DESC",
        )
        .fetch_all(db.pool())
        .await?;

    Ok(rows
        .into_iter()
        .map(|r| ArtifactDto {
            id: r.0,
            slug: r.1,
            alias: r.2,
            title: r.3,
            description: r.4,
            kind: r.5,
            entry: r.6,
            folder: r.7,
            public_enabled: r.8 != 0,
            released_id: r.9,
            released_at: r.10,
            created_at: r.11,
        })
        .collect())
}

pub async fn create_artifact(
    db: &DbPool,
    data_dir: &Path,
    owner_id: &str,
    req: CreateArtifactReq,
) -> Result<ArtifactDto> {
    let title = req.title.trim();
    if title.is_empty() {
        return Err(anyhow!("artifact title is required"));
    }
    let id = Uuid::now_v7().to_string();
    let slug = format!(
        "{}-{}",
        title
            .to_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .collect::<String>(),
        &id[..6]
    );
    let alias = req
        .alias
        .map(|a| a.trim().to_lowercase().replace(' ', "-"))
        .filter(|a| !a.is_empty())
        .unwrap_or_else(|| slug.clone());
    let kind = req.kind.unwrap_or_else(|| "html".into());
    let entry = if kind == "node" { "index.js" } else { "index.html" }.to_string();
    let folder_rel = format!("artifacts/{slug}");

    let artifacts_root = data_dir.join("artifacts");
    std::fs::create_dir_all(&artifacts_root)?;
    let entry_path = resolve_contained_path(data_dir, &format!("{folder_rel}/{entry}"))?;
    if let Some(p) = entry_path.parent() {
        std::fs::create_dir_all(p)?;
    }
    let starter = req.html_content.unwrap_or_else(|| {
        format!(
            "<!doctype html><html><body style='font-family:system-ui;background:#131314;color:#e3e3e6;padding:32px'><h1>{}</h1><p>VCORE Cowork Desktop Artifact ({slug})</p></body></html>",
            title
        )
    });
    std::fs::write(&entry_path, starter.as_bytes())?;

    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO cowork_artifacts
         (id, slug, alias, title, description, kind, entry, scope, scope_id, folder, created_by_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'desktop', ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&slug)
    .bind(&alias)
    .bind(title)
    .bind(&req.description)
    .bind(&kind)
    .bind(&entry)
    .bind(owner_id)
    .bind(&folder_rel)
    .bind(owner_id)
    .bind(&now)
    .bind(&now)
    .execute(db.pool())
    .await?;

    Ok(ArtifactDto {
        id,
        slug,
        alias: Some(alias),
        title: title.to_string(),
        description: req.description,
        kind,
        entry,
        folder: folder_rel,
        public_enabled: false,
        released_id: None,
        released_at: None,
        created_at: now,
    })
}

pub async fn release_artifact(db: &DbPool, id: &str) -> Result<ArtifactDto> {
    let released_id = Uuid::now_v7().to_string();
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE cowork_artifacts
         SET released_id = ?, released_at = ?, public_enabled = 1, updated_at = ?
         WHERE id = ?",
    )
    .bind(&released_id)
    .bind(&now)
    .bind(&now)
    .bind(id)
    .execute(db.pool())
    .await?;

    list_artifacts(db)
        .await?
        .into_iter()
        .find(|a| a.id == id)
        .ok_or_else(|| anyhow!("artifact not found"))
}

pub async fn resolve_artifact_by_alias(
    db: &DbPool,
    data_dir: &Path,
    alias: &str,
) -> Result<(String, String)> {
    let row: Option<(String, String, String)> = sqlx::query_as(
        "SELECT folder, entry, title FROM cowork_artifacts WHERE (alias = ? OR slug = ?) AND archived_at IS NULL",
    )
    .bind(alias)
    .bind(alias)
    .fetch_optional(db.pool())
    .await?;
    let Some((folder, entry, title)) = row else {
        return Err(anyhow!("artifact not found"));
    };
    let full = resolve_contained_path(data_dir, &format!("{folder}/{entry}"))?;
    let body = std::fs::read_to_string(&full)?;
    Ok((title, body))
}

pub async fn delete_artifact(db: &DbPool, id: &str) -> Result<()> {
    sqlx::query("DELETE FROM cowork_artifacts WHERE id = ?")
        .bind(id)
        .execute(db.pool())
        .await?;
    Ok(())
}
