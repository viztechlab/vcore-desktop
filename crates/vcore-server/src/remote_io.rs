use crate::{AppError, AppState};
use axum::{
    extract::{Path, State},
    routing::post,
    Json, Router,
};
use chrono::Utc;
use serde_json::{json, Value};
use vcore_remote::workspace::execute;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/remote/:id/open", post(open))
        .route("/api/remote/:id/browse", post(browse))
        .route("/api/remote/:thread/files", post(files))
}
async fn browse(
    State(s): State<AppState>,
    Path(id): Path<String>,
    Json(data): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let ws = vcore_remote::get_workspace(&s.db, &id)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    vcore_remote::workspace::browse(
        &s.db,
        &s.master_key,
        &ws,
        data["path"].as_str().unwrap_or(""),
        data["create"].as_str(),
    )
    .await
    .map(Json)
    .map_err(|e| AppError::bad_request(e.to_string()))
}

pub async fn prepare(s: &AppState, key: &str, settings: &mut Value) -> Result<String, AppError> {
    let (id, path) = key
        .strip_prefix("remote:")
        .and_then(|k| k.split_once(':'))
        .ok_or_else(|| AppError::bad_request("Invalid remote workspace"))?;
    let ws = vcore_remote::get_workspace(&s.db, id)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    let root = vcore_remote::workspace::verify_folder(&s.db, &s.master_key, &ws, path)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    settings["remoteId"] = json!(id);
    settings["remoteFolder"] = json!(root);
    settings["remoteName"] = json!(ws.name);
    // Project chats already carry a validated composer choice or project default.
    if !settings["projectId"].is_string() || !settings["permissionMode"].is_string() {
        settings["permissionMode"] = json!("ask");
    }
    Ok(format!("remote:{id}:{root}"))
}
pub async fn bind(
    tx: &mut sqlx::SqliteConnection,
    thread: &str,
    key: Option<&str>,
) -> Result<(), AppError> {
    if let Some((id, path)) = key
        .and_then(|k| k.strip_prefix("remote:"))
        .and_then(|k| k.split_once(':'))
    {
        sqlx::query("INSERT INTO remote_threads(thread,remote,folder) VALUES(?,?,?) ON CONFLICT(thread) DO UPDATE SET remote=excluded.remote,folder=excluded.folder").bind(thread).bind(id).bind(path).execute(tx).await?;
    } else {
        sqlx::query("DELETE FROM remote_threads WHERE thread=?")
            .bind(thread)
            .execute(tx)
            .await?;
    }
    Ok(())
}
async fn open(
    State(s): State<AppState>,
    Path(id): Path<String>,
    Json(data): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let ws = vcore_remote::get_workspace(&s.db, &id)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    let root = vcore_remote::workspace::verify_folder(
        &s.db,
        &s.master_key,
        &ws,
        data["folder"].as_str().unwrap_or(""),
    )
    .await
    .map_err(|e| AppError::bad_request(e.to_string()))?;
    let mut settings = crate::agent_defaults::resolve(&s,&ws.owner_id,None).await?;
    settings["remoteId"]=json!(id);
    settings["remoteFolder"]=json!(root);
    settings["remoteName"]=json!(ws.name);
    settings["permissionMode"]=json!("ask");
    let target = (id, root);
    let mut tx = s.db.pool().begin().await?;
    let thread = vcore_core::new_uuid_v7();
    let now = Utc::now().to_rfc3339();
    sqlx::query("INSERT INTO cowork_threads(id,type,title,owner_id,settings_json,created_at,updated_at) VALUES(?,'ai',?,?,?,?,?)")
 .bind(&thread).bind(format!("{} · {}",ws.name,target.1)).bind(&ws.owner_id).bind(settings.to_string()).bind(&now).bind(&now).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO remote_threads(thread,remote,folder) VALUES(?,?,?)")
        .bind(&thread)
        .bind(&target.0)
        .bind(&target.1)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE cowork_threads SET workspace_key=? WHERE id=?")
        .bind(format!("remote:{}:{}", target.0, target.1))
        .bind(&thread)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":thread})))
}
async fn files(
    State(s): State<AppState>,
    Path(thread): Path<String>,
    Json(data): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let target = vcore_remote::workspace::binding(&s.db, &thread)
        .await
        .map_err(|e| AppError::bad_request(e.to_string()))?
        .ok_or_else(|| AppError::bad_request("Remote thread required"))?;
    let op = match data["op"].as_str() {
        Some("read") => "read_file",
        Some("list") => "list_files",
        _ => return Err(AppError::bad_request("Unknown operation")),
    };
    execute(&s.db, &s.master_key, &target, op, &data)
        .await
        .map(Json)
        .map_err(|e| AppError::bad_request(e.to_string()))
}

