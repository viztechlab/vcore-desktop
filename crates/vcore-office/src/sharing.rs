use anyhow::{anyhow, Result};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use vcore_db::DbPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareGrantDto {
    pub id: String,
    pub resource_type: String,
    pub resource_id: String,
    pub subject_type: String,
    pub subject_id: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateShareReq {
    pub resource_type: String,
    pub resource_id: String,
    pub subject_type: String,
    pub subject_id: Option<String>,
}

pub async fn list_shares(
    db: &DbPool,
    resource_type: Option<&str>,
    resource_id: Option<&str>,
) -> Result<Vec<ShareGrantDto>> {
    let rows: Vec<(String, String, String, String, Option<String>, String)> = match (resource_type, resource_id) {
        (Some(rt), Some(rid)) => {
            sqlx::query_as(
                "SELECT id, resource_type, resource_id, subject_type, subject_id, created_at
                 FROM cowork_share_grants WHERE resource_type = ? AND resource_id = ?
                 ORDER BY created_at DESC",
            )
            .bind(rt)
            .bind(rid)
            .fetch_all(db.pool())
            .await?
        }
        _ => {
            sqlx::query_as(
                "SELECT id, resource_type, resource_id, subject_type, subject_id, created_at
                 FROM cowork_share_grants ORDER BY created_at DESC LIMIT 100",
            )
            .fetch_all(db.pool())
            .await?
        }
    };

    Ok(rows
        .into_iter()
        .map(|r| ShareGrantDto {
            id: r.0,
            resource_type: r.1,
            resource_id: r.2,
            subject_type: r.3,
            subject_id: r.4,
            created_at: r.5,
        })
        .collect())
}

pub async fn create_share(db: &DbPool, req: CreateShareReq) -> Result<ShareGrantDto> {
    if !matches!(req.subject_type.as_str(), "everyone" | "user" | "group") {
        return Err(anyhow!("subjectType must be everyone, user, or group"));
    }
    let id = Uuid::now_v7().to_string();
    let now = Utc::now().to_rfc3339();
    let subj_id = if req.subject_type == "everyone" {
        None
    } else {
        req.subject_id
    };

    sqlx::query(
        "INSERT INTO cowork_share_grants (id, resource_type, resource_id, subject_type, subject_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&req.resource_type)
    .bind(&req.resource_id)
    .bind(&req.subject_type)
    .bind(&subj_id)
    .bind(&now)
    .execute(db.pool())
    .await?;

    Ok(ShareGrantDto {
        id,
        resource_type: req.resource_type,
        resource_id: req.resource_id,
        subject_type: req.subject_type,
        subject_id: subj_id,
        created_at: now,
    })
}

pub async fn delete_share(db: &DbPool, id: &str) -> Result<()> {
    sqlx::query("DELETE FROM cowork_share_grants WHERE id = ?")
        .bind(id)
        .execute(db.pool())
        .await?;
    Ok(())
}
