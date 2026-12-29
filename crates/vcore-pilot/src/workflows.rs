//! Local parameterized workflows & workflow learning (FLOW-1..9).
//! Persisted in SQLite `cowork_pilot_workflows`. Runtime values are strictly bound
//! as literal plain text and never parsed as commands (FLOW-2).

use crate::local_commands::{LocalCommandMatcher, LocalIntent, MAX_BATCH_STEPS};
use crate::types::{DesktopStep, PilotWorkflow};
use anyhow::{anyhow, Result};
use chrono::Utc;
use regex::Regex;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use uuid::Uuid;
use vcore_db::DbPool;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StateCondition {
    Selected(bool),
    Checked(bool),
    Expanded(bool),
}

#[derive(Debug, Clone)]
pub enum CompiledStep {
    Wait,
    LocalStep(DesktopStep, Option<String>), // optional field placeholder
    ClickNamed {
        label: String,
        field: Option<String>,
    },
    Expect {
        label: String,
        field: Option<String>,
        condition: Option<StateCondition>,
        wait_for: bool,
    },
}

#[derive(Debug, Clone)]
pub struct CompiledWorkflow {
    pub steps: Vec<CompiledStep>,
    pub fields: Vec<String>,
    pub uses_states: bool,
}

fn field_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\{\{([a-zA-Z][a-zA-Z0-9_]{0,31})\}\}$").unwrap())
}

fn parse_condition(word: &str) -> Option<StateCondition> {
    match word {
        "selected" => Some(StateCondition::Selected(true)),
        "unselected" => Some(StateCondition::Selected(false)),
        "checked" => Some(StateCondition::Checked(true)),
        "unchecked" => Some(StateCondition::Checked(false)),
        "expanded" => Some(StateCondition::Expanded(true)),
        "collapsed" => Some(StateCondition::Expanded(false)),
        _ => None,
    }
}

/// Compile 1..=8 workflow lines and extract `{{field}}` parameters (FLOW-2, FLOW-7).
pub fn compile_workflow_steps(lines: &[String]) -> Result<CompiledWorkflow> {
    if lines.is_empty() || lines.len() > MAX_BATCH_STEPS {
        return Err(anyhow!("Expected 1-{MAX_BATCH_STEPS} workflow steps."));
    }
    let mut fields_seen = HashSet::new();
    let mut fields = Vec::new();
    let mut uses_states = false;
    let mut compiled = Vec::with_capacity(lines.len());
    let mut matcher = LocalCommandMatcher::default();

    for line in lines {
        if line.len() > 5000 {
            return Err(anyhow!("Workflow step exceeds 5000 characters."));
        }
        let cmd = line.trim();
        if cmd.eq_ignore_ascii_case("wait") {
            compiled.push(CompiledStep::Wait);
            continue;
        }
        let lower = cmd.to_ascii_lowercase();
        if let Some(rest) = lower
            .strip_prefix("click ")
            .map(|_| cmd[6..].trim())
            .filter(|s| !s.is_empty())
        {
            if let Some(cap) = field_re().captures(rest) {
                let fname = cap[1].to_string();
                if fields_seen.insert(fname.clone()) {
                    fields.push(fname.clone());
                }
                compiled.push(CompiledStep::ClickNamed {
                    label: String::new(),
                    field: Some(fname),
                });
            } else {
                if rest.contains('{') || rest.contains('}') || rest.chars().count() > 96 {
                    return Err(anyhow!("Invalid click target `{rest}`."));
                }
                compiled.push(CompiledStep::ClickNamed {
                    label: rest.to_string(),
                    field: None,
                });
            }
            continue;
        }

        let wait_for = lower.starts_with("wait for ");
        let expect = lower.starts_with("expect ");
        if wait_for || expect {
            let raw_rest = if wait_for { cmd[9..].trim() } else { cmd[7..].trim() };
            let mut parts = raw_rest.splitn(2, char::is_whitespace);
            let first = parts.next().unwrap_or("").to_ascii_lowercase();
            let (cond, rest) = if first == "named" {
                uses_states = true;
                (None, parts.next().unwrap_or("").trim())
            } else if let Some(c) = parse_condition(&first) {
                uses_states = true;
                (Some(c), parts.next().unwrap_or("").trim())
            } else {
                (None, raw_rest)
            };
            if rest.is_empty() || rest.chars().count() > 96 {
                return Err(anyhow!("Expected a control name up to 96 characters."));
            }
            if let Some(cap) = field_re().captures(rest) {
                let fname = cap[1].to_string();
                if fields_seen.insert(fname.clone()) {
                    fields.push(fname.clone());
                }
                compiled.push(CompiledStep::Expect {
                    label: String::new(),
                    field: Some(fname),
                    condition: cond,
                    wait_for,
                });
            } else {
                compiled.push(CompiledStep::Expect {
                    label: rest.to_string(),
                    field: None,
                    condition: cond,
                    wait_for,
                });
            }
            continue;
        }

        match matcher.match_input(cmd, false) {
            Some(LocalIntent::Step(step)) => {
                if step.action == "type" {
                    let t = step.text.as_deref().unwrap_or("");
                    if let Some(cap) = field_re().captures(t.trim()) {
                        let fname = cap[1].to_string();
                        if fields_seen.insert(fname.clone()) {
                            fields.push(fname.clone());
                        }
                        compiled.push(CompiledStep::LocalStep(step, Some(fname)));
                    } else if t.contains('{') || t.contains('}') {
                        return Err(anyhow!("Use a clean placeholder such as `type {{query}}`."));
                    } else {
                        compiled.push(CompiledStep::LocalStep(step, None));
                    }
                } else {
                    compiled.push(CompiledStep::LocalStep(step, None));
                }
            }
            _ => return Err(anyhow!("Unknown workflow step `{cmd}`.")),
        }
    }

    Ok(CompiledWorkflow {
        steps: compiled,
        fields,
        uses_states,
    })
}

