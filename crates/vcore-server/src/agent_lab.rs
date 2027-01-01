use crate::{AppError, AppState};
use axum::{
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    time::{Duration, Instant},
};
use vcore_llm::{ChatMessage, LlmClient, LlmEvent, LlmRequest};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/ai-cowork/threads/:id/subagent-checkouts",
            get(list).post(merge),
        )
        .route("/api/ai-cowork/threads/:id/benchmark", post(benchmark))
}

fn bad(e: impl std::fmt::Display) -> AppError {
    AppError::bad_request(e.to_string())
}

async fn owner(s: &AppState, id: &str, headers: &HeaderMap) -> Result<Value, AppError> {
    let user = crate::resolve_request_user(s, headers).await?;
    let raw: Option<String> = sqlx::query_scalar(
        "SELECT settings_json FROM cowork_threads WHERE id=? AND owner_id=? AND type='ai'",
    )
    .bind(id)
    .bind(user.id)
    .fetch_optional(s.db.pool())
    .await?;
    let settings: Value =
        serde_json::from_str(&raw.ok_or_else(|| bad("Choose your own private AI chat."))?)
            .map_err(bad)?;
    if !settings["desktopAgent"].is_null()
        || !settings["roomThreadFor"].is_null()
        || crate::live::linked(s, id).await?
    {
        return Err(bad("Choose a private AI chat."));
    }
    Ok(settings)
}

async fn roots(
    s: &AppState,
    id: &str,
    headers: &HeaderMap,
) -> Result<(std::path::PathBuf, std::path::PathBuf), AppError> {
    owner(s, id, headers).await?;
    if vcore_remote::workspace::binding(&s.db, id)
        .await
        .map_err(bad)?
        .is_some()
    {
        return Err(bad("Choose a local Git checkout."));
    }
    let root = crate::resolve_thread_workspace_root(s, id)
        .await?
        .canonicalize()
        .map_err(bad)?;
    let dir =
        std::path::absolute(s.config.read().await.data_dir.join("agent-worktrees")).map_err(bad)?;
    Ok((root, dir))
}

async fn list(
    State(s): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    let (root, dir) = roots(&s, &id, &headers).await?;
    let rows:Vec<(String,String,String,String)>=sqlx::query_as(
        "SELECT id,description,base,created_at FROM cowork_agent_worktrees WHERE thread_id=? AND source=? AND merged_at IS NULL ORDER BY rowid DESC")
        .bind(id).bind(root.to_string_lossy().as_ref()).fetch_all(s.db.pool()).await?;
    Ok(Json(Value::Array(rows.into_iter().map(|(key,description,base,created)|json!({
        "id":key,"description":description,"base":base,"created":created,"path":dir.join(&key)
    })).collect())))
}

#[derive(Deserialize)]
struct Selection {
    ids: Vec<String>,
    digest: Option<String>,
}

async fn merge(
    State(s): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(mut request): Json<Selection>,
) -> Result<Json<Value>, AppError> {
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = LOCK.lock().await;
    request.ids.sort();
    request.ids.dedup();
    if !(1..=12).contains(&request.ids.len()) {
        return Err(bad("Select 1-12 checkouts."));
    }
    let (root, dir) = roots(&s, &id, &headers).await?;
    if s.active_runs.lock().await.contains_key(&id) {
        return Err(bad("Wait for the active run to finish."));
    }
    let mut trees = vec![];
    for key in &request.ids {
        sqlx::types::Uuid::parse_str(key).map_err(bad)?;
        let base:Option<String>=sqlx::query_scalar("SELECT base FROM cowork_agent_worktrees WHERE thread_id=? AND id=? AND source=? AND merged_at IS NULL")
            .bind(&id).bind(key).bind(root.to_string_lossy().as_ref()).fetch_optional(s.db.pool()).await?;
        trees.push((
            dir.join(key),
            base.ok_or_else(|| bad("Checkout is no longer pending. Refresh the list."))?,
        ));
    }
    let review = vcore_git::isolation::review(&root, &trees)
        .await
        .map_err(bad)?;
    let digest = format!(
        "{:x}",
        Sha256::digest(
            serde_json::to_vec(&(&id, &request.ids, &review.head, &review.patch)).map_err(bad)?
        )
    );
    if let Some(previous) = request.digest {
        if previous != digest {
            return Err(bad("Changes differ from the preview. Review again."));
        }
        let active = s.active_runs.lock().await;
        if active.contains_key(&id) {
            return Err(bad("A new run started. Review again when idle."));
        }
        let mut tx = s.db.pool().begin().await?;
        for key in &request.ids {
            let updated=sqlx::query("UPDATE cowork_agent_worktrees SET merged_at=CURRENT_TIMESTAMP WHERE id=? AND thread_id=? AND merged_at IS NULL")
                .bind(key).bind(&id).execute(&mut *tx).await?;
            if updated.rows_affected() != 1 {
                return Err(bad("Checkout changed. Refresh the list."));
            }
        }
        vcore_git::isolation::apply(&root, &review.patch, false)
            .await
            .map_err(bad)?;
        tx.commit().await?;
        return Ok(Json(json!({"applied":true,"files":review.files})));
    }
    Ok(Json(
        json!({"applied":false,"files":review.files,"patch":review.patch,"digest":digest}),
    ))
}

