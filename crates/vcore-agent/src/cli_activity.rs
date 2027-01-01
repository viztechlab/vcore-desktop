use super::*;

// Native steps describe work performed by AGY. Keep them out of tool dispatch,
// permission prompts, automatic retries, and provider history replay.
#[derive(Default)]
pub(super) struct Timeline {
    pub records: Vec<Value>,
}

fn preview(value: &Value, limit: usize) -> Value {
    if value.is_null() {
        return Value::Null;
    }
    let raw = value
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| value.to_string());
    if raw.len() <= limit {
        return value.clone();
    }
    Value::String(format!(
        "{}\n[Preview truncated]",
        raw.chars().take(limit / 2).collect::<String>()
    ))
}

impl Timeline {
    pub fn update(&mut self, step: Value, location: &str, message: &str) -> Option<usize> {
        let index = step["step_index"].as_u64()?;
        let id = format!("agy-{message}-{index}");
        let pos = self
            .records
            .iter()
            .position(|r| r["id"] == id)
            .unwrap_or(self.records.len());
        if pos == self.records.len() {
            if pos >= 512 {
                return None;
            }
            self.records.push(json!({"id":id,"name":"agy_step","observation":true,"status":"running",
                "args":{"agy":true,"location":location,"stepIndex":index,"startedAt":Utc::now().timestamp_millis()},
                "result":{}}));
        }
        let row = &mut self.records[pos];
        if row["status"] != "running" && step["state"] == "ACTIVE" {
            return None;
        }
        let info = &step["tool_info"];
        let name = step["tool_name"]
            .as_str()
            .or_else(|| info["name"].as_str())
            .or_else(|| step["subagent_info"].is_object().then_some("subagent"))
            .or_else(|| step["step_type"].as_str());
        if let Some(name) = name.filter(|s| *s != "tool" || row["args"]["tool"].is_null()) {
            row["args"]["tool"] = json!(name.chars().take(96).collect::<String>());
        }
        if let Some(provider) = step["provider"].as_str().filter(|s| !s.is_empty()) {
            row["args"]["provider"] = json!(provider);
        }
        if !info["parameters"].is_null() {
            row["args"]["parameters"] = preview(&info["parameters"], 16384);
        }
        if let Some(seconds) = step["duration_seconds"].as_f64() {
            row["durationMs"] = json!((seconds * 1000.0).round() as u64);
        }
        if !info["output"].is_null() {
            row["result"]["output"] = preview(&info["output"], 16384);
        }
        if let Some(diff) = info
            .get("diff")
            .or_else(|| info.pointer("/output/diff"))
            .or_else(|| {
                info.get("output").filter(|v| {
                    v.as_str().is_some_and(|s| {
                        s.starts_with("diff --git ")
                            || (s.starts_with("--- ")
                                && s.contains("\n+++ ")
                                && s.contains("\n@@ "))
                    })
                })
            })
            .and_then(Value::as_str)
            .filter(|s| s.len() <= 65536)
        {
            row["result"]["diff"] = json!(diff);
        }
        if let Some(children) = step
            .pointer("/subagent_info/subagents")
            .and_then(Value::as_array)
        {
            row["result"]["subagents"] =
                json!(children.iter().take(32).map(|child|json!({
                "name":preview(&child["type_name"],128),"role":preview(&child["role"],256),
                "id":preview(&child["conversation_id"],128),"state":preview(&child["state"],32)
            })).collect::<Vec<_>>());
        }
        if step["usage"].is_object() {
            row["result"]["usage"] = preview(&step["usage"], 2048);
        }
        if !info["error"].is_null()
            || matches!(
                step["state"].as_str(),
                Some("FAILED" | "ERROR" | "CANCELLED")
            )
        {
            row["status"] = json!("error");
            row["result"]["error"] = preview(&info["error"], 2048);
        } else if step["state"] == "DONE" && row["status"] != "error" {
            row["status"] = json!("ok");
        }
        Some(pos)
    }

    pub async fn emit(
        &self,
        pos: usize,
        tx: &mpsc::Sender<AgentEvent>,
        thread: &str,
        message: &str,
    ) {
        let row = &self.records[pos];
        let _ = tx
            .send(AgentEvent::Tool {
                thread_id: thread.into(),
                message_id: message.into(),
                tool_call_id: row["id"].as_str().unwrap().into(),
                name: "agy_step".into(),
                status: row["status"].as_str().unwrap().into(),
                args: Some(row["args"].clone()),
                result: Some(row["result"].clone()),
                duration_ms: row["durationMs"].as_u64(),
            })
            .await;
    }

    pub async fn persist(&self, db: &DbPool, message: &str) -> Result<()> {
        sqlx::query("UPDATE cowork_messages SET tool_calls_json=? WHERE id=?")
            .bind(serde_json::to_string(&self.records)?)
            .bind(message)
            .execute(db.pool())
            .await?;
        Ok(())
    }

    pub async fn finish(
        &mut self,
        tx: &mpsc::Sender<AgentEvent>,
        thread: &str,
        message: &str,
        db: &DbPool,
    ) -> Result<()> {
        for i in 0..self.records.len() {
            if self.records[i]["status"] == "running" {
                self.records[i]["status"] = json!("error");
                self.records[i]["result"]["error"] =
                    json!("Stream ended before completion was confirmed.");
                self.emit(i, tx, thread, message).await;
            }
        }
        if !self.records.is_empty() {
            self.persist(db, message).await?;
        }
        Ok(())
    }
}

pub(super) async fn remote_turn(
    db: &DbPool,
    key: Option<[u8; 32]>,
    binding: (String, String),
    req: LlmRequest,
    tx: mpsc::Sender<LlmEvent>,
) -> Result<()> {
    let key = key.ok_or_else(|| anyhow!("Remote credentials unavailable"))?;
    let ws = vcore_remote::get_workspace(db, &binding.0).await?;
    let scope = format!("{}:{}", ws.id, binding.1);
    let (mut stream, args, input) = vcore_llm::antigravity::AgyStream::remote(&req, &scope)?;
    let (send, mut receive) = mpsc::channel::<String>(32);
    let run = vcore_remote::agy::stream(db, &key, &ws, &binding.1, &args, input, send);
    let parse = async {
        while let Some(line) = receive.recv().await {
            stream.line(line.trim(), &tx).await?;
        }
        anyhow::ensure!(
            stream.finished && stream.saw_output,
            "Remote AGY did not return a complete answer"
        );
        Ok::<_, anyhow::Error>(())
    };
    tokio::try_join!(run, parse)?;
    tx.send(LlmEvent::Done {
        finish_reason: "stop".into(),
    })
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn updates_merge_and_never_become_tool_requests() {
        let mut t = Timeline::default();
        t.update(
            json!({"step_index":2,"step_type":"tool","tool_name":"run_command","state":"ACTIVE",
            "tool_info":{"parameters":{"CommandLine":"echo example"}}}),
            "Local",
            "a",
        );
        t.update(
            json!({"step_index":2,"step_type":"tool","state":"DONE","duration_seconds":0.25,
            "tool_info":{"output":"example"},"usage":{"input_tokens":12}}),
            "Local",
            "a",
        );
        assert_eq!(t.records.len(), 1);
        let row = &t.records[0];
        assert_eq!(row["durationMs"], 250);
        assert_eq!(row["args"]["parameters"]["CommandLine"], "echo example");
        assert_eq!(row["args"]["tool"], "run_command");
        assert_eq!(row["status"], "ok");
        assert!(replay_persisted_tool_calls(&json!(t.records).to_string(), 0).is_none());
    }
}
