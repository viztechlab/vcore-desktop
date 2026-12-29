use crate::{channels::local_action, AppState};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::sync::Mutex;
use vcore_core::new_uuid_v7;
#[derive(Clone)]
pub(crate) struct Handler {
    pub state: AppState,
    pub thread: String,
    pub actor: String,
    /// (target assistant code, assignment text, task id) queued by team_send_message.
    pub queue: Arc<Mutex<Vec<(String, String, String)>>>,
    pub past: Vec<String>,
    pub delegated: bool,
}
impl Handler {
    async fn action(&self, data: Value) -> Result<Value> {
        local_action(&self.state, &self.thread, &data).await
    }
    pub async fn execute(&self, name: &str, args: &Value) -> Result<Value> {
        if matches!(name, "write_file" | "edit") {
            let root = crate::resolve_thread_workspace_root(&self.state, &self.thread)
                .await
                .map_err(|_| anyhow::anyhow!("Workspace unavailable"))?;
            let mut data = args.clone();
            data["revision"] = Value::Null;
            let tool = name.to_owned();
            let result =
                tokio::task::spawn_blocking(move || crate::live::file_op(&root, &tool, &data))
                    .await??;
            if let Some(reason) = result["denied"].as_str() {
                bail!("{reason}")
            }
            return Ok(result);
        }
        let info = self.action(json!({"op":"info"})).await?;
        ensure!(info["ownerMode"] != true, "Owner mode enabled");
        let mut codes = info["assistants"].as_array().context("Roster")?.clone();
        let field = |k: &str| args[k].as_str().unwrap_or("").trim();
        match name {
            "team_read_attachment" => {
                use base64::{engine::general_purpose::STANDARD, Engine};
                let mut skip = args["offset"].as_u64().unwrap_or_default() as usize;
                let mut content = String::new();
                let mut remaining = 8000;
                let mut offset = 0u64;
                let mut pending = Vec::new();
                loop {
                    let result = self
                        .action(json!({"op":"asset","cmd":"part","id":field("id"),"offset":offset}))
                        .await?;
                    let data =
                        STANDARD.decode(result["data"].as_str().context("Missing attachment")?)?;
                    offset += data.len() as u64;
                    let last = offset >= result["size"].as_u64().context("Missing size")?;
                    ensure!(last || !data.is_empty(), "Unexpected end of attachment");
                    pending.extend(data);
                    let text = match std::str::from_utf8(&pending) {
                        Ok(text) => text,
                        Err(e) if !last && e.error_len().is_none() => {
                            std::str::from_utf8(&pending[..e.valid_up_to()])?
                        }
                        Err(_) => bail!("Only UTF-8 text attachments can be read."),
                    };
                    ensure!(!text.contains('\0'), "Binary attachment");
                    for c in text.chars() {
                        if skip > 0 {
                            skip -= 1;
                            continue;
                        }
                        if remaining == 0 {
                            return Ok(
                                json!({"filename":result["name"],"content":content,"more":true}),
                            );
                        }
                        content.push(c);
                        remaining -= 1;
                    }
                    if last {
                        return Ok(
                            json!({"filename":result["name"],"content":content,"more":false}),
                        );
                    }
                    pending.drain(..text.len());
                }
            }
            "team_members" => Ok(
                json!({"assistants":codes,"leader":info["leader"],"users":info["members"],"host":info["hostName"]}),
            ),
            "team_list_assistants" => {
                let rows:Vec<(String,String)>=sqlx::query_as("SELECT code,name FROM cowork_assistants WHERE instr(lower(name||' '||code),lower(?))>0 ORDER BY name LIMIT 40").bind(field("query")).fetch_all(self.state.db.pool()).await?;
                Ok(json!(rows))
            }
            "team_task" => {
                let id = field("task_id");
                match field("action"){
 "list"=>Ok(info["tasks"].clone()),
 "create"=>self.action(json!({"op":"task","subject":field("subject"),"description":field("description"),"assigned":field("assigned")})).await,
 "complete"|"update"=>self.action(json!({"op":"task_status","id":id,"status":if field("action")=="complete"{"completed"}else{field("status")}})).await,
 "delete"=>self.action(json!({"op":"task_delete","id":id})).await,
 _=>bail!("Unknown task action")
 }
            }
            "team_spawn_agent" | "team_remove_agent" | "team_send_message" => {
                let target = field(if name == "team_send_message" {
                    "to"
                } else {
                    "code"
                })
                .trim_start_matches('@');
                let code: String = sqlx::query_scalar(
                    "SELECT code FROM cowork_assistants WHERE code=? OR name=? COLLATE NOCASE LIMIT 1",
                )
                .bind(target)
                .bind(target)
                .fetch_one(self.state.db.pool())
                .await
                .context("Unknown local assistant")?;
                if name == "team_send_message" {
                    ensure!(
                        !self.delegated
                            && !self.past.contains(&code)
                            && codes.contains(&json!(code)),
                        "Choose another roster member who has not answered"
                    );
                    let msg = field("message");
                    ensure!(
                        !msg.is_empty() && msg.len() <= 4000,
                        "Provide a short assignment"
                    );
                    let mut queue = self.queue.lock().await;
                    ensure!(
                        self.past.len() + queue.len() < 24
                            && !queue.iter().any(|(k, _, _)| k == &code),
                        "Already assigned or full"
                    );
                    let subject: String = msg
                        .lines()
                        .next()
                        .unwrap_or(msg)
                        .trim()
                        .chars()
                        .take(500)
                        .collect();
                    let created = self
                        .action(json!({"op":"task","subject":subject,"description":msg,"assigned":format!("@{code}")}))
                        .await?;
                    let task_id = created["id"].as_str().unwrap_or("").to_string();
                    // AionUI / Cowork web parity: the delegation is a visible
                    // message carrying task + delegation metadata, so the chat
                    // renders it as a Task card (and the assignee's column gets it).
                    let sender_name: String = sqlx::query_scalar(
                        "SELECT name FROM cowork_assistants WHERE code=? LIMIT 1",
                    )
                    .bind(&self.actor)
                    .fetch_optional(self.state.db.pool())
                    .await
                    .ok()
                    .flatten()
                    .unwrap_or_else(|| self.actor.clone());
                    let message_id = new_uuid_v7();
                    let now = chrono::Utc::now().to_rfc3339();
                    let metadata = json!({
                        "delegation": {
                            "from": self.actor,
                            "fromName": sender_name,
                            "to": [code.clone()],
                            "broadcast": false,
                            "taskIds": if task_id.is_empty() { vec![] } else { vec![task_id.clone()] },
                        },
                        "task": { "id": task_id.clone(), "subject": subject, "status": "pending" },
                    });
                    sqlx::query(
                        "INSERT INTO cowork_messages(id,thread_id,sender_type,sender_id,sender_name,content,content_type,status,metadata_json,created_at) \
                         VALUES(?,?,'assistant',?,?,?,'text','sent',?,?)",
                    )
                    .bind(&message_id)
                    .bind(&self.thread)
                    .bind(&self.actor)
                    .bind(&sender_name)
                    .bind(msg)
                    .bind(metadata.to_string())
                    .bind(&now)
                    .execute(self.state.db.pool())
                    .await?;
                    let _ = sqlx::query(
                        "UPDATE cowork_threads SET last_message_at=?,updated_at=? WHERE id=?",
                    )
                    .bind(&now)
                    .bind(&now)
                    .bind(&self.thread)
                    .execute(self.state.db.pool())
                    .await;
                    if let Some(io) = &self.state.io {
                        if let Some(ns) = io.of("/cowork") {
                            let dto = json!({
                                "id": message_id,
                                "threadId": self.thread,
                                "senderType": "assistant",
                                "senderId": self.actor,
                                "senderName": sender_name,
                                "content": msg,
                                "contentType": "text",
                                "status": "sent",
                                "metadataJson": metadata,
                                "toolCallsJson": null,
                                "usageJson": null,
                                "replyToId": null,
                                "forwardedFrom": null,
                                "editedAt": null,
                                "deletedAt": null,
                                "createdAt": now,
                            });
                            let _ = ns
                                .to(format!("thread:{}", self.thread))
                                .emit("message:new", &dto);
                        }
                    }
                    queue.push((code, msg.into(), task_id.clone()));
                    return Ok(json!({"queued":true,"taskId":task_id}));
                }
                ensure!(
                    info["owner"] == true && info["leader"] == self.actor && code != self.actor,
                    "Only the leader can change other members"
                );
                if name == "team_spawn_agent" {
                    codes.push(json!(code))
                } else {
                    codes.retain(|item| item != &code)
                }
                self.action(json!({"op":"roster","assistants":codes,"leader":self.actor}))
                    .await
            }
            _ => bail!("Unsupported Team tool"),
        }
    }
}

