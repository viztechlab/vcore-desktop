use super::*;

#[derive(Clone, Copy)]
pub(super) enum Origin<'a> {
    Interactive,
    Service,
    Restart(&'a str),
}

// Only the first, tool-free inference of a direct local request has a restart ticket.
// A completed model response replaces its metadata before any tool is dispatched.
pub(super) async fn restore(state: AppState) {
    let rows = sqlx::query_as::<_, (String, String, String, String)>(
        "SELECT m.id,m.thread_id,m.sender_id,json_extract(m.metadata_json,'$.restart')
         FROM cowork_transcript m JOIN cowork_threads t ON t.id=m.thread_id
         WHERE m.status='failed' AND m.sender_type='assistant' AND m.deleted_at IS NULL
           AND m.error_message='Interrupted before this reply finished.'
           AND m.tool_calls_json IS NULL AND t.type='ai'
           AND json_extract(t.settings_json,'$.resumeInference')=1
           AND json_type(m.metadata_json,'$.restart')='object'
           AND julianday(m.created_at) >= julianday('now','-1 hour')
           AND NOT EXISTS (SELECT 1 FROM cowork_background_inbox b WHERE b.thread_id=t.id)
           AND m.id=(SELECT id FROM cowork_transcript WHERE thread_id=t.id AND deleted_at IS NULL
             ORDER BY created_at DESC,rowid DESC LIMIT 1)
         ORDER BY m.created_at DESC LIMIT 4",
    )
    .fetch_all(state.db.pool())
    .await;
    let rows = match rows {
        Ok(rows) => rows,
        Err(err) => {
            tracing::warn!("Cannot read interrupted runs: {err}");
            return;
        }
    };
    for (id, thread, assistant, raw) in rows {
        let Ok(ticket) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let Some(provider) = ticket["provider"].as_str() else {
            continue;
        };
        let Ok(root) = resolve_thread_workspace_root(&state, &thread).await else {
            continue;
        };
        if ticket["root"].as_str() != root.to_str() {
            continue;
        }
        let req = AgentRunReq {
            from_guest: false,
            team_assistants: None,
            assistant_code: Some(assistant),
            provider_id: Some(provider.to_string()),
            thinking_level: None,
            mode: Some("ask".into()),
            permission_mode: Some("deny-readonly".into()),
            workspace_path: None,
            reply_to_id: None,
            prompt: Some(String::new()),
        };
        if let Err(err) =
            start_run_inner(&state, &thread, req, false, None, Origin::Restart(&id)).await
        {
            tracing::warn!("Interrupted run recovery failed: {err:?}");
        }
    }
}

pub(super) async fn claim(db: &DbPool, thread: &str, message: &str) -> Result<bool, AppError> {
    Ok(sqlx::query(
        "UPDATE cowork_messages SET metadata_json=json_remove(metadata_json,'$.restart')
         WHERE id=? AND thread_id=? AND status='failed' AND tool_calls_json IS NULL
           AND json_type(metadata_json,'$.restart')='object'
           AND id=(SELECT id FROM cowork_transcript WHERE thread_id=? AND deleted_at IS NULL
             ORDER BY created_at DESC,rowid DESC LIMIT 1)",
    )
    .bind(message)
    .bind(thread)
    .bind(thread)
    .execute(db.pool())
    .await?
    .rows_affected()
        == 1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn restart_claim_is_once_and_loses_to_a_new_request() {
        let db = DbPool::open_in_memory().await.unwrap();
        sqlx::query("INSERT INTO cowork_threads (id,title,owner_id,created_at,updated_at) SELECT 't','test',id,'now','now' FROM users LIMIT 1").execute(db.pool()).await.unwrap();
        for id in ["first", "next"] {
            sqlx::query("INSERT INTO cowork_messages(id,thread_id,sender_type,sender_name,content,created_at,status,metadata_json) VALUES (?,'t','assistant','test','','now','failed',?)")
                .bind(id).bind(json!({"restart":{}}).to_string()).execute(db.pool()).await.unwrap();
        }
        assert!(!claim(&db, "t", "first").await.unwrap());
        assert!(claim(&db, "t", "next").await.unwrap());
        assert!(!claim(&db, "t", "next").await.unwrap());
    }
}
