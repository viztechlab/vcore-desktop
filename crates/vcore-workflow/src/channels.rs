use anyhow::{anyhow, Result};
use chrono::Utc;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use vcore_core::crypto::seal;
use vcore_db::DbPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelDto {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub webhook_token: String,
    pub pairing_enabled: bool,
    pub allow_tools: bool,
    pub is_active: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelContactDto {
    pub id: String,
    pub channel_id: String,
    pub external_user_id: String,
    pub display_name: Option<String>,
    pub pairing_code: Option<String>,
    pub is_authorized: bool,
    pub is_blocked: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateChannelReq {
    pub name: String,
    pub platform: String,
    pub secret_json: Option<String>,
    pub pairing_enabled: Option<bool>,
    pub allow_tools: Option<bool>,
}

fn random_webhook_token() -> String {
    let mut b = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut b);
    format!("vch_{}", hex::encode(b))
}

pub async fn list_channels(db: &DbPool) -> Result<Vec<ChannelDto>> {
    let rows: Vec<(String, String, String, String, i64, i64, i64, String)> = sqlx::query_as(
        "SELECT id, name, platform, webhook_token, pairing_enabled, allow_tools, is_active, created_at
         FROM cowork_channels ORDER BY created_at DESC",
    )
    .fetch_all(db.pool())
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| ChannelDto {
            id: r.0,
            name: r.1,
            platform: r.2,
            webhook_token: r.3,
            pairing_enabled: r.4 != 0,
            allow_tools: r.5 != 0,
            is_active: r.6 != 0,
            created_at: r.7,
        })
        .collect())
}

pub async fn create_channel(
    db: &DbPool,
    key: &[u8; 32],
    owner_id: &str,
    req: CreateChannelReq,
) -> Result<ChannelDto> {
    let name = req.name.trim();
    if name.is_empty() {
        return Err(anyhow!("channel name is required"));
    }
    let id = Uuid::now_v7().to_string();
    let now = Utc::now().to_rfc3339();
    let token = random_webhook_token();
    let secret_raw = req.secret_json.unwrap_or_else(|| "{}".into());
    let secret_enc = seal(key, secret_raw.as_bytes())?;
    let pairing = req.pairing_enabled.unwrap_or(true);
    let allow_tools = req.allow_tools.unwrap_or(true);

    sqlx::query(
        "INSERT INTO cowork_channels
         (id, name, platform, webhook_token, secret_json_encrypted, pairing_enabled, allow_tools, is_active, created_by_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)",
    )
    .bind(&id)
    .bind(name)
    .bind(req.platform.trim().to_lowercase())
    .bind(&token)
    .bind(&secret_enc)
    .bind(if pairing { 1 } else { 0 })
    .bind(if allow_tools { 1 } else { 0 })
    .bind(owner_id)
    .bind(&now)
    .bind(&now)
    .execute(db.pool())
    .await?;

    Ok(ChannelDto {
        id,
        name: name.to_string(),
        platform: req.platform.trim().to_lowercase(),
        webhook_token: token,
        pairing_enabled: pairing,
        allow_tools,
        is_active: true,
        created_at: now,
    })
}

pub async fn delete_channel(db: &DbPool, id: &str) -> Result<()> {
    sqlx::query("DELETE FROM cowork_channels WHERE id = ?")
        .bind(id)
        .execute(db.pool())
        .await?;
    Ok(())
}

pub async fn list_contacts(db: &DbPool, channel_id: &str) -> Result<Vec<ChannelContactDto>> {
    let rows: Vec<(String, String, String, Option<String>, Option<String>, i64, i64)> =
        sqlx::query_as(
            "SELECT id, channel_id, external_user_id, display_name, pairing_code, is_authorized, is_blocked
             FROM cowork_channel_contacts WHERE channel_id = ? ORDER BY created_at DESC",
        )
        .bind(channel_id)
        .fetch_all(db.pool())
        .await?;

    Ok(rows
        .into_iter()
        .map(|r| ChannelContactDto {
            id: r.0,
            channel_id: r.1,
            external_user_id: r.2,
            display_name: r.3,
            pairing_code: r.4,
            is_authorized: r.5 != 0,
            is_blocked: r.6 != 0,
        })
        .collect())
}

