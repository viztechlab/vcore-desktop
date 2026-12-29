//! Small per-device desktop preferences shared between the WebView and the
//! assistant's `vcore_settings` tool.
//!
//! The UI historically kept a few per-device values in `localStorage`
//! (download folder, notification categories, email-enabled flag). That made
//! them invisible to the Rust server and therefore uneditable by the assistant.
//! This module stores the editable values in SQLite (`desktop_prefs`) and
//! mirrors changes to all open windows over Socket.IO (`settings:changed`),
//! while the WebView keeps using `localStorage` as its synchronous cache and
//! hydrates it from `/api/desktop/prefs` on boot.

use axum::{
    extract::State,
    routing::get,
    Json, Router,
};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{AppError, AppState};

pub(crate) const PREF_DOWNLOAD_DIR: &str = "downloadDir";
pub(crate) const PREF_DOWNLOAD_ASK: &str = "askDownloadLocation";
pub(crate) const PREF_NOTIFICATIONS: &str = "notifications";

/// Raw localStorage keys the WebView listens to.
pub(crate) const RAW_DOWNLOAD_KEY: &str = "vcore.downloadDir";
pub(crate) const RAW_DOWNLOAD_ASK_KEY: &str = "vcore.downloadAsk";
pub(crate) const RAW_NOTIFICATIONS_KEY: &str = "vcore.notifications.v1";
pub(crate) const RAW_MAIL_KEY: &str = "vcore.mail";

const NOTIFICATION_KEYS: [&str; 8] = [
    "enabled", "teams", "mentions", "agents", "questions", "errors", "focused", "preview",
];

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/desktop/prefs", get(get_prefs).post(set_pref))
}

fn bad(e: impl std::fmt::Display) -> AppError {
    AppError::bad_request(e.to_string())
}

/// Defaults mirror `ui/src/components/NotificationSettings.tsx`.
pub(crate) fn default_notifications() -> Value {
    json!({
        "enabled": false,
        "teams": true,
        "mentions": true,
        "agents": true,
        "questions": true,
        "errors": true,
        "focused": false,
        "preview": false,
    })
}

/// Normalize a stored/partial notification object over `base`, rejecting
/// unknown keys or non-boolean values (a silent typo would otherwise look
/// saved but do nothing). Missing keys keep `base`'s value.
pub(crate) fn merge_notifications(base: &Value, patch: &Value) -> Result<Value, AppError> {
    let mut out = default_notifications();
    if let Some(obj) = base.as_object() {
        for key in NOTIFICATION_KEYS {
            if let Some(v) = obj.get(key).and_then(Value::as_bool) {
                out[key] = json!(v);
            }
        }
    }
    let Some(obj) = patch.as_object() else {
        return Err(bad(
            "notifications data must be a JSON object of true/false values",
        ));
    };
    for (key, value) in obj {
        if !NOTIFICATION_KEYS.contains(&key.as_str()) {
            return Err(bad(format!(
                "Unknown notification option '{key}'. Allowed: {}",
                NOTIFICATION_KEYS.join(", ")
            )));
        }
        let Some(flag) = value.as_bool() else {
            return Err(bad(format!(
                "Notification option '{key}' must be true or false."
            )));
        };
        out[key] = json!(flag);
    }
    Ok(out)
}

pub(crate) fn sanitize_download_dir(value: &Value) -> Result<String, AppError> {
    if value.is_null() {
        return Ok(String::new());
    }
    let Some(raw) = value.as_str() else {
        return Err(bad("download dir must be a string (empty string resets to system Downloads)"));
    };
    let dir = raw.trim();
    if dir.chars().count() > 1024 {
        return Err(bad("download dir is too long (max 1024 characters)"));
    }
    if dir.chars().any(|c| c == '\0' || (c.is_control() && c != '\t')) {
        return Err(bad("download dir contains control characters"));
    }
    Ok(dir.to_string())
}

pub(crate) async fn read_pref(state: &AppState, key: &str) -> Result<Option<Value>, AppError> {
    let row: Option<(String,)> = sqlx::query_as("SELECT value FROM desktop_prefs WHERE key = ?")
        .bind(key)
        .fetch_optional(state.db.pool())
        .await?;
    Ok(row.and_then(|(raw,)| serde_json::from_str::<Value>(&raw).ok()))
}

