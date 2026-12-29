use anyhow::{anyhow, Result};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;
use vcore_db::DbPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AvatarDto {
    pub id: String,
    pub owner_id: Option<String>,
    pub name: String,
    pub palette_json: Value,
    pub art_version: i64,
    pub is_builtin: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateAvatarReq {
    pub name: String,
    pub palette_json: Value,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAvatarReq {
    pub name: Option<String>,
    pub palette_json: Option<Value>,
}

fn builtin_v3_presets() -> Vec<(&'static str, Value)> {
    vec![
        (
            "Architect",
            json!({
                "artVersion": "v3", "bodyFamily": "male", "gender": "male", "build": "normal",
                "skin": "#e8be9e", "hair": "#2a2c33", "outfit": "#2c2f36", "pantsColor": "#1d1f24",
                "bootsColor": "#141518", "outline": "#0f1014", "bg": "#1a1b1e", "shadow": "#101113",
                "highlight": "#4a4f5a", "accent": "#e3e3e6", "eyeColor": "#2c3440",
                "hairStyle": "undercut", "outfitTop": "jacket", "pants": "slim", "boots": "sneakers",
                "belt": "belt", "v3Parts": { "version": 1 }
            }),
        ),
        (
            "Designer",
            json!({
                "artVersion": "v3", "bodyFamily": "female", "gender": "female", "build": "slim",
                "skin": "#f0c9ad", "hair": "#4b2e26", "outfit": "#e3e3e6", "pantsColor": "#282a2e",
                "bootsColor": "#18191c", "outline": "#121316", "bg": "#1a1b1e", "shadow": "#101113",
                "highlight": "#ffffff", "accent": "#9aa0a6", "eyeColor": "#33423b",
                "hairStyle": "bob", "outfitTop": "sweater", "pants": "slim", "boots": "boots",
                "belt": "none", "v3Parts": { "version": 1 }
            }),
        ),
        (
            "Core Bot",
            json!({
                "artVersion": "v3", "bodyFamily": "robot", "gender": "male", "build": "normal",
                "skin": "#c5c9d1", "hair": "#8b919d", "outfit": "#383b42", "pantsColor": "#282a2e",
                "bootsColor": "#18191c", "outline": "#0f1014", "bg": "#1a1b1e", "shadow": "#101113",
                "highlight": "#e3e3e6", "accent": "#81c995", "eyeColor": "#81c995",
                "hairStyle": "default", "outfitTop": "default", "pants": "default", "boots": "default",
                "belt": "none", "v3Parts": { "version": 1 }
            }),
        ),
        (
            "Engineer",
            json!({
                "artVersion": "v3", "bodyFamily": "male", "gender": "male", "build": "broad",
                "skin": "#d9a986", "hair": "#1f2024", "outfit": "#34373e", "pantsColor": "#202227",
                "bootsColor": "#141518", "outline": "#0f1014", "bg": "#1a1b1e", "shadow": "#101113",
                "highlight": "#525660", "accent": "#fdd663", "eyeColor": "#2c241e",
                "hairStyle": "short", "outfitTop": "hoodie", "pants": "cargo", "boots": "heavy_boots",
                "belt": "none", "v3Parts": { "version": 1 }
            }),
        ),
        (
            "Strategist",
            json!({
                "artVersion": "v3", "bodyFamily": "female", "gender": "female", "build": "normal",
                "skin": "#c88d68", "hair": "#18191c", "outfit": "#23252a", "pantsColor": "#1a1b1e",
                "bootsColor": "#111214", "outline": "#0c0d0f", "bg": "#1a1b1e", "shadow": "#101113",
                "highlight": "#4a4d57", "accent": "#e8eaed", "eyeColor": "#2a201b",
                "hairStyle": "ponytail", "outfitTop": "suit", "pants": "suit", "boots": "dress_shoes",
                "belt": "belt", "v3Parts": { "version": 1 }
            }),
        ),
        (
            "Cyber Droid",
            json!({
                "artVersion": "v3", "bodyFamily": "robot", "gender": "female", "build": "slim",
                "skin": "#e3e3e6", "hair": "#9aa0a6", "outfit": "#25272c", "pantsColor": "#1d1f23",
                "bootsColor": "#141518", "outline": "#0f1014", "bg": "#1a1b1e", "shadow": "#101113",
                "highlight": "#ffffff", "accent": "#8ab4f8", "eyeColor": "#8ab4f8",
                "hairStyle": "default", "outfitTop": "default", "pants": "default", "boots": "default",
                "belt": "none", "v3Parts": { "version": 1 }
            }),
        ),
    ]
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OfficialAvatarSeed {
    assistant_code: String,
    name: String,
    palette: Value,
}

fn official_avatar_seeds() -> &'static [OfficialAvatarSeed] {
    static CATALOG: std::sync::OnceLock<Vec<OfficialAvatarSeed>> = std::sync::OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("official-avatars.json")).expect("official avatars")
    })
}

