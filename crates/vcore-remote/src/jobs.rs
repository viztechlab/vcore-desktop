//! Thread-bound handles. Raw remote process IDs never confer authority.
use crate::workspace::execute;
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use vcore_db::DbPool;

pub async fn start(
    db: &DbPool,
    key: &[u8; 32],
    target: &(String, String),
    thread: &str,
    args: &Value,
) -> Result<Value> {
    let response = execute(db, key, target, "terminal_run", args).await?;
    let process = response["id"].as_str().context("Missing remote job ID")?;
    let id = format!("remote-{}", vcore_core::new_uuid_v7());
    sqlx::query("INSERT INTO cowork_remote_jobs(id,thread,remote,folder,process,command,started) VALUES(?,?,?,?,?,?,?)")
        .bind(&id).bind(thread).bind(&target.0).bind(&target.1).bind(process)
        .bind(args["command"].as_str().unwrap_or("")).bind(chrono::Utc::now().timestamp_millis())
        .execute(db.pool()).await?;
    Ok(json!({"sessionId":id,"background":true,"running":true}))
}

pub async fn read(
    db: &DbPool,
    key: &[u8; 32],
    target: &(String, String),
    thread: &str,
    id: &str,
    kill: bool,
) -> Result<Value> {
    let (process,result):(String,Option<String>)=sqlx::query_as("SELECT process,result FROM cowork_remote_jobs WHERE thread=? AND remote=? AND folder=? AND id=?")
        .bind(thread).bind(&target.0).bind(&target.1).bind(id).fetch_optional(db.pool()).await?.context("Unknown job in this workspace")?;
    if let Some(value) = result {
        return Ok(serde_json::from_str(&value)?);
    }
    let response = execute(
        db,
        key,
        target,
        if kill { "process_kill" } else { "process_list" },
        &json!({"id":process}),
    )
    .await?;
    if kill {
        ensure!(response["ok"] != false, "Agent could not stop job");
        sqlx::query("UPDATE cowork_remote_jobs SET delivered=1,result=? WHERE id=?")
            .bind(json!({"sessionId":id,"running":false,"stopped":true}).to_string())
            .bind(id)
            .execute(db.pool())
            .await?;
        return Ok(json!({"stopped":true}));
    }
    let rows = response["processes"]
        .as_array()
        .context("Invalid remote process list")?;
    let Some(row) = rows.iter().find(|r| r["id"] == process) else {
        return Ok(
            json!({"sessionId":id,"running":false,"unavailable":true,"output":"Remote process no longer tracked. Verify before continuing."}),
        );
    };
    let output = format!(
        "{}{}",
        row["stdout"].as_str().unwrap_or(""),
        row["stderr"].as_str().unwrap_or("")
    );
    let output: String = output
        .chars()
        .rev()
        .take(12000)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    let data = json!({"sessionId":id,"output":output,"running":row["running"],"exitCode":row["exit"],"background":true});
    if data["running"] == false {
        sqlx::query("UPDATE cowork_remote_jobs SET result=? WHERE id=? AND result IS NULL")
            .bind(data.to_string())
            .bind(id)
            .execute(db.pool())
            .await?;
    }
    Ok(data)
}