#[derive(Deserialize)]
struct Benchmark {
    ids: Vec<String>,
    prompt: String,
    expected: Option<String>,
}

async fn benchmark(
    State(s): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(req): Json<Benchmark>,
) -> Result<Json<Value>, AppError> {
    let settings = owner(&s, &id, &headers).await?;
    if !(2..=4).contains(&req.ids.len())
        || req.ids.iter().collect::<HashSet<_>>().len() != req.ids.len()
        || req.prompt.trim().is_empty()
        || req.prompt.chars().count() > 8000
        || req.expected.as_ref().is_some_and(|s| s.len() > 2048)
    {
        return Err(bad(
            "Select 2-4 different models and enter a prompt up to 8000 characters.",
        ));
    }
    let mut models = vec![];
    for key in req.ids {
        let row = sqlx::query("SELECT * FROM ai_backend_configs WHERE id=? AND is_active=1")
            .bind(&key)
            .fetch_optional(s.db.pool())
            .await?
            .ok_or_else(|| bad("Choose enabled models."))?;
        let backend = crate::ai_backend::row_to_resolved(&s, &row).await;
        if matches!(
            backend.provider_type.as_str(),
            "opencode_local" | "orchestrator"
        ) || vcore_llm::is_cli_agent_provider(&backend.provider_type) {
            return Err(bad("Use direct API models for tool-free comparisons."));
        }
        models.push(backend);
    }
    let mut jobs = tokio::task::JoinSet::new();
    for b in models {
        let prompt = req.prompt.clone();
        let expected = req.expected.clone();
        let rates = settings["modelRates"].clone();
        jobs.spawn(async move {
            let start = Instant::now();
            let mut row = json!({"id":b.id,"name":b.name,"model":b.model_id});
            let request = LlmRequest {
                provider_type: b.provider_type,
                api_type: b.api_type,
                base_url: b.base_url,
                use_full_url: b.use_full_url,
                api_key: b.api_key,
                model_id: b.model_id.clone(),
                custom_headers: b.custom_headers,
                system_prompt: "Answer the user's prompt directly. No tools are available.".into(),
                messages: vec![ChatMessage::user(prompt)],
                tools: vec![],
                thinking_level: None,
                thinking_profile: None,
                max_tokens: Some(b.max_tokens.unwrap_or(1024).min(1024)),
                temperature: None,
                top_p: None,
                seed: None,
                timeout_ms: Some(90000),
                prompt_cache_key: None,
            };
            let result = tokio::time::timeout(Duration::from_secs(90), collect(request)).await;
            row["durationMs"] = json!(start.elapsed().as_millis());
            match result {
                Ok(Ok((text, usage))) => {
                    row["matched"] = json!(expected
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|s| text.contains(s)));
                    row["usd"] = json!(usage.as_ref().and_then(|u| vcore_agent::meter::estimate(
                        &rates,
                        &b.id,
                        &b.model_id,
                        u
                    )));
                    row["usage"] = json!(usage);
                    row["answer"] = json!(text);
                }
                Ok(Err(_)) => {
                    row["error"] =
                        json!("No answer. Check the backend connection and model settings.")
                }
                Err(_) => row["error"] = json!("Timed out after 90 seconds."),
            }
            row
        });
    }
    let mut results = vec![];
    while let Some(r) = jobs.join_next().await {
        results.push(r.map_err(bad)?);
    }
    Ok(Json(Value::Array(results)))
}

async fn collect(req: LlmRequest) -> anyhow::Result<(String, Option<vcore_llm::UsageStats>)> {
    let (tx, mut rx) = tokio::sync::mpsc::channel(64);
    let client = LlmClient::new();
    let receive = async move {
        let mut text = String::new();
        let mut usage = None;
        while let Some(ev) = rx.recv().await {
            match ev {
                LlmEvent::TextDelta { delta } => {
                    text.push_str(&delta);
                    anyhow::ensure!(text.len() <= 100_000, "Answer too large");
                }
                LlmEvent::Usage { usage: u } => usage = Some(u),
                LlmEvent::Error { .. } => anyhow::bail!("Provider failed"),
                _ => {}
            }
        }
        anyhow::ensure!(!text.trim().is_empty(), "Empty answer");
        Ok((text, usage))
    };
    let (_, response) = tokio::try_join!(client.stream(req, tx), receive)?;
    Ok(response)
}