pub async fn ensure_default_v3_avatars(db: &DbPool) -> Result<()> {
    let now = Utc::now().to_rfc3339();

    // Seed the 24 official scene avatars exported from DPCORE (owner_id = NULL -> non-deletable presets).
    for item in official_avatar_seeds() {
        let id = Uuid::now_v7().to_string();
        sqlx::query(
            "INSERT INTO agent_avatars (id, owner_id, name, palette_json, art_version, created_at)
             VALUES (?, NULL, ?, ?, 3, ?)
             ON CONFLICT(name) WHERE owner_id IS NULL DO NOTHING",
        )
        .bind(id)
        .bind(&item.name)
        .bind(item.palette.to_string())
        .bind(&now)
        .execute(db.pool())
        .await?;
    }

    // Also keep the 6 generic built-in presets available.
    for (name, palette) in builtin_v3_presets() {
        let id = Uuid::now_v7().to_string();
        sqlx::query(
            "INSERT INTO agent_avatars (id, owner_id, name, palette_json, art_version, created_at)
             VALUES (?, NULL, ?, ?, 3, ?)
             ON CONFLICT(name) WHERE owner_id IS NULL DO NOTHING",
        )
        .bind(id)
        .bind(name)
        .bind(palette.to_string())
        .bind(&now)
        .execute(db.pool())
        .await?;
    }

    // Attach each official assistant to its exact matching DPCORE scene avatar
    // when unset or still pointing at a generic fallback preset.
    for item in official_avatar_seeds() {
        let _ = sqlx::query(
            "UPDATE cowork_assistants
             SET agent_avatar_id = (SELECT id FROM agent_avatars WHERE owner_id IS NULL AND name = ? LIMIT 1)
             WHERE code = ? AND is_official = 1
               AND (
                   agent_avatar_id IS NULL
                   OR agent_avatar_id IN (
                       SELECT id FROM agent_avatars
                       WHERE owner_id IS NULL
                         AND name IN ('Architect', 'Designer', 'Core Bot', 'Engineer', 'Strategist', 'Cyber Droid')
                   )
               )",
        )
        .bind(&item.name)
        .bind(&item.assistant_code)
        .execute(db.pool())
        .await;
    }
    Ok(())
}

pub async fn list_avatars(db: &DbPool) -> Result<Vec<AvatarDto>> {
    ensure_default_v3_avatars(db).await?;
    let rows: Vec<(String, Option<String>, String, String, i64, String)> = sqlx::query_as(
        "SELECT id, owner_id, name, palette_json, art_version, created_at
         FROM agent_avatars
         WHERE art_version = 3
         ORDER BY owner_id IS NOT NULL ASC, created_at ASC",
    )
    .fetch_all(db.pool())
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| AvatarDto {
            id: r.0,
            is_builtin: r.1.is_none(),
            owner_id: r.1,
            name: r.2,
            palette_json: serde_json::from_str(&r.3).unwrap_or_else(|_| json!({})),
            art_version: r.4,
            created_at: r.5,
        })
        .collect())
}