#[tokio::test]
async fn windows_agent_roundtrip() -> anyhow::Result<()> {
    use axum::{extract::Query, http::HeaderMap, routing::get};
    use vcore_remote::{create_workspace, workspace::binding};
    let agent = Router::new()
        .route("/api/browse",get(|h: HeaderMap|async move{
          assert_eq!(h["authorization"],"Bearer test-token");
          Json(json!({"home":"C:/Users/A","path":"C:/","parent":null,"roots":[{"path":"C:/"}],"entries":[{"name":"work","path":"C:/work"}]}))
        }))
        .route(
            "/api/list",
            get(
                |h: HeaderMap, Query(q): Query<std::collections::HashMap<String, String>>| async move {
                    assert_eq!(h["authorization"], "Bearer test-token");
                    assert_eq!(q["path"], "C:/work");
                    Json(json!([{"name":"example.txt","isDir":false}]))
                },
            ),
        )
        .route("/api/read", get(|| async { Json(json!({"content":"before"})) }))
        .route(
            "/api/write",
            post(|Json(data): Json<Value>| async move {
                assert_eq!(data, json!({"path":"C:/work/example.txt","content":"after"}));
                Json(json!({"ok":true}))
            }),
        )
        .route(
            "/api/exec",
            post(|Json(data): Json<Value>| async move {
                assert_eq!(data["cwd"], "C:/work");
                assert_eq!(data["command"], "whoami");
                Json(json!({"exitCode":0,"stdout":"remote user"}))
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}", listener.local_addr()?);
    let service = tokio::spawn(async move {
        axum::serve(listener, agent).await.unwrap();
    });
    let s = AppState::new(
        vcore_db::DbPool::open_in_memory().await?,
        vcore_core::AppConfig::from_env(),
    );
    let user: String = sqlx::query_scalar("SELECT id FROM users LIMIT 1")
        .fetch_one(s.db.pool())
        .await?;
    let (ws, _) = create_workspace(
        &s.db,
        &s.master_key,
        &user,
        serde_json::from_value(
            json!({"name":"My Windows PC","transport":"exe","baseUrl":url,"token":"test-token"}),
        )?,
    )
    .await?;
    let Json(tree) = browse(State(s.clone()), Path(ws.id.clone()), Json(json!({})))
        .await
        .unwrap();
    assert_eq!(tree["roots"][0]["label"], "Home");
    let key = format!(
        "remote:{}:{}",
        ws.id,
        tree["entries"][0]["path"].as_str().unwrap()
    );
    let Json(chat) = crate::create_thread(
        State(s.clone()),
        HeaderMap::new(),
        Json(serde_json::from_value(
            json!({"title":"Test remote","workspaceKey":key}),
        )?),
    )
    .await
    .unwrap();
    assert_eq!(
        binding(&s.db, &chat.id).await?,
        Some((ws.id.clone(), "C:/work".into()))
    );
    for choice in ["", key.as_str()] {
        let Json(updated) = crate::update_thread(
            State(s.clone()),
            Path(chat.id.clone()),
            Json(serde_json::from_value(json!({"workspaceKey":choice}))?),
        )
        .await
        .unwrap();
        assert_eq!(
            binding(&s.db, &chat.id).await?.is_some(),
            !choice.is_empty()
        );
        assert_eq!(
            updated.settings_json["remoteId"].is_string(),
            !choice.is_empty()
        );
    }
    assert_eq!(chat.settings_json["cliMode"], "group");
    let Json(project) = crate::project_routes::projects_create(
        State(s.clone()), Json(serde_json::from_value(json!({
            "name":"Mixed", "defaultPermissionMode":"auto", "workspaceFolders":[key, "user"], "defaultWorkspaceKey":key
        }))?)
    ).await.unwrap();
    let _ = crate::agent_defaults::write(State(s.clone()), HeaderMap::new(),
        axum::extract::Query(serde_json::from_value(json!({"project":project.id}))?),
        Json(json!({"steps":8}))).await.unwrap();
    let Json(project_chat) = crate::create_thread(State(s.clone()), HeaderMap::new(),
        Json(serde_json::from_value(json!({"title":"Project","projectId":project.id}))?)
    ).await.unwrap();
    assert_eq!(project_chat.settings_json["permissionMode"], "auto");
    assert_eq!(project_chat.settings_json["cliMode"], "group");
    assert_eq!(project_chat.settings_json["steps"], 8);
    let Json(manual) = crate::create_thread(State(s.clone()), HeaderMap::new(),
        Json(serde_json::from_value(json!({"title":"Override","projectId":project.id,
            "settings":{"permissionMode":"deny-readonly"}}))?)
    ).await.unwrap();
    assert_eq!(manual.settings_json["permissionMode"], "deny-readonly");
    assert!(binding(&s.db,&project_chat.id).await?.is_some());
    for choice in ["user",key.as_str()] {
        let Json(thread) = crate::update_thread(State(s.clone()), Path(project_chat.id.clone()),
            Json(serde_json::from_value(json!({"workspaceKey":choice}))?)
        ).await.unwrap();
        assert_eq!(thread.settings_json["permissionMode"], "auto");
        assert_eq!(thread.workspace_key.as_deref(), Some(choice));
        assert_eq!(binding(&s.db,&thread.id).await?.is_some(),choice != "user");
    }
    for choice in ["user",key.as_str()] {
        let _ = crate::project_routes::projects_update(State(s.clone()), Path(project.id.clone()),
            Json(serde_json::from_value(json!({"name":"Mixed","workspaceFolders":[key,"user"],"defaultWorkspaceKey":choice}))?)
        ).await.unwrap();
        assert_eq!(binding(&s.db,&project_chat.id).await?.is_some(),choice != "user");
    }
    let Json(out) = open(
        State(s.clone()),
        Path(ws.id.clone()),
        Json(json!({"folder":"C:/work"})),
    )
    .await
    .unwrap();
    let thread = out["id"].as_str().unwrap();
    let target = binding(&s.db, thread).await?.unwrap();
    assert_eq!(
        execute(
            &s.db,
            &s.master_key,
            &target,
            "edit",
            &json!({"path":"example.txt","target":"before","replacement":"after"})
        )
        .await?["ok"],
        true
    );
    assert_eq!(
        execute(
            &s.db,
            &s.master_key,
            &target,
            "terminal_run",
            &json!({"command":"whoami"})
        )
        .await?["stdout"],
        "remote user"
    );
    let entries = crate::live::call(&s, thread, "fm_list", json!({"path":""})).await?;
    assert_eq!(entries[0]["path"], "example.txt");
    assert_eq!(
        crate::live::raw(&s, thread, "example.txt").await.unwrap(),
        b"before"
    );
    vcore_remote::delete_workspace(&s.db, &ws.id).await?;
    assert!(binding(&s.db, thread).await?.is_some());
    assert!(
        execute(&s.db, &s.master_key, &target, "list_files", &json!({}))
            .await
            .is_err()
    );
    service.abort();
    Ok(())
}