#[tokio::test]
async fn delegation_and_owner_mode() -> Result<()> {
    use axum::{extract::State, Json};
    let mut config = vcore_core::AppConfig::from_env();
    let folder = tempfile::tempdir()?;
    config.data_dir = folder.path().to_owned();
    let state = AppState::new(vcore_db::DbPool::open_in_memory().await?, config);
    let codes: Vec<String> = sqlx::query_scalar("SELECT code FROM cowork_assistants LIMIT 2")
        .fetch_all(state.db.pool())
        .await?;
    assert_eq!(codes.len(), 2);
    let Json(team) = crate::team_routes::teams_create(
        State(state.clone()),
        Json(serde_json::from_value(
            json!({"name":"Project","assistants":[codes[0]],"leaderSlot":0}),
        )?),
    )
    .await
    .unwrap();
    let h = Handler {
        state,
        thread: team.id,
        actor: codes[0].clone(),
        queue: Default::default(),
        past: vec![codes[0].clone()],
        delegated: false,
    };
    h.execute("team_spawn_agent", &json!({"code":codes[1]}))
        .await?;
    let job = json!({"to":codes[1],"message":"Summarize the project"});
    assert_eq!(h.execute("team_send_message", &job).await?["queued"], true);
    assert!(h.execute("team_send_message", &job).await.is_err());
    let tasks = h.execute("team_task", &json!({"action":"list"})).await?;
    assert_eq!(tasks.as_array().unwrap().len(), 1);
    h.execute(
        "team_task",
        &json!({"action":"complete","task_id":tasks[0]["id"]}),
    )
    .await?;
    h.execute("team_remove_agent", &json!({"code":codes[1]}))
        .await?;
    h.action(json!({"op":"preferences","ownerMode":true}))
        .await?;
    assert!(h.execute("team_members", &json!({})).await.is_err());
    Ok(())
}