/// Bind runtime values strictly as literal text into compiled workflow steps (FLOW-2).
pub fn bind_workflow_inputs(
    wf: &CompiledWorkflow,
    arg_text: Option<&str>,
) -> Result<Vec<CompiledStep>> {
    let values: HashMap<String, String> = if wf.fields.is_empty() {
        HashMap::new()
    } else {
        let raw = arg_text
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("Expected inputs: {}", wf.fields.join(", ")))?;
        if raw.starts_with('{') {
            let map: HashMap<String, Value> =
                serde_json::from_str(raw).map_err(|_| anyhow!("Invalid workflow JSON inputs."))?;
            let mut out = HashMap::new();
            for f in &wf.fields {
                let s = map
                    .get(f)
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty() && s.len() <= 5000)
                    .ok_or_else(|| anyhow!("Missing or invalid workflow input `{f}`."))?;
                out.insert(f.clone(), s.to_string());
            }
            out
        } else if wf.fields.len() == 1 {
            let mut out = HashMap::new();
            out.insert(wf.fields[0].clone(), raw.to_string());
            out
        } else {
            return Err(anyhow!(
                "This workflow needs JSON inputs for: {}",
                wf.fields.join(", ")
            ));
        }
    };

    let mut out = Vec::with_capacity(wf.steps.len());
    for s in &wf.steps {
        match s {
            CompiledStep::Wait => out.push(CompiledStep::Wait),
            CompiledStep::LocalStep(step, Some(field)) => {
                let mut cloned = step.clone();
                cloned.text = Some(values[field].clone());
                out.push(CompiledStep::LocalStep(cloned, None));
            }
            CompiledStep::LocalStep(step, None) => {
                out.push(CompiledStep::LocalStep(step.clone(), None));
            }
            CompiledStep::ClickNamed { field: Some(f), .. } => {
                out.push(CompiledStep::ClickNamed {
                    label: values[f].clone(),
                    field: None,
                });
            }
            CompiledStep::ClickNamed { label, field: None } => {
                out.push(CompiledStep::ClickNamed {
                    label: label.clone(),
                    field: None,
                });
            }
            CompiledStep::Expect {
                field: Some(f),
                condition,
                wait_for,
                ..
            } => {
                out.push(CompiledStep::Expect {
                    label: values[f].clone(),
                    field: None,
                    condition: condition.clone(),
                    wait_for: *wait_for,
                });
            }
            CompiledStep::Expect {
                label,
                condition,
                wait_for,
                field: None,
            } => {
                out.push(CompiledStep::Expect {
                    label: label.clone(),
                    field: None,
                    condition: condition.clone(),
                    wait_for: *wait_for,
                });
            }
        }
    }
    Ok(out)
}

/// In-memory workflow learning draft (FLOW-9: never saves personal text; expires after 5 idle min).
#[derive(Debug, Clone)]
pub struct WorkflowLearningDraft {
    pub name: String,
    pub steps: Vec<String>,
    pub updated_at: std::time::Instant,
}

impl WorkflowLearningDraft {
    pub fn new(name: String) -> Self {
        Self {
            name,
            steps: Vec::new(),
            updated_at: std::time::Instant::now(),
        }
    }

    pub fn is_expired(&self) -> bool {
        self.updated_at.elapsed().as_secs() > 300
    }