pub async fn create_pairing_code(
    db: &DbPool,
    channel_id: &str,
    external_user_id: &str,
    display_name: Option<String>,
) -> Result<ChannelContactDto> {
    let id = Uuid::now_v7().to_string();
    let code = format!("{:06}", rand::thread_rng().next_u32() % 1_000_000);
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO cowork_channel_contacts
         (id, channel_id, external_user_id, display_name, pairing_code, is_authorized, is_blocked, created_at)
         VALUES (?, ?, ?, ?, ?, 0, 0, ?)
         ON CONFLICT(channel_id, external_user_id) DO UPDATE SET
           pairing_code = excluded.pairing_code, display_name = excluded.display_name",
    )
    .bind(&id)
    .bind(channel_id)
    .bind(external_user_id)
    .bind(&display_name)
    .bind(&code)
    .bind(&now)
    .execute(db.pool())
    .await?;

    Ok(ChannelContactDto {
        id,
        channel_id: channel_id.to_string(),
        external_user_id: external_user_id.to_string(),
        display_name,
        pairing_code: Some(code),
        is_authorized: false,
        is_blocked: false,
    })
}

pub async fn approve_pairing(db: &DbPool, contact_id: &str) -> Result<()> {
    sqlx::query("UPDATE cowork_channel_contacts SET is_authorized = 1 WHERE id = ?")
        .bind(contact_id)
        .execute(db.pool())
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use vcore_core::crypto::derive_key;

    #[tokio::test]
    async fn skills_scheduler_artifacts_and_channels_crud() {
        let db = DbPool::open_in_memory().await.unwrap();
        let (owner_id,): (String,) = sqlx::query_as("SELECT id FROM users LIMIT 1")
            .fetch_one(db.pool())
            .await
            .unwrap();

        let skills = crate::skills::list_skills(&db).await.unwrap();
        assert_eq!(skills.len(), crate::skills_builtin::OFFICIAL_SKILLS.len());
        for pack in crate::skills_builtin::OFFICIAL_SKILLS {
            let row = skills
                .iter()
                .find(|s| s.name == pack.name)
                .unwrap_or_else(|| panic!("missing official skill {}", pack.name));
            assert_eq!(row.source, "BUILTIN");
            assert!(!row.description.trim().is_empty() && row.description.trim() != ">-");
        }

        let tid = Uuid::now_v7().to_string();
        let now = Utc::now().to_rfc3339();
        sqlx::query("INSERT INTO cowork_threads (id, type, title, owner_id, created_at, updated_at) VALUES (?, 'ai', 'T1', ?, ?, ?)")
            .bind(&tid)
            .bind(&owner_id)
            .bind(&now)
            .bind(&now)
            .execute(db.pool())
            .await
            .unwrap();

        let st = crate::scheduler::create_scheduled_task(
            &db,
            &owner_id,
            crate::scheduler::CreateScheduledTaskReq {
                thread_id: tid,
                name: "Daily Digest".into(),
                cron_expression: "0 9 * * *".into(),
                timezone: Some("UTC".into()),
                prompt: "Summarize workspace status".into(),
            },
        )
        .await
        .unwrap();
        assert!(st.is_active);

        let data_dir = std::env::temp_dir().join(format!("vcore-art-{}", Uuid::now_v7()));
        let art = crate::artifacts::create_artifact(
            &db,
            &data_dir,
            &owner_id,
            crate::artifacts::CreateArtifactReq {
                title: "Status Page".into(),
                alias: Some("status-demo".into()),
                description: None,
                kind: Some("html".into()),
                html_content: None,
            },
        )
        .await
        .unwrap();
        let rel = crate::artifacts::release_artifact(&db, &art.id).await.unwrap();
        assert!(rel.public_enabled);
        let (t, html) = crate::artifacts::resolve_artifact_by_alias(&db, &data_dir, "status-demo")
            .await
            .unwrap();
        assert_eq!(t, "Status Page");
        assert!(html.contains("Status Page"));
        let _ = std::fs::remove_dir_all(data_dir);

        let key = derive_key(b"chan-key");
        let ch = create_channel(
            &db,
            &key,
            &owner_id,
            CreateChannelReq {
                name: "Ops Telegram".into(),
                platform: "telegram".into(),
                secret_json: None,
                pairing_enabled: Some(true),
                allow_tools: Some(true),
            },
        )
        .await
        .unwrap();
        assert!(ch.webhook_token.starts_with("vch_"));
    }
}
