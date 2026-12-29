use anyhow::{anyhow, Context, Result};
use chrono::Utc;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

use uuid::Uuid;
use vcore_core::crypto::{open, seal};
use vcore_db::DbPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWorkspaceDto {
    pub id: String,
    pub owner_id: String,
    pub name: String,
    pub transport: String,
    pub base_url: Option<String>,
    pub has_token: bool,
    pub ssh_host: Option<String>,
    pub ssh_port: Option<i64>,
    pub ssh_username: Option<String>,
    pub ssh_auth_mode: String,
    pub has_ssh_auth: bool,
    pub ssh_host_key: Option<String>,
    pub agent_capabilities: Value,
    pub last_seen_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRemoteWorkspace {
    pub name: String,
    #[serde(default = "default_transport")]
    pub transport: String,
    pub base_url: Option<String>,
    pub token: Option<String>,
    pub ssh_host: Option<String>,
    pub ssh_port: Option<i64>,
    pub ssh_username: Option<String>,
    pub ssh_auth_mode: Option<String>,
    pub ssh_auth: Option<String>,
    pub ssh_host_key: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRemoteWorkspace {
    pub name: Option<String>,
    pub transport: Option<String>,
    pub base_url: Option<String>,
    pub token: Option<String>,
    pub ssh_host: Option<String>,
    pub ssh_port: Option<i64>,
    pub ssh_username: Option<String>,
    pub ssh_auth_mode: Option<String>,
    pub ssh_auth: Option<String>,
    pub ssh_host_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteProbeResult {
    pub ok: bool,
    pub transport: String,
    pub latency_ms: u64,
    pub banner: Option<String>,
    pub capabilities: Value,
    pub error: Option<String>,
    #[serde(default)]
    pub tls_fingerprint: Option<String>,
}

fn default_transport() -> String {
    "exe".into()
}

pub fn normalize_ssh_auth_mode(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("password") => "password",
        _ => "key",
    }
}

fn random_token() -> String {
    let mut bytes = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut bytes);
    format!("vcw_{}", hex::encode(bytes))
}

#[derive(sqlx::FromRow)]
struct RemoteRow {
    id: String,
    owner_id: String,
    name: String,
    transport: String,
    base_url: Option<String>,
    token_encrypted: Option<String>,
    ssh_host: Option<String>,
    ssh_port: Option<i64>,
    ssh_username: Option<String>,
    ssh_auth_mode: String,
    ssh_auth_encrypted: Option<String>,
    ssh_host_key: Option<String>,
    agent_capabilities_json: Option<String>,
    last_seen_at: Option<String>,
    created_at: String,
    updated_at: String,
}

impl RemoteRow {
    fn into_dto(self) -> RemoteWorkspaceDto {
        let caps = self
            .agent_capabilities_json
            .as_deref()
            .and_then(|s| serde_json::from_str::<Value>(s).ok())
            .unwrap_or_else(|| json!({}));
        RemoteWorkspaceDto {
            id: self.id,
            owner_id: self.owner_id,
            name: self.name,
            transport: self.transport,
            base_url: self.base_url,
            has_token: self.token_encrypted.as_deref().is_some_and(|s| !s.is_empty()),
            ssh_host: self.ssh_host,
            ssh_port: self.ssh_port,
            ssh_username: self.ssh_username,
            ssh_auth_mode: normalize_ssh_auth_mode(Some(&self.ssh_auth_mode)).to_string(),
            has_ssh_auth: self.ssh_auth_encrypted.as_deref().is_some_and(|s| !s.is_empty()),
            ssh_host_key: self.ssh_host_key,
            agent_capabilities: caps,
            last_seen_at: self.last_seen_at,
            created_at: self.created_at,
            updated_at: self.updated_at,
        }
    }
}

pub async fn list_workspaces(db: &DbPool) -> Result<Vec<RemoteWorkspaceDto>> {
    let rows = sqlx::query_as::<_, RemoteRow>(
        "SELECT id, owner_id, name, transport, base_url, token_encrypted, ssh_host, ssh_port,
         ssh_username, ssh_auth_mode, ssh_auth_encrypted, ssh_host_key, agent_capabilities_json, last_seen_at,
         created_at, updated_at
         FROM cowork_remote_workspaces ORDER BY created_at DESC",
    )
    .fetch_all(db.pool())
    .await?;
    Ok(rows.into_iter().map(RemoteRow::into_dto).collect())
}

pub async fn get_workspace(db: &DbPool, id: &str) -> Result<RemoteWorkspaceDto> {
    let row = sqlx::query_as::<_, RemoteRow>(
        "SELECT id, owner_id, name, transport, base_url, token_encrypted, ssh_host, ssh_port,
         ssh_username, ssh_auth_mode, ssh_auth_encrypted, ssh_host_key, agent_capabilities_json, last_seen_at,
         created_at, updated_at
         FROM cowork_remote_workspaces WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(db.pool())
    .await?
    .ok_or_else(|| anyhow!("remote workspace not found"))?;
    Ok(row.into_dto())
}

pub async fn create_workspace(
    db: &DbPool,
    key: &[u8; 32],
    owner_id: &str,
    input: CreateRemoteWorkspace,
) -> Result<(RemoteWorkspaceDto, String)> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(anyhow!("remote workspace name is required"));
    }
    let id = Uuid::now_v7().to_string();
    let now = Utc::now().to_rfc3339();
    let plain_token = input
        .token
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(random_token);
    let token_enc = seal(key, plain_token.as_bytes())?;
    let ssh_auth_mode = normalize_ssh_auth_mode(input.ssh_auth_mode.as_deref());
    let ssh_enc = if ssh_auth_mode == "password" {
        let secret = input.ssh_auth.filter(|s| !s.is_empty());
        if input.transport == "ssh" && secret.is_none() {
            return Err(anyhow!("SSH password is required when using password authentication"));
        }
        match secret {
            Some(pass) => Some(seal(key, pass.as_bytes())?),
            None => None,
        }
    } else {
        match input.ssh_auth.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(key_path) => Some(seal(key, key_path.as_bytes())?),
            None => None,
        }
    };

    sqlx::query(
        "INSERT INTO cowork_remote_workspaces
         (id, owner_id, name, transport, base_url, token_encrypted, ssh_host, ssh_port,
          ssh_username, ssh_auth_mode, ssh_auth_encrypted, ssh_host_key, agent_capabilities_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(owner_id)
    .bind(name)
    .bind(&input.transport)
    .bind(input.base_url.as_deref().map(str::trim))
    .bind(&token_enc)
    .bind(input.ssh_host.as_deref().map(str::trim))
    .bind(input.ssh_port.or(Some(22)))
    .bind(input.ssh_username.as_deref().map(str::trim))
    .bind(ssh_auth_mode)
    .bind(&ssh_enc)
    .bind(input.ssh_host_key.as_deref().map(str::trim))
    .bind(r#"{"terminal":true,"browser":true,"fs":true}"#)
    .bind(&now)
    .bind(&now)
    .execute(db.pool())
    .await?;

    Ok((get_workspace(db, &id).await?, plain_token))
}

pub async fn update_workspace(
    db: &DbPool,
    key: &[u8; 32],
    id: &str,
    input: UpdateRemoteWorkspace,
) -> Result<RemoteWorkspaceDto> {
    let existing = sqlx::query_as::<_, RemoteRow>(
        "SELECT id, owner_id, name, transport, base_url, token_encrypted, ssh_host, ssh_port,
         ssh_username, ssh_auth_mode, ssh_auth_encrypted, ssh_host_key, agent_capabilities_json, last_seen_at,
         created_at, updated_at
         FROM cowork_remote_workspaces WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(db.pool())
    .await?
    .ok_or_else(|| anyhow!("remote workspace not found"))?;

    let token_enc = match input.token {
        Some(t) if !t.trim().is_empty() => Some(seal(key, t.trim().as_bytes())?),
        _ => existing.token_encrypted,
    };
    let next_transport = input.transport.unwrap_or(existing.transport);
    let prev_mode = normalize_ssh_auth_mode(Some(&existing.ssh_auth_mode));
    let next_mode = match input.ssh_auth_mode.as_deref() {
        Some(m) => normalize_ssh_auth_mode(Some(m)),
        None => prev_mode,
    };
    let mode_changed = next_mode != prev_mode;
    let ssh_enc = if next_mode == "password" {
        match input.ssh_auth {
            Some(pass) if !pass.is_empty() => Some(seal(key, pass.as_bytes())?),
            _ if mode_changed => {
                if next_transport == "ssh" {
                    return Err(anyhow!(
                        "SSH password is required when switching to password authentication"
                    ));
                }
                None
            }
            _ => existing.ssh_auth_encrypted,
        }
    } else {
        match input.ssh_auth {
            Some(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(seal(key, trimmed.as_bytes())?)
                }
            }
            None if mode_changed => None,
            None => existing.ssh_auth_encrypted,
        }
    };
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "UPDATE cowork_remote_workspaces
         SET name = ?, transport = ?, base_url = ?, token_encrypted = ?,
             ssh_host = ?, ssh_port = ?, ssh_username = ?, ssh_auth_mode = ?, ssh_auth_encrypted = ?,
             ssh_host_key = ?, updated_at = ?
         WHERE id = ?",
    )
    .bind(input.name.unwrap_or(existing.name))
    .bind(next_transport)
    .bind(input.base_url.or(existing.base_url))
    .bind(token_enc)
    .bind(input.ssh_host.or(existing.ssh_host))
    .bind(input.ssh_port.or(existing.ssh_port))
    .bind(input.ssh_username.or(existing.ssh_username))
    .bind(next_mode)
    .bind(ssh_enc)
    .bind(input.ssh_host_key.or(existing.ssh_host_key))
    .bind(&now)
    .bind(id)
    .execute(db.pool())
    .await?;

    get_workspace(db, id).await
}

pub async fn delete_workspace(db: &DbPool, id: &str) -> Result<()> {
    sqlx::query("DELETE FROM cowork_remote_workspaces WHERE id = ?")
        .bind(id)
        .execute(db.pool())
        .await?;
    Ok(())
}

pub async fn regenerate_token(db: &DbPool, key: &[u8; 32], id: &str) -> Result<String> {
    let token = random_token();
    let sealed = seal(key, token.as_bytes())?;
    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE cowork_remote_workspaces SET token_encrypted = ?, updated_at = ? WHERE id = ?")
        .bind(&sealed)
        .bind(&now)
        .bind(id)
        .execute(db.pool())
        .await?;
    Ok(token)
}

pub async fn trust_host_key(db: &DbPool, id: &str, host_key: &str) -> Result<RemoteWorkspaceDto> {
    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE cowork_remote_workspaces SET ssh_host_key = ?, updated_at = ? WHERE id = ?")
        .bind(host_key.trim())
        .bind(&now)
        .bind(id)
        .execute(db.pool())
        .await?;
    get_workspace(db, id).await
}

pub async fn resolve_decrypted_token(db: &DbPool, key: &[u8; 32], id: &str) -> Result<Option<String>> {
    let row: Option<(Option<String>,)> =
        sqlx::query_as("SELECT token_encrypted FROM cowork_remote_workspaces WHERE id = ?")
            .bind(id)
            .fetch_optional(db.pool())
            .await?;
    let Some((Some(sealed),)) = row else {
        return Ok(None);
    };
    let bytes = open(key, &sealed)?;
    Ok(Some(String::from_utf8(bytes)?))
}

pub async fn resolve_decrypted_ssh_auth(db: &DbPool, key: &[u8; 32], id: &str) -> Result<Option<String>> {
    let row: Option<(Option<String>,)> =
        sqlx::query_as("SELECT ssh_auth_encrypted FROM cowork_remote_workspaces WHERE id = ?")
            .bind(id)
            .fetch_optional(db.pool())
            .await?;
    let Some((Some(sealed),)) = row else {
        return Ok(None);
    };
    let bytes = open(key, &sealed)?;
    Ok(Some(String::from_utf8(bytes)?))
}

pub async fn probe_remote(db: &DbPool, key: &[u8; 32], id: &str) -> Result<RemoteProbeResult> {
    let ws = get_workspace(db, id).await?;
    let started = Instant::now();

    if ws.transport == "ssh" {
        let probe = crate::workspace::ssh(db, key, &ws, json!({"action":"probe"})).await;
        if let Ok(ref value) = probe {
            let mut caps = json!({"terminal":true,"files":true,"batch":true,"background":true,"httpFetch":true});
            if let Some(agent) = value.get("agent") {
                if agent.get("installed").and_then(Value::as_bool) == Some(true) {
                    caps["agentInstalled"] = json!(true);
                    caps["agentHealthy"] = json!(agent["healthy"]==true);
                    for name in ["browser","lsp","office"] {
                        caps[name]=agent["capabilities"][name].clone();
                    }
                    if let Some(version) = agent.get("version").and_then(Value::as_str) {
                        caps["agentVersion"] = json!(version);
                    }
                    if let Some(port) = agent.get("port").and_then(Value::as_u64) {
                        caps["agentPort"] = json!(port);
                    }
                } else {
                    caps["agentInstalled"] = json!(false);
                }
            }
            let now = Utc::now().to_rfc3339();
            let _ = sqlx::query(
                "UPDATE cowork_remote_workspaces SET last_seen_at = ?, agent_capabilities_json = ? WHERE id = ?",
            )
            .bind(&now)
            .bind(caps.to_string())
            .bind(id)
            .execute(db.pool())
            .await;
            return Ok(RemoteProbeResult {
                ok: true,
                transport: "ssh".into(),
                latency_ms: started.elapsed().as_millis() as u64,
                banner: Some(
                    caps.get("agentVersion")
                        .and_then(Value::as_str)
                        .map(|v| format!("OpenSSH + Python 3 · Agent v{v}"))
                        .unwrap_or_else(|| "OpenSSH + Python 3".into()),
                ),
                capabilities: caps,
                error: None,
                tls_fingerprint: None,
            });
        }
        return Ok(RemoteProbeResult {
            ok: false,
            transport: "ssh".into(),
            latency_ms: started.elapsed().as_millis() as u64,
            banner: None,
            capabilities: json!({}),
            error: probe.err().map(|e| e.to_string()),
            tls_fingerprint: None,
        });
    }

    // Desktop `vcore-workspace` HTTP/HTTPS agent transport
    let base_url = ws
        .base_url
        .clone()
        .ok_or_else(|| anyhow!("base_url is missing"))?;
    let parsed = reqwest::Url::parse(&base_url)?;
    anyhow::ensure!(
        parsed.scheme() == "https" || matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")),
        "Use HTTPS or a local tunnel"
    );
    let token = resolve_decrypted_token(db, key, id).await?.unwrap_or_default();
    let url = format!("{}/health", base_url.trim_end_matches('/'));
    let mut probe = send_probe(&ws, &url, &token).await;
    // Trust-on-first-use for the desktop agent's self-signed certificate: inspect the
    // presented certificate, pin it (like OpenSSH accept-new), then re-run the real
    // verification (hostname + chain) instead of surfacing an opaque reqwest error.
    if probe.is_err() && parsed.scheme() == "https" {
        if let Ok(der) = fetch_peer_cert(&base_url).await {
            let pinned = format!("tls:{}", hex::encode(&der));
            if ws.ssh_host_key.as_deref() != Some(pinned.as_str()) {
                trust_host_key(db, id, &pinned).await?;
                let refreshed = get_workspace(db, id).await?;
                probe = send_probe(&refreshed, &url, &token).await;
                let fingerprint = hex::encode(Sha256::digest(&der));
                return finish_probe(probe, started, db, id, Some(fingerprint)).await;
            }
        }
    }
    finish_probe(probe, started, db, id, None).await
}

#[cfg(test)]
fn has_pinned_tls(ws: &RemoteWorkspaceDto) -> bool {
    ws.ssh_host_key
        .as_deref()
        .is_some_and(|value| value.starts_with("tls:"))
}

/// Trust-on-first-use / rotated self-signed TLS pinning for `https://` EXE workspaces.
pub async fn refresh_tls_pin(
    db: &DbPool,
    ws: &RemoteWorkspaceDto,
) -> Result<Option<RemoteWorkspaceDto>> {
    if ws.transport != "exe" {
        return Ok(None);
    }
    let Some(base_url) = ws.base_url.as_deref() else {
        return Ok(None);
    };
    let Ok(parsed) = reqwest::Url::parse(base_url) else {
        return Ok(None);
    };
    if parsed.scheme() != "https" {
        return Ok(None);
    }
    let Ok(der) = fetch_peer_cert(base_url).await else {
        return Ok(None);
    };
    let pinned = format!("tls:{}", hex::encode(&der));
    if ws.ssh_host_key.as_deref() == Some(pinned.as_str()) {
        return Ok(None);
    }
    trust_host_key(db, &ws.id, &pinned).await?;
    Ok(Some(get_workspace(db, &ws.id).await?))
}

#[cfg(test)]
mod pin_tests {
    use super::*;

    #[test]
    fn detects_pinned_tls_host_key() {
        let mut ws = RemoteWorkspaceDto {
            id: "ws-1".into(),
            owner_id: "u-1".into(),
            name: "Box".into(),
            transport: "exe".into(),
            base_url: Some("https://192.168.64.190:8787".into()),
            has_token: true,
            ssh_host: None,
            ssh_port: None,
            ssh_username: None,
            ssh_auth_mode: "key".into(),
            has_ssh_auth: false,
            ssh_host_key: Some("tls:30820193".into()),
            agent_capabilities: json!({}),
            last_seen_at: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        assert!(has_pinned_tls(&ws));
        ws.ssh_host_key = Some("ssh-ed25519 AAAAC3Nza".into());
        assert!(!has_pinned_tls(&ws));
        ws.ssh_host_key = None;
        assert!(!has_pinned_tls(&ws));
    }
}

async fn send_probe(
    ws: &RemoteWorkspaceDto,
    url: &str,
    token: &str,
) -> Result<reqwest::Response> {
    let client = crate::workspace::http_builder(ws)?
        .timeout(Duration::from_secs(4))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let mut req = client.get(url);
    if !token.is_empty() {
        req = req.bearer_auth(token);
    }
    Ok(req.send().await?)
}

/// Anonymous TLS inspection (no bearer token, no request body) to read the certificate
/// the server presents. Only the certificate is returned; nothing else is trusted.
async fn fetch_peer_cert(base_url: &str) -> Result<Vec<u8>> {
    let url = reqwest::Url::parse(base_url)?;
    let response = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .redirect(reqwest::redirect::Policy::none())
        .tls_info(true)
        .danger_accept_invalid_certs(true)
        .build()?
        .get(url.join("/health")?)
        .send()
        .await?;
    response
        .extensions()
        .get::<reqwest::tls::TlsInfo>()
        .and_then(|info| info.peer_certificate())
        .map(|der| der.to_vec())
        .context("No certificate presented")
}

async fn finish_probe(
    probe: Result<reqwest::Response>,
    started: Instant,
    db: &DbPool,
    id: &str,
    tls_fingerprint: Option<String>,
) -> Result<RemoteProbeResult> {
    match probe {
        Ok(resp) => {
            let status = resp.status();
            let body: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            if status.is_success() {
                let now = Utc::now().to_rfc3339();
                let caps_str = body.to_string();
                let _ = sqlx::query(
                    "UPDATE cowork_remote_workspaces SET last_seen_at = ?, agent_capabilities_json = ? WHERE id = ?",
                )
                .bind(&now)
                .bind(&caps_str)
                .bind(id)
                .execute(db.pool())
                .await;
            }
            Ok(RemoteProbeResult {
                ok: status.is_success(),
                transport: "exe".into(),
                latency_ms: started.elapsed().as_millis() as u64,
                banner: Some(format!("HTTP {}", status.as_u16())),
                capabilities: body,
                error: if status.is_success() {
                    None
                } else {
                    Some(format!("HTTP {}", status.as_u16()))
                },
                tls_fingerprint,
            })
        }
        Err(e) => Ok(RemoteProbeResult {
            ok: false,
            transport: "exe".into(),
            latency_ms: started.elapsed().as_millis() as u64,
            banner: None,
            capabilities: json!({}),
            error: Some(e.to_string()),
            tls_fingerprint,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vcore_core::crypto::derive_key;

    #[tokio::test]
    async fn remote_workspace_crud_and_token_encryption() {
        let db_path = std::env::temp_dir().join(format!("vcore-rem-{}.db", Uuid::now_v7()));
        let db = DbPool::open(&db_path).await.unwrap();
        let key = derive_key(b"test-remote-key");
        let (owner_id,): (String,) = sqlx::query_as("SELECT id FROM users ORDER BY created_at LIMIT 1")
            .fetch_one(db.pool())
            .await
            .unwrap();

        let (ws, plain_token) = create_workspace(
            &db,
            &key,
            &owner_id,
            CreateRemoteWorkspace {
                name: "Workstation LAN".into(),
                transport: "exe".into(),
                base_url: Some("http://192.168.1.40:8799".into()),
                token: None,
                ssh_host: None,
                ssh_port: None,
                ssh_username: None,
                ssh_auth_mode: None,
                ssh_auth: None,
                ssh_host_key: None,
            },
        )
        .await
        .unwrap();

        assert!(ws.has_token);
        assert_eq!(ws.ssh_auth_mode, "key");
        assert!(plain_token.starts_with("vcw_"));
        let decoded = resolve_decrypted_token(&db, &key, &ws.id).await.unwrap().unwrap();
        assert_eq!(decoded, plain_token);

        let regen = regenerate_token(&db, &key, &ws.id).await.unwrap();
        assert_ne!(regen, plain_token);

        // SSH password mode preserves leading/trailing whitespace and clears secret on switch to key mode.
        let (ssh_ws, _) = create_workspace(
            &db,
            &key,
            &owner_id,
            CreateRemoteWorkspace {
                name: "Linux Password Box".into(),
                transport: "ssh".into(),
                base_url: None,
                token: None,
                ssh_host: Some("10.0.0.15".into()),
                ssh_port: Some(2222),
                ssh_username: Some("deploy".into()),
                ssh_auth_mode: Some("password".into()),
                ssh_auth: Some(" s3cr3t! ".into()),
                ssh_host_key: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(ssh_ws.ssh_auth_mode, "password");
        assert!(ssh_ws.has_ssh_auth);
        assert_eq!(
            resolve_decrypted_ssh_auth(&db, &key, &ssh_ws.id).await.unwrap().as_deref(),
            Some(" s3cr3t! ")
        );

        // Switching to key mode without providing a key path clears the old password so it is not reused as a key path.
        let switched = update_workspace(
            &db,
            &key,
            &ssh_ws.id,
            UpdateRemoteWorkspace {
                name: None,
                transport: None,
                base_url: None,
                token: None,
                ssh_host: None,
                ssh_port: None,
                ssh_username: None,
                ssh_auth_mode: Some("key".into()),
                ssh_auth: None,
                ssh_host_key: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(switched.ssh_auth_mode, "key");
        assert!(!switched.has_ssh_auth);
        assert_eq!(resolve_decrypted_ssh_auth(&db, &key, &ssh_ws.id).await.unwrap(), None);

        delete_workspace(&db, &ssh_ws.id).await.unwrap();
        delete_workspace(&db, &ws.id).await.unwrap();
        assert!(list_workspaces(&db).await.unwrap().is_empty());

        drop(db);
        let _ = std::fs::remove_file(db_path);
    }

    #[tokio::test]
    async fn https_probe_pins_self_signed_certificate_but_not_plain_http() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let db_path = std::env::temp_dir().join(format!("vcore-rem-tls-{}.db", Uuid::now_v7()));
        let db = DbPool::open(&db_path).await.unwrap();
        let key = derive_key(b"test-remote-key");
        let (owner_id,): (String,) = sqlx::query_as("SELECT id FROM users ORDER BY created_at LIMIT 1")
            .fetch_one(db.pool())
            .await
            .unwrap();

        // Minimal self-signed HTTPS agent: reports its certificate over a TLS handshake
        // and answers /health with 200 once the client trusts it.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let cert = rcgen::generate_simple_self_signed(vec!["localhost".into()]).unwrap();
        let der = cert.cert.der().to_vec();
        let fingerprint = hex::encode(Sha256::digest(&der));
        let server_der = der.clone();
        let server = tokio::spawn(async move {
            let provider = std::sync::Arc::new(rustls::crypto::aws_lc_rs::default_provider());
            let acceptor = tokio_rustls::TlsAcceptor::from(std::sync::Arc::new(
                rustls::ServerConfig::builder_with_provider(provider)
                    .with_safe_default_protocol_versions()
                    .unwrap()
                    .with_no_client_auth()
                    .with_single_cert(
                        vec![server_der.into()],
                        rustls::pki_types::PrivateKeyDer::Pkcs8(
                            rustls::pki_types::PrivatePkcs8KeyDer::from(
                                cert.key_pair.serialize_der(),
                            ),
                        ),
                    )
                    .unwrap(),
            ));
            while let Ok((stream, _)) = listener.accept().await {
                let acceptor = acceptor.clone();
                tokio::spawn(async move {
                    let Ok(mut tls) = acceptor.accept(stream).await else { return };
                    let mut buf = vec![0u8; 2048];
                    let _ = tls.read(&mut buf).await;
                    let _ = tls
                        .write_all(
                            b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}",
                        )
                        .await;
                });
            }
        });

        let (ws, _) = create_workspace(
            &db,
            &key,
            &owner_id,
            CreateRemoteWorkspace {
                name: "Self signed HTTPS".into(),
                transport: "exe".into(),
                base_url: Some(format!("https://localhost:{port}")),
                token: None,
                ssh_host: None,
                ssh_port: None,
                ssh_username: None,
                ssh_auth_mode: None,
                ssh_auth: None,
                ssh_host_key: None,
            },
        )
        .await
        .unwrap();

        // First probe has no pinned certificate: it must inspect, pin and then verify.
        let probe = probe_remote(&db, &key, &ws.id).await.unwrap();
        assert!(probe.ok, "probe failed: {:?}", probe.error);
        assert_eq!(probe.tls_fingerprint.as_deref(), Some(fingerprint.as_str()));
        let pinned = get_workspace(&db, &ws.id).await.unwrap();
        assert_eq!(
            pinned.ssh_host_key.as_deref(),
            Some(format!("tls:{}", hex::encode(&der)).as_str())
        );

        // A second probe reuses the pin without re-inspecting.
        let again = probe_remote(&db, &key, &ws.id).await.unwrap();
        assert!(again.ok);
        assert_eq!(again.tls_fingerprint, None);

        // Plain HTTP loopback never attempts TLS pinning.
        let plain = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let plain_port = plain.local_addr().unwrap().port();
        let http = tokio::spawn(async move {
            while let Ok((mut stream, _)) = plain.accept().await {
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 2048];
                    let _ = stream.read(&mut buf).await;
                    let _ = stream
                        .write_all(
                            b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}",
                        )
                        .await;
                });
            }
        });
        let (http_ws, _) = create_workspace(
            &db,
            &key,
            &owner_id,
            CreateRemoteWorkspace {
                name: "Loopback HTTP".into(),
                transport: "exe".into(),
                base_url: Some(format!("http://127.0.0.1:{plain_port}")),
                token: None,
                ssh_host: None,
                ssh_port: None,
                ssh_username: None,
                ssh_auth_mode: None,
                ssh_auth: None,
                ssh_host_key: None,
            },
        )
        .await
        .unwrap();
        let http_probe = probe_remote(&db, &key, &http_ws.id).await.unwrap();
        assert!(http_probe.ok);
        assert_eq!(http_probe.tls_fingerprint, None);
        assert_eq!(get_workspace(&db, &http_ws.id).await.unwrap().ssh_host_key, None);

        server.abort();
        http.abort();
        drop(db);
        let _ = std::fs::remove_file(db_path);
    }
}
