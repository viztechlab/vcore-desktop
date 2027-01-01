use super::*;
use axum::{extract::Query, http::HeaderMap};

#[derive(serde::Deserialize)]
pub(super) struct Scope {
    project: Option<String>,
}

fn key(owner: &str, project: Option<&str>) -> String {
    format!("agent-defaults:{}", json!([owner, project]))
}

async fn layer(state: &AppState, owner: &str, project: Option<&str>) -> Result<Value, AppError> {
    let raw: Option<String> = sqlx::query_scalar("SELECT value FROM cowork_settings WHERE key=?")
        .bind(key(owner, project))
        .fetch_optional(state.db.pool())
        .await?;
    Ok(raw
        .and_then(|s| serde_json::from_str(&s).ok())
        .filter(Value::is_object)
        .unwrap_or(json!({})))
}

pub(super) async fn resolve(
    state: &AppState,
    owner: &str,
    project: Option<&str>,
) -> Result<Value, AppError> {
    let mut settings = json!({});
    apply_thread_settings(&mut settings, &layer(state, owner, None).await?);
    if project.is_some() {
        apply_thread_settings(&mut settings, &layer(state, owner, project).await?);
    }
    settings["agyMode"]=json!("group");
    Ok(settings)
}

pub(super) async fn read(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(scope): Query<Scope>,
) -> Result<Json<Value>, AppError> {
    let owner = resolve_request_user(&state, &headers).await?.id;
    let project = scope.project.as_deref();
    Ok(Json(json!({"values":resolve(&state,&owner,project).await?,
        "overrides":layer(&state,&owner,project).await?,
        "global":resolve(&state,&owner,None).await?})))
}

pub(super) async fn write(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(scope): Query<Scope>,
    Json(patch): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let owner = resolve_request_user(&state, &headers).await?.id;
    let project = scope.project.as_deref();
    let mut clean = json!({});
    apply_thread_settings(&mut clean, &patch);
    for (field, value) in patch
        .as_object()
        .ok_or_else(|| AppError::bad_request("Expected agent defaults"))?
    {
        if !matches!(
            field.as_str(),
            "steps"
                | "subagentSteps"
                | "subagentConcurrency"
                | "toolBudget"
                | "tokenBudget"
                | "runSeconds"
                | "verification"
                | "verificationAttempts"
                | "toolRules"
                | "modelRates"
                | "isolateSubagents"
                | "runEvents"
                | "resumeInference"
                | "autoDiagnostics"
        ) || clean[field] != *value
        {
            return Err(AppError::bad_request("Invalid agent default"));
        }
    }
    sqlx::query("INSERT INTO cowork_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .bind(key(&owner,project)).bind(patch.to_string()).execute(state.db.pool()).await?;
    Ok(Json(patch))
}
