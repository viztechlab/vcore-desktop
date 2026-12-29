use anyhow::{anyhow, Result};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use uuid::Uuid;
use vcore_core::crypto::{open, seal};
use vcore_db::DbPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialDto {
    pub id: String,
    pub code: String,
    pub fields: Vec<String>,
    pub allowed_hosts: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertCredentialReq {
    pub code: String,
    pub data: HashMap<String, String>,
    #[serde(default)]
    pub allowed_hosts: Vec<String>,
}

pub async fn list_credentials(db: &DbPool, user_id: &str) -> Result<Vec<CredentialDto>> {
    let rows: Vec<(String, String, String, String, String, String)> = sqlx::query_as(
        "SELECT id, code, field_schema_json, allowed_hosts_json, created_at, updated_at
         FROM cowork_credentials WHERE user_id = ? ORDER BY code ASC",
    )
    .bind(user_id)
    .fetch_all(db.pool())
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| CredentialDto {
            id: r.0,
            code: r.1,
            fields: serde_json::from_str(&r.2).unwrap_or_default(),
            allowed_hosts: serde_json::from_str(&r.3).unwrap_or_default(),
            created_at: r.4,
            updated_at: r.5,
        })
        .collect())
}

pub async fn upsert_credential(
    db: &DbPool,
    key: &[u8; 32],
    user_id: &str,
    req: UpsertCredentialReq,
) -> Result<CredentialDto> {
    let code = req.code.trim().to_lowercase();
    if code.is_empty() {
        return Err(anyhow!("credential code is required"));
    }
    let fields: Vec<String> = req.data.keys().cloned().collect();
    let sealed = seal(key, serde_json::to_string(&req.data)?.as_bytes())?;
    let schema_json = serde_json::to_string(&fields)?;
    let hosts_json = serde_json::to_string(&req.allowed_hosts)?;
    let id = Uuid::now_v7().to_string();
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO cowork_credentials
         (id, user_id, code, credential_data_encrypted, field_schema_json, allowed_hosts_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, code) DO UPDATE SET
           credential_data_encrypted = excluded.credential_data_encrypted,
           field_schema_json = excluded.field_schema_json,
           allowed_hosts_json = excluded.allowed_hosts_json,
           updated_at = excluded.updated_at",
    )
    .bind(&id)
    .bind(user_id)
    .bind(&code)
    .bind(&sealed)
    .bind(&schema_json)
    .bind(&hosts_json)
    .bind(&now)
    .bind(&now)
    .execute(db.pool())
    .await?;

    let saved = list_credentials(db, user_id)
        .await?
        .into_iter()
        .find(|c| c.code == code)
        .ok_or_else(|| anyhow!("failed to read saved credential"))?;
    Ok(saved)
}

pub async fn delete_credential(db: &DbPool, user_id: &str, id: &str) -> Result<()> {
    sqlx::query("DELETE FROM cowork_credentials WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user_id)
        .execute(db.pool())
        .await?;
    Ok(())
}

pub fn host_matches(allowed: &[String], target_host: &str) -> bool {
    if allowed.is_empty() {
        return false;
    }
    let host = target_host.trim().to_lowercase();
    allowed.iter().any(|pattern| {
        let p = pattern.trim().to_lowercase();
        p == "*" || p == host || (p.starts_with("*.") && host.ends_with(&p[1..]))
    })
}

/// Resolves `{cred.<code>.<field>}` placeholders ONLY if `target_host` is pinned in `allowed_hosts`.
pub async fn resolve_placeholders(
    db: &DbPool,
    key: &[u8; 32],
    user_id: &str,
    input: &str,
    target_host: &str,
) -> Result<(String, Vec<String>)> {
    if !input.contains("{cred.") {
        return Ok((input.to_string(), Vec::new()));
    }
    let rows: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT code, credential_data_encrypted, allowed_hosts_json FROM cowork_credentials WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_all(db.pool())
    .await?;

    let mut out = input.to_string();
    let mut secrets = Vec::new();

    for (code, enc, hosts_str) in rows {
        let prefix = format!("{{cred.{code}.");
        if !out.contains(&prefix) {
            continue;
        }
        let allowed: Vec<String> = serde_json::from_str(&hosts_str).unwrap_or_default();
        if !host_matches(&allowed, target_host) {
            return Err(anyhow!(
                "credential '{code}' is not permitted for host '{target_host}'"
            ));
        }
        let plain = open(key, &enc)?;
        let map: HashMap<String, String> = serde_json::from_slice(&plain)?;
        for (field, val) in map {
            let pat = format!("{{cred.{code}.{field}}}");
            if out.contains(&pat) {
                out = out.replace(&pat, &val);
                secrets.push(val);
            }
        }
    }

    Ok((out, secrets))
}

pub fn redact_secrets(output: &str, secrets: &[String]) -> String {
    let mut scrubbed = output.to_string();
    for s in secrets {
        if s.len() >= 4 {
            scrubbed = scrubbed.replace(s, "[REDACTED]");
        }
    }
    scrubbed
}

#[cfg(test)]
mod tests {
    use super::*;
    use vcore_core::crypto::derive_key;

    #[tokio::test]
    async fn vault_enforces_host_pinning_and_redacts_secrets() {
        let db = DbPool::open_in_memory().await.unwrap();
        let (owner_id,): (String,) = sqlx::query_as("SELECT id FROM users LIMIT 1")
            .fetch_one(db.pool())
            .await
            .unwrap();
        let key = derive_key(b"vault-test");
        let mut data = HashMap::new();
        data.insert("token".into(), "ghp_secret_xyz123".into());

        upsert_credential(
            &db,
            &key,
            &owner_id,
            UpsertCredentialReq {
                code: "github".into(),
                data,
                allowed_hosts: vec!["api.github.com".into()],
            },
        )
        .await
        .unwrap();

        assert!(
            resolve_placeholders(&db, &key, &owner_id, "Bearer {cred.github.token}", "evil.example.com")
                .await
                .is_err()
        );
        let (resolved, secrets) =
            resolve_placeholders(&db, &key, &owner_id, "Bearer {cred.github.token}", "api.github.com")
                .await
                .unwrap();
        assert_eq!(resolved, "Bearer ghp_secret_xyz123");
        assert_eq!(redact_secrets("echo ghp_secret_xyz123", &secrets), "echo [REDACTED]");
    }
}
