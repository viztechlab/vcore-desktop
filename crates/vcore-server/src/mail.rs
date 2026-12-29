use crate::{AppError, AppState};
use anyhow::{ensure, Context, Result};
use axum::{
    extract::State,
    routing::{get, post},
    Json, Router,
};
use lettre::{
    transport::smtp::authentication::Credentials, AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
};
use serde_json::{json, Value};
use vcore_core::crypto::{open, seal};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/notifications/mail", get(load).post(save))
        .route("/api/notifications/send", post(send))
}
fn bad(e: impl std::fmt::Display) -> AppError {
    AppError::bad_request(e.to_string())
}
async fn settings(s: &AppState) -> Result<(Value, Option<String>)> {
    let row: Option<(String, Option<String>)> = sqlx::query_as("SELECT config,secret FROM desktop_smtp")
        .fetch_optional(s.db.pool())
        .await?;
    if let Some((raw, secret)) = row {
        Ok((serde_json::from_str(&raw)?, secret))
    } else {
        Ok((json!({}), None))
    }
}
pub(crate) async fn load(State(s): State<AppState>) -> Result<Json<Value>, AppError> {
    let (mut data, secret) = settings(&s).await.map_err(bad)?;
    data["saved"] = json!(secret.is_some());
    Ok(Json(data))
}
fn field<'a>(data: &'a Value, k: &str) -> Result<&'a str> {
    data[k]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .with_context(|| format!("Missing {k}"))
}
fn envelope(config: &Value) -> Result<lettre::message::MessageBuilder> {
    Ok(Message::builder()
        .from(field(config, "from")?.parse()?)
        .to(field(config, "to")?.parse()?))
}
pub(crate) async fn save(State(s): State<AppState>, Json(mut data): Json<Value>) -> Result<Json<Value>, AppError> {
    let (old, mut secret) = settings(&s).await.map_err(bad)?;
    let obj = data.as_object_mut().ok_or_else(|| bad("Invalid configuration"))?;
    let password = obj.remove("password").unwrap_or_default();
    obj.remove("saved");
    if data["host"] != old["host"] || data["user"] != old["user"] {
        secret = None;
    }
    if let Some(pw) = password.as_str().filter(|p| !p.is_empty()) {
        secret = Some(seal(&s.master_key, pw.as_bytes()).map_err(bad)?);
    }
    if data["enabled"] == true {
        envelope(&data).map_err(bad)?;
        field(&data, "host").map_err(bad)?;
        if !data["user"].as_str().unwrap_or("").is_empty() && secret.is_none() {
            return Err(bad("Enter the SMTP password for this account"));
        }
    }
    sqlx::query("INSERT INTO desktop_smtp(singleton,config,secret) VALUES(1,?,?) ON CONFLICT(singleton) DO UPDATE SET config=excluded.config,secret=excluded.secret")
        .bind(data.to_string())
        .bind(secret)
        .execute(s.db.pool())
        .await?;
    crate::prefs_routes::emit_mail_enabled(&s, data["enabled"] == true);
    load(State(s)).await
}
pub(crate) async fn send(State(s): State<AppState>, Json(event): Json<Value>) -> Result<Json<Value>, AppError> {
    deliver(&s, event).await.map(Json).map_err(bad)
}
async fn deliver(s: &AppState, event: Value) -> Result<Value> {
    let (config, secret) = settings(s).await?;
    let kind = field(&event, "kind")?;
    ensure!(
        matches!(
            kind,
            "teams" | "agents" | "mentions" | "errors" | "questions" | "test"
        ),
        "Unknown category"
    );
    if config["enabled"] != true {
        return Ok(json!({"sent":false}));
    }
    let host = field(&config, "host")?;
    let smtp = if config["tls"] == "starttls" {
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(host)?
    } else {
        AsyncSmtpTransport::<Tokio1Executor>::relay(host)?
    };
    let mut smtp = smtp
        .port(
            config["port"]
                .as_u64()
                .filter(|p| *p > 0 && *p <= 65535)
                .context("Invalid port")? as u16,
        )
        .timeout(Some(std::time::Duration::from_secs(20)));
    if let Some(user) = config["user"].as_str().filter(|u| !u.is_empty()) {
        let password = String::from_utf8(open(&s.master_key, &secret.context("Missing SMTP password")?)?)?;
        smtp = smtp.credentials(Credentials::new(user.into(), password))
    }
    let title = field(&event, "title")?
        .replace(['\r', '\n'], " ")
        .chars()
        .take(120)
        .collect::<String>();
    let body = field(&event, "body")?.chars().take(1800).collect::<String>();
    let msg = envelope(&config)?
        .subject(format!("[VCORE] {title}"))
        .body(body)?;
    smtp.build().send(msg).await?;
    Ok(json!({"sent":true}))
}
#[cfg(test)]
#[tokio::test]
async fn settings_hide_password() {
    let s = AppState::new(
        vcore_db::DbPool::open_in_memory().await.unwrap(),
        vcore_core::AppConfig::from_env(),
    );
    let Json(v)=save(State(s.clone()),Json(json!({"enabled":true,"from":"a@example.org","to":"b@example.org","host":"mail.example.org","user":"u","password":"secret"}))).await.unwrap();
    assert!(v["password"].is_null());
    assert_eq!(v["saved"], true);
    let (cfg, secret) = settings(&s).await.unwrap();
    assert!(!cfg.to_string().contains("secret"));
    assert_ne!(secret.unwrap(), "secret");
}