pub async fn create_avatar(
    db: &DbPool,
    owner_id: &str,
    req: CreateAvatarReq,
) -> Result<AvatarDto> {
    let name = req.name.trim();
    if name.is_empty() {
        return Err(anyhow!("avatar name is required"));
    }
    let mut palette = req.palette_json;
    if let Some(obj) = palette.as_object_mut() {
        obj.insert("artVersion".into(), json!("v3"));
        obj.insert("v3Parts".into(), json!({ "version": 1 }));
    }
    let id = Uuid::now_v7().to_string();
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO agent_avatars (id, owner_id, name, palette_json, art_version, created_at)
         VALUES (?, ?, ?, ?, 3, ?)",
    )
    .bind(&id)
    .bind(owner_id)
    .bind(name)
    .bind(palette.to_string())
    .bind(&now)
    .execute(db.pool())
    .await?;

    Ok(AvatarDto {
        id,
        owner_id: Some(owner_id.to_string()),
        name: name.to_string(),
        palette_json: palette,
        art_version: 3,
        is_builtin: false,
        created_at: now,
    })
}

pub async fn update_avatar(db: &DbPool, id: &str, req: UpdateAvatarReq) -> Result<AvatarDto> {
    let row: Option<(Option<String>, String, String, i64, String)> = sqlx::query_as(
        "SELECT owner_id, name, palette_json, art_version, created_at FROM agent_avatars WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(db.pool())
    .await?;
    let Some((owner_id, old_name, old_pal, _ver, created_at)) = row else {
        return Err(anyhow!("avatar not found"));
    };
    // Built-in presets are LOCKED: they are shared reference looks, never
    // editable. Duplicate one into a custom avatar to customize it.
    if owner_id.is_none() {
        return Err(anyhow!(
            "Built-in presets are locked and cannot be modified. Duplicate it into a custom avatar instead."
        ));
    }
    let name = req.name.unwrap_or(old_name);
    let mut palette = req
        .palette_json
        .unwrap_or_else(|| serde_json::from_str(&old_pal).unwrap_or_else(|_| json!({})));
    if let Some(obj) = palette.as_object_mut() {
        obj.insert("artVersion".into(), json!("v3"));
        obj.insert("v3Parts".into(), json!({ "version": 1 }));
    }
    sqlx::query("UPDATE agent_avatars SET name = ?, palette_json = ?, art_version = 3 WHERE id = ?")
        .bind(&name)
        .bind(palette.to_string())
        .bind(id)
        .execute(db.pool())
        .await?;

    Ok(AvatarDto {
        id: id.to_string(),
        is_builtin: owner_id.is_none(),
        owner_id,
        name,
        palette_json: palette,
        art_version: 3,
        created_at,
    })
}

pub async fn delete_avatar(db: &DbPool, id: &str) -> Result<()> {
    sqlx::query("DELETE FROM agent_avatars WHERE id = ? AND owner_id IS NOT NULL")
        .bind(id)
        .execute(db.pool())
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn avatars_v3_seed_and_crud() {
        let db = DbPool::open_in_memory().await.unwrap();
        let list = list_avatars(&db).await.unwrap();
        // 24 official scene avatars + 6 generic built-in presets.
        assert_eq!(list.len(), 24 + 6);
        assert!(list.iter().all(|a| a.art_version == 3));

        let (owner_id,): (String,) = sqlx::query_as("SELECT id FROM users LIMIT 1")
            .fetch_one(db.pool())
            .await
            .unwrap();
        let created = create_avatar(
            &db,
            &owner_id,
            CreateAvatarReq {
                name: "Custom V3".into(),
                palette_json: json!({ "skin": "#f0c9ad", "bodyFamily": "female" }),
            },
        )
        .await
        .unwrap();
        assert_eq!(created.art_version, 3);
        assert_eq!(created.palette_json["artVersion"], "v3");
        delete_avatar(&db, &created.id).await.unwrap();

        // Built-in presets are locked: update is refused and delete is a no-op.
        let preset = list.iter().find(|a| a.is_builtin).unwrap();
        let err = update_avatar(
            &db,
            &preset.id,
            UpdateAvatarReq {
                name: Some("hacked".into()),
                palette_json: None,
            },
        )
        .await
        .unwrap_err();
        assert!(err.to_string().contains("locked"), "unexpected error: {err}");
        delete_avatar(&db, &preset.id).await.unwrap();
        let after = list_avatars(&db).await.unwrap();
        assert_eq!(after.len(), 24 + 6);
        let untouched = after.iter().find(|a| a.id == preset.id).unwrap();
        assert_eq!(untouched.name, preset.name);
        assert!(untouched.is_builtin);
    }
}