pub(crate) async fn write_pref(
    state: &AppState,
    key: &str,
    value: &Value,
) -> Result<(), AppError> {
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO desktop_prefs(key, value, updated_at) VALUES(?, ?, ?) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .bind(key)
    .bind(value.to_string())
    .bind(&now)
    .execute(state.db.pool())
    .await?;
    Ok(())
}

/// Push one raw localStorage update to every connected WebView.
pub(crate) fn emit_pref_changed(state: &AppState, raw_key: &str, value: Option<&str>) {
    if let Some(io) = &state.io {
        if let Some(ns) = io.of("/cowork") {
            let payload = json!({
                "key": raw_key,
                "value": value,
            });
            let _ = ns.emit("settings:changed", &payload);
        }
    }
}

pub(crate) async fn read_download_dir(state: &AppState) -> Result<String, AppError> {
    Ok(read_pref(state, PREF_DOWNLOAD_DIR)
        .await?
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_default())
}

pub(crate) async fn write_download_dir(state: &AppState, dir: &str) -> Result<String, AppError> {
    let clean = sanitize_download_dir(&json!(dir))?;
    write_pref(state, PREF_DOWNLOAD_DIR, &json!(clean)).await?;
    emit_pref_changed(state, RAW_DOWNLOAD_KEY, Some(&clean));
    Ok(clean)
}

pub(crate) async fn read_download_ask(state: &AppState) -> Result<bool, AppError> {
    Ok(read_pref(state, PREF_DOWNLOAD_ASK)
        .await?
        .and_then(|v| v.as_bool())
        .unwrap_or(true))
}

pub(crate) async fn write_download_ask(state: &AppState, ask: bool) -> Result<bool, AppError> {
    write_pref(state, PREF_DOWNLOAD_ASK, &json!(ask)).await?;
    emit_pref_changed(state, RAW_DOWNLOAD_ASK_KEY, Some(if ask { "1" } else { "0" }));
    Ok(ask)
}

pub(crate) async fn read_notifications(state: &AppState) -> Result<Value, AppError> {
    let stored = read_pref(state, PREF_NOTIFICATIONS).await?.unwrap_or(Value::Null);
    if stored.is_object() {
        Ok(merge_notifications(&stored, &json!({})).unwrap_or_else(|_| default_notifications()))
    } else {
        Ok(default_notifications())
    }
}

pub(crate) async fn write_notifications(
    state: &AppState,
    patch_or_full: &Value,
) -> Result<Value, AppError> {
    let current = read_notifications(state).await?;
    let merged = merge_notifications(&current, patch_or_full)?;
    write_pref(state, PREF_NOTIFICATIONS, &merged).await?;
    emit_pref_changed(
        state,
        RAW_NOTIFICATIONS_KEY,
        Some(&merged.to_string()),
    );
    Ok(merged)
}

pub(crate) fn emit_mail_enabled(state: &AppState, enabled: bool) {
    emit_pref_changed(state, RAW_MAIL_KEY, Some(if enabled { "1" } else { "0" }));
}

async fn mail_enabled(state: &AppState) -> Option<bool> {
    let row: Option<(String,)> = sqlx::query_as("SELECT config FROM desktop_smtp WHERE singleton = 1")
        .fetch_optional(state.db.pool())
        .await
        .ok()
        .flatten();
    row.and_then(|(raw,)| serde_json::from_str::<Value>(&raw).ok())
        .map(|cfg| cfg.get("enabled").and_then(Value::as_bool).unwrap_or(false))
}

async fn get_prefs(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let download_dir = read_pref(&state, PREF_DOWNLOAD_DIR)
        .await?
        .and_then(|v| v.as_str().map(str::to_string));
    let download_ask = read_pref(&state, PREF_DOWNLOAD_ASK)
        .await?
        .and_then(|v| v.as_bool());
    let notifications = read_pref(&state, PREF_NOTIFICATIONS).await?.and_then(|v| {
        if v.is_object() {
            merge_notifications(&v, &json!({})).ok()
        } else {
            None
        }
    });
    Ok(Json(json!({
        "downloadDir": download_dir,
        "askDownloadLocation": download_ask,
        "notifications": notifications,
        "mailEnabled": mail_enabled(&state).await,
    })))
}

