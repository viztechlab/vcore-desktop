use super::*;
use rusqlite::Connection;

#[test]
fn full_local_access_and_copy() {
    let dir = tempfile::tempdir().unwrap();
    let app = dir.path().join("app.db");
    let db = Connection::open(&app).unwrap();
    db.execute_batch(
        "PRAGMA journal_mode=WAL;
         CREATE TABLE cowork_threads(id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', settings_json TEXT);
         INSERT INTO cowork_threads VALUES ('a','test','{\"k\":1}');
         CREATE TABLE cowork_messages(id TEXT PRIMARY KEY, thread_id TEXT, sender_id TEXT, content TEXT);
         INSERT INTO cowork_messages VALUES ('m1','a','u1','hello');
         CREATE TABLE users(id TEXT PRIMARY KEY, email TEXT);
         INSERT INTO users VALUES ('u1','owner@local');
         CREATE VIEW thread_view AS SELECT id, title, settings_json FROM cowork_threads;",
    )
    .unwrap();
    let run = |args: Value| sqlite::dispatch(&app, dir.path(), &args, CancellationToken::new());
    let local = |s: &str| {
        run(json!({"op":"query","source":{"kind":"local","writable":true},"write":true,"sql":s}))
    };

    // Full read access across all tables, columns (including sender_id & settings_json), views, PRAGMAs, and sqlite_master.
    assert_eq!(
        local("SELECT title FROM cowork_threads; SELECT 9223372036854775807").unwrap()["results"]
            [1]["rows"][0][0],
        "9223372036854775807"
    );
    assert_eq!(
        local("SELECT sender_id, content FROM cowork_messages").unwrap()["results"][0]["rows"][0],
        json!(["u1", "hello"])
    );
    assert_eq!(
        local("SELECT settings_json FROM thread_view").unwrap()["results"][0]["rows"][0][0],
        "{\"k\":1}"
    );
    assert_eq!(
        local("SELECT count(*) FROM users").unwrap()["results"][0]["rows"][0][0],
        1
    );
    assert!(local("SELECT name FROM sqlite_master").is_ok());

    // Live local DB remains read-only to prevent accidental corruption.
    assert!(local("DELETE FROM cowork_threads").is_err());

    // Schema exposes all tables, columns, and views.
    let schema = run(json!({"op":"schema","source":{"kind":"local"}})).unwrap();
    let schema_str = schema.to_string();
    assert!(schema_str.contains("sender_id"));
    assert!(schema_str.contains("settings_json"));
    assert!(schema_str.contains("thread_view"));
    let threads_obj = schema["objects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|o| o["name"] == "cowork_threads")
        .unwrap();
    let title_col = threads_obj["cols"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "title")
        .unwrap();
    assert_eq!(title_col["nullable"], false);

    // Parameterized read on local.
    let param_res = run(json!({
        "op": "query",
        "source": {"kind": "local"},
        "sql": "SELECT sender_id FROM cowork_messages WHERE id = ?",
        "params": ["m1"]
    }))
    .unwrap();
    assert_eq!(param_res["results"][0]["rows"][0][0], "u1");

    // Full editable copy preserves all tables and columns and supports writes + rollback.
    let copy = run(json!({"op":"copy"})).unwrap();
    let source = json!({"kind":"sqlite","path":copy["path"],"writable":true});
    assert!(run(json!({"op":"query","source":source,"sql":"UPDATE cowork_threads SET title='x';DELETE FROM missing","write":true})).is_err());
    let data =
        run(json!({"op":"query","source":source,"sql":"SELECT id, title, settings_json FROM cowork_threads"})).unwrap();
    assert_eq!(data["results"][0]["rows"][0], json!(["a", "test", "{\"k\":1}"]));
    assert!(run(json!({"op":"query","source":source,"sql":"UPDATE cowork_threads SET title='copy'","write":true})).is_ok());
    assert_eq!(
        local("SELECT title FROM cowork_threads").unwrap()["results"][0]["rows"][0][0],
        "test"
    );

    // Direct writes against live app DB via path alias remain blocked.
    let dot_alias = dir.path().join(".").join("app.db");
    assert!(run(json!({"op":"query","source":{"kind":"sqlite","path":dot_alias,"writable":true},"write":true,"sql":"DELETE FROM cowork_threads"})).is_err());

    // Streaming export works on all columns (including sender_id).
    let csv_path = dir.path().join("messages.csv");
    let exp = sqlite::export_stream(
        &app,
        &json!({
            "source": {"kind": "local"},
            "sql": "SELECT id, sender_id, content FROM cowork_messages",
            "format": "csv",
            "path": csv_path
        }),
        CancellationToken::new(),
    )
    .unwrap();
    assert_eq!(exp["rows"], 1);
    let csv_text = std::fs::read_to_string(&csv_path).unwrap();
    assert!(csv_text.contains("id,sender_id,content") && csv_text.contains("m1,u1,hello"));

    // Manual SQLite transaction: rollback vs commit on editable copy.
    let tx_rb = sqlite::tx_begin(&app, "owner1", &json!({"source": source})).unwrap();
    let tx_id = tx_rb["txId"].as_str().unwrap().to_string();
    sqlite::tx_query(
        "owner1",
        &tx_id,
        &json!({"sql": "UPDATE cowork_threads SET title='temp_rb'"}),
        CancellationToken::new(),
    )
    .unwrap();
    sqlite::tx_finish("owner1", &tx_id, false).unwrap();
    let after_rb =
        run(json!({"op":"query","source":source,"sql":"SELECT title FROM cowork_threads"}))
            .unwrap();
    assert_eq!(after_rb["results"][0]["rows"][0][0], "copy");

    let tx_cm = sqlite::tx_begin(&app, "owner1", &json!({"source": source})).unwrap();
    let tx_id2 = tx_cm["txId"].as_str().unwrap().to_string();
    sqlite::tx_query(
        "owner1",
        &tx_id2,
        &json!({"sql": "UPDATE cowork_threads SET title='committed'"}),
        CancellationToken::new(),
    )
    .unwrap();
    sqlite::tx_finish("owner1", &tx_id2, true).unwrap();
    let after_cm =
        run(json!({"op":"query","source":source,"sql":"SELECT title FROM cowork_threads"}))
            .unwrap();
    assert_eq!(after_cm["results"][0]["rows"][0][0], "committed");

    let stop = CancellationToken::new();
    stop.cancel();
    assert!(sqlite::dispatch(
        &app,
        dir.path(),
        &json!({"op":"query","source":{"kind":"local"},"sql":"WITH RECURSIVE x(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM x) SELECT sum(i) FROM x"}),
        stop
    )
    .is_err());
}

#[test]
fn state_store_secrets_and_history() {
    let dir = tempfile::tempdir().unwrap();
    let key = vcore_core::crypto::derive_key(b"studio-test-key");
    store::kv_put(dir.path(), "u1", "tabs", &json!([{"id":"1","sql":"SELECT 1"}])).unwrap();
    assert_eq!(
        store::kv_get(dir.path(), "u1", "tabs").unwrap()[0]["sql"],
        "SELECT 1"
    );
    store::secret_save(dir.path(), &key, "u1", "pg1", "password", "s3cr3t!").unwrap();
    assert_eq!(
        store::secret_load(dir.path(), &key, "u1", "pg1", "password")
            .unwrap()
            .as_deref(),
        Some("s3cr3t!")
    );
    let listed = store::secret_list_conns(dir.path(), "u1").unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0]["connId"], "pg1");
    store::secret_delete_conn(dir.path(), "u1", "pg1").unwrap();
    assert!(store::secret_load(dir.path(), &key, "u1", "pg1", "password")
        .unwrap()
        .is_none());

    store::history_add(
        dir.path(),
        "u1",
        "local",
        "h1",
        "Counts",
        "SELECT COUNT(*) FROM cowork_threads",
        4.2,
        1,
        true,
        "",
    )
    .unwrap();
    let found = store::history_list(dir.path(), "u1", "local", "threads", 50).unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0]["name"], "Counts");
    store::history_clear(dir.path(), "u1", "local").unwrap();
    assert!(store::history_list(dir.path(), "u1", "local", "", 50)
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn migrated_profile_workbench_snapshot_and_mode_isolation() {
    let dir = tempfile::tempdir().unwrap();
    let mut cfg = vcore_core::AppConfig::from_env();
    cfg.mode = AppMode::Local;
    cfg.data_dir = dir.path().to_owned();
    cfg.db_path = cfg.data_dir.join("custom.db");
    let state = AppState::new(vcore_db::DbPool::open(&cfg.db_path).await.unwrap(), cfg);
    let local = json!({"kind":"local"});
    let query = "SELECT t.title,t.type,COUNT(m.id) AS messages,t.updated_at FROM cowork_threads AS t LEFT JOIN cowork_messages AS m ON m.thread_id=t.id GROUP BY t.id,t.title,t.type,t.updated_at ORDER BY t.updated_at DESC LIMIT 100;";
    let q = json!({"op":"query","sql":query,"source":local});
    let result = command(&state, None, q.clone()).await.unwrap();
    assert_eq!(result["results"][0]["columns"][2], "messages");

    // Verify unrestricted access to cowork_messages.sender_id.
    assert!(command(
        &state,
        None,
        json!({"op":"query","sql":"SELECT id, sender_id FROM cowork_messages LIMIT 5","source":local})
    )
    .await
    .is_ok());

    let schema = command(&state, None, json!({"op":"schema","source":local}))
        .await
        .unwrap();
    assert!(schema["objects"].as_array().unwrap().len() >= 8);

    let backup = command(&state, None, json!({"op":"backup"})).await.unwrap();
    let backups = command(&state, None, json!({"op":"backups"})).await.unwrap();
    let name = backups[0]["name"].as_str().unwrap();
    assert!(backup["backup"].as_str().unwrap().ends_with(name));
    let copy = command(&state, None, json!({"op":"copy","source":local,"backup":name}))
        .await
        .unwrap();
    let source = json!({"kind":"sqlite","path":copy["path"],"writable":true});
    let output = command(
        &state,
        None,
        json!({"op":"query","source":source,"sql":"SELECT COUNT(*) FROM cowork_assistants"}),
    )
    .await
    .unwrap();
    assert!(output["results"][0]["rows"][0][0].as_u64().unwrap() > 0);

    // Local mode rejects invalid local token.
    assert!(command(&state, Some("invalid".into()), q.clone())
        .await
        .is_err());

    // Host mode requires a valid Host administrator token.
    state.config.write().await.mode = AppMode::Host;
    assert!(command(&state, None, q.clone()).await.is_err());

    // Join mode ALWAYS opens the user's own personal local database even when holding a foreign Host token.
    state.config.write().await.mode = AppMode::Join;
    let init = command(&state, Some("foreign-host-jwt".into()), json!({"op":"init"}))
        .await
        .unwrap();
    assert_eq!(init["mode"], "join");
    assert!(command(&state, Some("foreign-host-jwt".into()), q)
        .await
        .is_ok());

    // Scoped Database Studio AI tools: unavailable outside Database Studio, active only while registered.
    let tid = "db-studio-test-thread";
    assert!(agent_prompt_for_thread(tid).await.is_none());
    assert!(execute_agent_tool(&state, tid, "sql_schema", json!({})).await.is_err());

    command(
        &state,
        None,
        json!({
            "op": "agent_context",
            "threadId": tid,
            "source": {"id": "local", "name": "VCORE Local", "kind": "local", "engine": "SQLite", "env": "local"},
            "sources": [{"id": "local", "name": "VCORE Local", "kind": "local", "engine": "SQLite", "env": "local"}],
            "tabs": [{"id": "t1", "name": "Query 1", "sql": "SELECT 1 AS n;"}],
            "activeTabId": "t1"
        }),
    )
    .await
    .unwrap();

    assert!(agent_prompt_for_thread(tid).await.is_some());
    let sch = execute_agent_tool(&state, tid, "sql_schema", json!({})).await.unwrap();
    assert_eq!(sch["ok"], true);
    assert!(sch["tables"].as_array().unwrap().iter().any(|x| x == "cowork_threads"));

    let created = execute_agent_tool(
        &state,
        tid,
        "sql_create_tab",
        json!({"title": "AI Count", "sql": "SELECT COUNT(*) AS c FROM cowork_assistants;", "focus": true}),
    )
    .await
    .unwrap();
    assert_eq!(created["ok"], true);
    let new_tid = created["tab"]["id"].as_str().unwrap().to_string();

    let edited = execute_agent_tool(
        &state,
        tid,
        "sql_edit_tab",
        json!({"tabId": new_tid, "oldText": "AS c", "newText": "AS total"}),
    )
    .await
    .unwrap();
    assert_eq!(edited["ok"], true);

    let executed = execute_agent_tool(
        &state,
        tid,
        "sql_execute",
        json!({"sql": "SELECT COUNT(*) AS total FROM cowork_assistants;"}),
    )
    .await
    .unwrap();
    assert_eq!(executed["ok"], true);
    assert!(executed["execution"]["results"][0]["rows"][0][0].as_u64().unwrap() > 0);

    command(&state, None, json!({"op": "agent_context_clear", "threadId": tid}))
        .await
        .unwrap();
    assert!(agent_prompt_for_thread(tid).await.is_none());
}