    pub fn record_step(&mut self, template_line: String) {
        if self.steps.len() < MAX_BATCH_STEPS {
            self.steps.push(template_line);
            self.updated_at = std::time::Instant::now();
        }
    }

    pub fn to_save_command(&self) -> String {
        let json = serde_json::to_string(&self.steps).unwrap_or_else(|_| "[]".into());
        format!("save workflow {} {}", self.name, json)
    }
}

pub async fn list_workflows(db: &DbPool) -> Result<Vec<PilotWorkflow>> {
    let rows: Vec<(String, String, String, String, i64, String, String)> = sqlx::query_as(
        "SELECT id, name, steps_json, fields_json, uses_states, created_at, updated_at \
         FROM cowork_pilot_workflows ORDER BY name ASC",
    )
    .fetch_all(db.pool())
    .await?;

    Ok(rows
        .into_iter()
        .map(|(id, name, steps_json, fields_json, uses_states, created_at, updated_at)| {
            PilotWorkflow {
                id,
                name,
                steps: serde_json::from_str(&steps_json).unwrap_or_default(),
                fields: serde_json::from_str(&fields_json).unwrap_or_default(),
                uses_states: uses_states != 0,
                created_at,
                updated_at,
            }
        })
        .collect())
}

pub async fn save_workflow(db: &DbPool, name: &str, steps: Vec<String>) -> Result<PilotWorkflow> {
    let clean_name = name.trim().to_ascii_lowercase();
    if clean_name.is_empty() || clean_name.len() > 64 || clean_name.contains(char::is_whitespace) {
        return Err(anyhow!("Workflow name must be 1-64 chars with no spaces (use hyphens)."));
    }
    let compiled = compile_workflow_steps(&steps)?;
    let now = Utc::now().to_rfc3339();
    let id = Uuid::now_v7().to_string();
    let steps_json = serde_json::to_string(&steps)?;
    let fields_json = serde_json::to_string(&compiled.fields)?;
    let uses_states = if compiled.uses_states { 1i64 } else { 0i64 };

    sqlx::query(
        "INSERT INTO cowork_pilot_workflows (id, name, steps_json, fields_json, uses_states, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?) \
         ON CONFLICT(name) DO UPDATE SET steps_json = excluded.steps_json, fields_json = excluded.fields_json, \
         uses_states = excluded.uses_states, updated_at = excluded.updated_at",
    )
    .bind(&id)
    .bind(&clean_name)
    .bind(&steps_json)
    .bind(&fields_json)
    .bind(uses_states)
    .bind(&now)
    .bind(&now)
    .execute(db.pool())
    .await?;

    Ok(PilotWorkflow {
        id,
        name: clean_name,
        steps,
        fields: compiled.fields,
        uses_states: compiled.uses_states,
        created_at: now.clone(),
        updated_at: now,
    })
}

pub async fn get_workflow_by_name(db: &DbPool, name: &str) -> Result<Option<PilotWorkflow>> {
    let clean_name = name.trim().to_ascii_lowercase();
    let row: Option<(String, String, String, String, i64, String, String)> = sqlx::query_as(
        "SELECT id, name, steps_json, fields_json, uses_states, created_at, updated_at \
         FROM cowork_pilot_workflows WHERE name = ?",
    )
    .bind(&clean_name)
    .fetch_optional(db.pool())
    .await?;

    Ok(row.map(
        |(id, name, steps_json, fields_json, uses_states, created_at, updated_at)| PilotWorkflow {
            id,
            name,
            steps: serde_json::from_str(&steps_json).unwrap_or_default(),
            fields: serde_json::from_str(&fields_json).unwrap_or_default(),
            uses_states: uses_states != 0,
            created_at,
            updated_at,
        },
    ))
}

pub async fn delete_workflow(db: &DbPool, name: &str) -> Result<bool> {
    let clean_name = name.trim().to_ascii_lowercase();
    let res = sqlx::query("DELETE FROM cowork_pilot_workflows WHERE name = ?")
        .bind(&clean_name)
        .execute(db.pool())
        .await?;
    Ok(res.rows_affected() > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compiles_and_binds_parameterized_workflow_safely() {
        let wf = compile_workflow_steps(&[
            "expect selected Page 1".into(),
            "find on page".into(),
            "type {{query}}".into(),
            "click Next".into(),
        ])
        .expect("compile");
        assert!(wf.uses_states);
        assert_eq!(wf.fields, vec!["query"]);

        let bound = bind_workflow_inputs(&wf, Some("ferry tickets")).expect("bind");
        assert_eq!(bound.len(), 4);
    }
}