#[derive(Debug, Deserialize)]
struct SetPrefReq {
    key: String,
    #[serde(default)]
    value: Value,
}

async fn set_pref(
    State(state): State<AppState>,
    Json(req): Json<SetPrefReq>,
) -> Result<Json<Value>, AppError> {
    match req.key.as_str() {
        PREF_DOWNLOAD_DIR => {
            let dir = write_download_dir(&state, &sanitize_download_dir(&req.value)?).await?;
            Ok(Json(json!({ "ok": true, "downloadDir": dir })))
        }
        PREF_DOWNLOAD_ASK => {
            let ask = req
                .value
                .as_bool()
                .ok_or_else(|| bad("askDownloadLocation must be true or false"))?;
            let saved = write_download_ask(&state, ask).await?;
            Ok(Json(json!({ "ok": true, "askDownloadLocation": saved })))
        }
        PREF_NOTIFICATIONS => {
            let merged = write_notifications(&state, &req.value).await?;
            Ok(Json(json!({ "ok": true, "notifications": merged })))
        }
        "mailEnabled" => {
            let enabled = req
                .value
                .as_bool()
                .ok_or_else(|| bad("mailEnabled must be true or false"))?;
            emit_mail_enabled(&state, enabled);
            Ok(Json(json!({ "ok": true })))
        }
        other => Err(bad(format!("Unknown desktop preference '{other}'"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use tower::ServiceExt;
    use vcore_core::AppConfig;
    use vcore_db::DbPool;

    async fn state() -> AppState {
        AppState::new(
            DbPool::open_in_memory().await.unwrap(),
            AppConfig::from_env(),
        )
    }

    async fn send(app: &axum::Router, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
        let mut builder = Request::builder().method(method).uri(uri);
        let body = if let Some(v) = body {
            builder = builder.header("content-type", "application/json");
            Body::from(v.to_string())
        } else {
            Body::empty()
        };
        let res = app.clone().oneshot(builder.body(body).unwrap()).await.unwrap();
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, value)
    }

    #[tokio::test]
    async fn prefs_routes_store_validate_and_emit_safe_values() {
        let state = state().await;
        let app = routes().with_state(state.clone());

        let (st, v) = send(&app, "GET", "/api/desktop/prefs", None).await;
        assert_eq!(st, StatusCode::OK);
        assert!(v["downloadDir"].is_null());
        assert!(v["askDownloadLocation"].is_null());
        assert!(v["notifications"].is_null());
        assert!(v["mailEnabled"].is_null());

        let (st, _) = send(
            &app,
            "POST",
            "/api/desktop/prefs",
            Some(json!({"key":"downloadDir","value":"C:\\Downloads\\VCORE"})),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, _) = send(
            &app,
            "POST",
            "/api/desktop/prefs",
            Some(json!({"key":"askDownloadLocation","value":false})),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, _) = send(
            &app,
            "POST",
            "/api/desktop/prefs",
            Some(json!({"key":"notifications","value":{"enabled":true,"preview":true}})),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, v) = send(&app, "GET", "/api/desktop/prefs", None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v["downloadDir"], "C:\\Downloads\\VCORE");
        assert_eq!(v["askDownloadLocation"], false);
        assert_eq!(v["notifications"]["enabled"], true);
        assert_eq!(v["notifications"]["preview"], true);
        assert_eq!(v["notifications"]["teams"], true);

        let (st, _) = send(
            &app,
            "POST",
            "/api/desktop/prefs",
            Some(json!({"key":"notifications","value":{"bogus":true}})),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        let (st, _) = send(
            &app,
            "POST",
            "/api/desktop/prefs",
            Some(json!({"key":"downloadDir","value":12})),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        assert_eq!(read_download_dir(&state).await.unwrap(), "C:\\Downloads\\VCORE");
        assert_eq!(read_download_ask(&state).await.unwrap(), false);
        assert_eq!(read_notifications(&state).await.unwrap()["enabled"], true);
    }
}
