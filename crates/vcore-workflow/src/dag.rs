use anyhow::{anyhow, Context, Result};
use async_trait::async_trait;
use chrono::Utc;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::Duration;
use uuid::Uuid;
use vcore_db::DbPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowNode {
    pub id: String,
    pub kind: String,
    pub label: String,
    #[serde(default)]
    pub config: Value,
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowEdge {
    pub id: String,
    pub source: String,
    pub target: String,
    pub condition: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowDefinition {
    #[serde(default)]
    pub nodes: Vec<WorkflowNode>,
    #[serde(default)]
    pub edges: Vec<WorkflowEdge>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowDto {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub definition_json: WorkflowDefinition,
    pub current_version: i64,
    pub cron_expression: Option<String>,
    pub is_active: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowRunDto {
    pub id: String,
    pub workflow_id: String,
    pub status: String,
    pub triggered_by: Option<String>,
    pub output_json: Option<Value>,
    pub summary: Option<String>,
    pub started_at: String,
    pub finished_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowRunLogDto {
    pub id: String,
    pub run_id: String,
    pub node_id: String,
    pub level: String,
    pub message: String,
    pub detail: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowRunResponse {
    pub run: WorkflowRunDto,
    pub logs: Vec<WorkflowRunLogDto>,
    pub output: Value,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateWorkflowReq {
    pub name: String,
    pub description: Option<String>,
    pub definition_json: WorkflowDefinition,
    pub cron_expression: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateWorkflowReq {
    pub name: Option<String>,
    pub description: Option<String>,
    pub definition_json: Option<WorkflowDefinition>,
    pub cron_expression: Option<String>,
    pub is_active: Option<bool>,
}

/// Host services a workflow needs for AI/shell/agent nodes. The desktop server
/// implements this on top of the configured AI backends, the agent runner, and
/// the thread workspace; tests can omit it for pure DAG runs.
#[async_trait]
pub trait WorkflowRuntime: Send + Sync {
    async fn complete_llm(
        &self,
        prompt: &str,
        system: Option<&str>,
        model: Option<&str>,
    ) -> Result<String>;
    async fn run_agent(
        &self,
        prompt: &str,
        thread_id: Option<&str>,
        assistant: Option<&str>,
    ) -> Result<Value>;
    fn workspace_root(&self) -> PathBuf;
    fn default_thread_id(&self) -> Option<String> {
        None
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellOutput {
    pub ok: bool,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
}

fn truncate_text(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max_chars).collect();
    out.push_str("\n...[truncated]");
    out
}

/// Runs a shell command with a hard timeout. Windows uses PowerShell for
/// parity with workflow commands written for a real shell; other platforms
/// use `/bin/sh -c`.
pub async fn exec_shell(
    command: &str,
    cwd: Option<&Path>,
    timeout_secs: u64,
) -> Result<ShellOutput> {
    if command.trim().is_empty() {
        return Err(anyhow!("shell command is empty"));
    }
    #[cfg(windows)]
    let mut cmd = {
        let mut c = tokio::process::Command::new("powershell");
        c.args(["-NoProfile", "-NonInteractive", "-Command", command]);
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = tokio::process::Command::new("/bin/sh");
        c.args(["-c", command]);
        c
    };
    if let Some(dir) = cwd {
        if !dir.as_os_str().is_empty() {
            cmd.current_dir(dir);
        }
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        cmd.creation_flags(vcore_core::CREATE_NO_WINDOW);
    }
    let child = cmd.spawn().context("failed to start shell command")?;
    let limit = Duration::from_secs(timeout_secs.clamp(1, 600));
    match tokio::time::timeout(limit, child.wait_with_output()).await {
        Ok(res) => {
            let out = res.context("shell command failed")?;
            let stdout = truncate_text(&String::from_utf8_lossy(&out.stdout), 16_000);
            let stderr = truncate_text(&String::from_utf8_lossy(&out.stderr), 16_000);
            let exit_code = out.status.code();
            Ok(ShellOutput {
                ok: out.status.success(),
                exit_code,
                stdout,
                stderr,
                timed_out: false,
            })
        }
        Err(_) => Ok(ShellOutput {
            ok: false,
            exit_code: None,
            stdout: String::new(),
            stderr: format!("Command timed out after {timeout_secs}s"),
            timed_out: true,
        }),
    }
}

/// Validates and orders nodes using Kahn's algorithm; rejects cyclic graphs.
pub fn topological_sort(def: &WorkflowDefinition) -> Result<Vec<String>> {
    let mut in_deg: HashMap<String, usize> = HashMap::new();
    let mut adj: HashMap<String, Vec<String>> = HashMap::new();
    let node_ids: HashSet<String> = def.nodes.iter().map(|n| n.id.clone()).collect();

    for n in &def.nodes {
        in_deg.insert(n.id.clone(), 0);
        adj.entry(n.id.clone()).or_default();
    }

    for e in &def.edges {
        if !node_ids.contains(&e.source) || !node_ids.contains(&e.target) {
            return Err(anyhow!("edge references unknown node"));
        }
        adj.entry(e.source.clone()).or_default().push(e.target.clone());
        *in_deg.entry(e.target.clone()).or_insert(0) += 1;
    }

    let mut q: VecDeque<String> = in_deg
        .iter()
        .filter(|(_, &deg)| deg == 0)
        .map(|(id, _)| id.clone())
        .collect();
    let mut order = Vec::with_capacity(def.nodes.len());

    while let Some(u) = q.pop_front() {
        order.push(u.clone());
        if let Some(nbrs) = adj.get(&u) {
            for v in nbrs {
                if let Some(d) = in_deg.get_mut(v) {
                    *d -= 1;
                    if *d == 0 {
                        q.push_back(v.clone());
                    }
                }
            }
        }
    }

    if order.len() != def.nodes.len() {
        return Err(anyhow!("workflow DAG contains a cycle"));
    }
    Ok(order)
}

pub async fn list_workflows(db: &DbPool) -> Result<Vec<WorkflowDto>> {
    let rows: Vec<(String, String, Option<String>, String, i64, Option<String>, i64, String, String)> =
        sqlx::query_as(
            "SELECT id, name, description, definition_json, current_version, cron_expression, is_active, created_at, updated_at
             FROM cowork_workflows ORDER BY updated_at DESC",
        )
        .fetch_all(db.pool())
        .await?;

    Ok(rows
        .into_iter()
        .map(|r| WorkflowDto {
            id: r.0,
            name: r.1,
            description: r.2,
            definition_json: serde_json::from_str(&r.3).unwrap_or_default(),
            current_version: r.4,
            cron_expression: r.5,
            is_active: r.6 != 0,
            created_at: r.7,
            updated_at: r.8,
        })
        .collect())
}

async fn sync_linked_automation(
    db: &DbPool,
    owner_id: &str,
    workflow_id: &str,
    name: &str,
    cron: Option<&str>,
    is_active: bool,
) {
    if let Err(e) =
        crate::automation::sync_workflow_cron(db, owner_id, workflow_id, name, cron, is_active).await
    {
        tracing::warn!("workflow cron sync failed: {e}");
    }
}

pub async fn create_workflow(
    db: &DbPool,
    owner_id: &str,
    req: CreateWorkflowReq,
) -> Result<WorkflowDto> {
    let name = req.name.trim();
    if name.is_empty() {
        return Err(anyhow!("workflow name is required"));
    }
    let _ = topological_sort(&req.definition_json)?;
    if let Some(cron) = req
        .cron_expression
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        crate::automation::validate_trigger(&json!({ "type": "cron", "cron": cron, "tz": "UTC" }))?;
    }

    let id = Uuid::now_v7().to_string();
    let now = Utc::now().to_rfc3339();
    let def_str = serde_json::to_string(&req.definition_json)?;

    sqlx::query(
        "INSERT INTO cowork_workflows
         (id, name, description, definition_json, cron_expression, current_version, owner_id, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, 1, ?, ?)",
    )
    .bind(&id)
    .bind(name)
    .bind(&req.description)
    .bind(&def_str)
    .bind(&req.cron_expression)
    .bind(owner_id)
    .bind(&now)
    .bind(&now)
    .execute(db.pool())
    .await?;

    sqlx::query(
        "INSERT INTO cowork_workflow_versions (id, workflow_id, version_number, definition_json, created_at)
         VALUES (?, ?, 1, ?, ?)",
    )
    .bind(Uuid::now_v7().to_string())
    .bind(&id)
    .bind(&def_str)
    .bind(&now)
    .execute(db.pool())
    .await?;

    sync_linked_automation(
        db,
        owner_id,
        &id,
        name,
        req.cron_expression.as_deref(),
        true,
    )
    .await;

    Ok(WorkflowDto {
        id,
        name: name.to_string(),
        description: req.description,
        definition_json: req.definition_json,
        current_version: 1,
        cron_expression: req.cron_expression,
        is_active: true,
        created_at: now.clone(),
        updated_at: now,
    })
}

pub async fn update_workflow(db: &DbPool, id: &str, req: UpdateWorkflowReq) -> Result<WorkflowDto> {
    let row: Option<(String, Option<String>, String, i64, Option<String>, i64, String, Option<String>)> =
        sqlx::query_as(
            "SELECT name, description, definition_json, current_version, cron_expression, is_active, created_at, owner_id
             FROM cowork_workflows WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(db.pool())
        .await?;
    let Some((old_name, old_desc, old_def_str, ver, old_cron, is_active, created_at, owner_id)) = row
    else {
        return Err(anyhow!("workflow not found"));
    };

    let def = match req.definition_json {
        Some(d) => {
            let _ = topological_sort(&d)?;
            d
        }
        None => serde_json::from_str(&old_def_str).unwrap_or_default(),
    };
    let next_ver = ver + 1;
    let name = req.name.unwrap_or(old_name);
    let desc = req.description.or(old_desc);
    let cron = req.cron_expression.or(old_cron);
    if let Some(c) = cron
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        crate::automation::validate_trigger(&json!({ "type": "cron", "cron": c, "tz": "UTC" }))?;
    }
    let next_active = req.is_active.unwrap_or(is_active != 0);
    let def_str = serde_json::to_string(&def)?;
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "UPDATE cowork_workflows
         SET name = ?, description = ?, definition_json = ?, cron_expression = ?, is_active = ?, current_version = ?, updated_at = ?
         WHERE id = ?",
    )
    .bind(&name)
    .bind(&desc)
    .bind(&def_str)
    .bind(&cron)
    .bind(if next_active { 1 } else { 0 })
    .bind(next_ver)
    .bind(&now)
    .bind(id)
    .execute(db.pool())
    .await?;

    sqlx::query(
        "INSERT INTO cowork_workflow_versions (id, workflow_id, version_number, definition_json, created_at)
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(Uuid::now_v7().to_string())
    .bind(id)
    .bind(next_ver)
    .bind(&def_str)
    .bind(&now)
    .execute(db.pool())
    .await?;

    sync_linked_automation(
        db,
        owner_id.as_deref().unwrap_or(""),
        id,
        &name,
        cron.as_deref(),
        next_active,
    )
    .await;

    Ok(WorkflowDto {
        id: id.to_string(),
        name,
        description: desc,
        definition_json: def,
        current_version: next_ver,
        cron_expression: cron,
        is_active: next_active,
        created_at,
        updated_at: now,
    })
}

pub async fn delete_workflow(db: &DbPool, id: &str) -> Result<()> {
    sqlx::query("DELETE FROM cowork_workflows WHERE id = ?")
        .bind(id)
        .execute(db.pool())
        .await?;
    sync_linked_automation(db, "", id, "", None, false).await;
    Ok(())
}

pub async fn list_runs(db: &DbPool, workflow_id: &str) -> Result<Vec<WorkflowRunDto>> {
    let rows: Vec<(String, String, String, Option<String>, Option<String>, Option<String>, String, Option<String>)> =
        sqlx::query_as(
            "SELECT id, workflow_id, status, triggered_by, output_json, summary, started_at, finished_at
             FROM cowork_workflow_runs WHERE workflow_id = ? ORDER BY started_at DESC LIMIT 30",
        )
        .bind(workflow_id)
        .fetch_all(db.pool())
        .await?;
    Ok(rows
        .into_iter()
        .map(|r| WorkflowRunDto {
            id: r.0,
            workflow_id: r.1,
            status: r.2,
            triggered_by: r.3,
            output_json: r.4.and_then(|s| serde_json::from_str(&s).ok()),
            summary: r.5,
            started_at: r.6,
            finished_at: r.7,
        })
        .collect())
}

fn template_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\{\{\s*([^}]+?)\s*\}\}").expect("valid template regex"))
}

fn lookup_path(root: &Value, path: &str) -> Value {
    let mut cur = root;
    for seg in path.split('.') {
        let seg = seg.trim();
        if seg.is_empty() {
            continue;
        }
        if let Some(arr) = cur.as_array() {
            match seg.parse::<usize>() {
                Ok(idx) => {
                    let Some(v) = arr.get(idx) else {
                        return Value::Null;
                    };
                    cur = v;
                    continue;
                }
                Err(_) => return Value::Null,
            }
        }
        match cur.get(seg) {
            Some(v) => cur = v,
            None => return Value::Null,
        }
    }
    cur.clone()
}

fn stringify_value(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn build_ctx(input: &Value, nodes: &HashMap<String, Value>, state: &Value) -> Value {
    let mut obj = Map::new();
    obj.insert("input".into(), input.clone());
    obj.insert("state".into(), state.clone());
    if let Some(map) = input.as_object() {
        for (k, v) in map {
            obj.entry(k.clone()).or_insert_with(|| v.clone());
        }
    }
    let nodes_obj: Map<String, Value> = nodes
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    for (k, v) in &nodes_obj {
        obj.insert(k.clone(), v.clone());
    }
    obj.insert("nodes".into(), Value::Object(nodes_obj));
    Value::Object(obj)
}

fn render_template(text: &str, ctx: &Value) -> String {
    template_regex()
        .replace_all(text, |caps: &regex::Captures| {
            let path = caps.get(1).map(|m| m.as_str().trim()).unwrap_or("");
            if path.is_empty() {
                return String::new();
            }
            stringify_value(&lookup_path(ctx, path))
        })
        .into_owned()
}

fn render_value(ctx: &Value, value: &Value) -> Value {
    match value {
        Value::String(s) => Value::String(render_template(s, ctx)),
        Value::Array(items) => Value::Array(items.iter().map(|v| render_value(ctx, v)).collect()),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, v)| (k.clone(), render_value(ctx, v)))
                .collect(),
        ),
        other => other.clone(),
    }
}

fn cfg_str(cfg: &Value, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(v) = cfg.get(*key) {
            if let Some(s) = v.as_str() {
                return Some(s.to_string());
            }
            if !v.is_null() && !v.is_object() && !v.is_array() {
                return Some(v.to_string());
            }
        }
    }
    None
}

fn cfg_i64(cfg: &Value, keys: &[&str]) -> Option<i64> {
    for key in keys {
        if let Some(v) = cfg.get(*key) {
            if let Some(n) = v.as_i64() {
                return Some(n);
            }
            if let Some(f) = v.as_f64() {
                return Some(f.round() as i64);
            }
            if let Some(s) = v.as_str() {
                if let Ok(n) = s.trim().parse::<f64>() {
                    return Some(n.round() as i64);
                }
            }
        }
    }
    None
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().unwrap_or(0.0) != 0.0,
        Value::String(s) => {
            let t = s.trim();
            !t.is_empty() && !t.eq_ignore_ascii_case("false") && t != "0" && !t.eq_ignore_ascii_case("null")
        }
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
    }
}

fn parse_operand(token: &str, ctx: &Value) -> Value {
    let t = token.trim();
    if t.len() >= 2 {
        let bytes = t.as_bytes();
        if (bytes[0] == b'"' && bytes[t.len() - 1] == b'"')
            || (bytes[0] == b'\'' && bytes[t.len() - 1] == b'\'')
        {
            return Value::String(t[1..t.len() - 1].to_string());
        }
    }
    if t.eq_ignore_ascii_case("true") {
        return Value::Bool(true);
    }
    if t.eq_ignore_ascii_case("false") {
        return Value::Bool(false);
    }
    if t.eq_ignore_ascii_case("null") || t.is_empty() {
        return Value::Null;
    }
    if let Ok(n) = t.parse::<f64>() {
        return json!(n);
    }
    let looked = lookup_path(ctx, t);
    if !looked.is_null() {
        return looked;
    }
    Value::String(t.to_string())
}

fn values_equal(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            x.as_f64().unwrap_or(0.0) == y.as_f64().unwrap_or(0.0)
        }
        (Value::Bool(x), Value::String(y)) | (Value::String(y), Value::Bool(x)) => {
            y.trim().eq_ignore_ascii_case(if *x { "true" } else { "false" })
        }
        _ => a == b || stringify_value(a).trim() == stringify_value(b).trim(),
    }
}

fn split_top(expr: &str, sep: &str) -> Option<Vec<String>> {
    let mut parts = Vec::new();
    let mut depth = 0i32;
    let mut quote: Option<char> = None;
    let mut start = 0usize;
    let bytes = expr.as_bytes();
    let sep_bytes = sep.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        let ch = bytes[i] as char;
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            }
            i += 1;
            continue;
        }
        if ch == '\'' || ch == '"' {
            quote = Some(ch);
            i += 1;
            continue;
        }
        if ch == '(' || ch == '[' {
            depth += 1;
        } else if ch == ')' || ch == ']' {
            depth -= 1;
        }
        if depth == 0 && i + sep_bytes.len() <= bytes.len() && &bytes[i..i + sep_bytes.len()] == sep_bytes {
            parts.push(expr[start..i].to_string());
            i += sep_bytes.len();
            start = i;
            continue;
        }
        i += 1;
    }
    if parts.is_empty() {
        None
    } else {
        parts.push(expr[start..].to_string());
        Some(parts)
    }
}

fn find_top_op<'a>(expr: &'a str, ops: &[&'a str]) -> Option<(&'a str, &'a str, &'a str)> {
    let bytes = expr.as_bytes();
    let mut depth = 0i32;
    let mut quote: Option<char> = None;
    let mut i = 0usize;
    while i < bytes.len() {
        let ch = bytes[i] as char;
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            }
            i += 1;
            continue;
        }
        if ch == '\'' || ch == '"' {
            quote = Some(ch);
            i += 1;
            continue;
        }
        if ch == '(' || ch == '[' {
            depth += 1;
        } else if ch == ')' || ch == ']' {
            depth -= 1;
        }
        if depth == 0 {
            for op in ops {
                if expr[i..].starts_with(op) {
                    return Some((op, &expr[..i], &expr[i + op.len()..]));
                }
            }
        }
        i += 1;
    }
    None
}

fn eval_condition(expr: &str, ctx: &Value) -> bool {
    let rendered = render_template(expr, ctx);
    let e = rendered.trim();
    if e.is_empty() {
        return true;
    }
    if let Some(parts) = split_top(e, "||") {
        return parts.iter().any(|p| eval_condition(p, ctx));
    }
    if let Some(parts) = split_top(e, "&&") {
        return parts.iter().all(|p| eval_condition(p, ctx));
    }
    if let Some(rest) = e.strip_prefix('!') {
        if !rest.starts_with('=') {
            return !eval_condition(rest, ctx);
        }
    }
    if let Some((op, left, right)) =
        find_top_op(e, &[" contains ", " startswith ", " endswith ", " matches "])
    {
        let a = parse_operand(left, ctx);
        let b = parse_operand(right, ctx);
        let sa = stringify_value(&a);
        let sb = stringify_value(&b);
        return match op.trim().to_ascii_lowercase().as_str() {
            "contains" => match &a {
                Value::Array(arr) => arr.iter().any(|v| values_equal(v, &b)),
                Value::Object(map) => map.contains_key(sb.trim()),
                _ => sa.contains(&sb),
            },
            "startswith" => sa.starts_with(&sb),
            "endswith" => sa.ends_with(&sb),
            "matches" => Regex::new(&sb).map(|re| re.is_match(&sa)).unwrap_or(false),
            _ => false,
        };
    }
    if let Some((op, left, right)) = find_top_op(e, &["==", "!=", ">=", "<=", ">", "<"]) {
        let a = parse_operand(left, ctx);
        let b = parse_operand(right, ctx);
        return match op {
            "==" => values_equal(&a, &b),
            "!=" => !values_equal(&a, &b),
            ">" | ">=" | "<" | "<=" => {
                let ord = match (a.as_f64(), b.as_f64()) {
                    (Some(x), Some(y)) => x.partial_cmp(&y),
                    _ => Some(stringify_value(&a).cmp(&stringify_value(&b))),
                };
                match (op, ord) {
                    (">", Some(std::cmp::Ordering::Greater)) => true,
                    (">=", Some(std::cmp::Ordering::Greater | std::cmp::Ordering::Equal)) => true,
                    ("<", Some(std::cmp::Ordering::Less)) => true,
                    ("<=", Some(std::cmp::Ordering::Less | std::cmp::Ordering::Equal)) => true,
                    _ => false,
                }
            }
            _ => false,
        };
    }
    truthy(&parse_operand(e, ctx))
}

fn edge_live(
    edge: &WorkflowEdge,
    source: &WorkflowNode,
    source_out: &Value,
    ctx: &Value,
) -> bool {
    let Some(cond) = edge
        .condition
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return true;
    };
    let lower = cond.to_ascii_lowercase();
    if matches!(lower.as_str(), "true" | "false" | "yes" | "no") {
        let want_true = matches!(lower.as_str(), "true" | "yes");
        if source.kind == "if" {
            return source_out
                .get("result")
                .and_then(Value::as_bool)
                .unwrap_or(false)
                == want_true;
        }
        return eval_condition(cond, ctx) == want_true;
    }
    if matches!(lower.as_str(), "success" | "ok" | "error" | "failed") {
        let ok = !source_out
            .get("error")
            .is_some_and(|v| !v.is_null());
        let want_ok = matches!(lower.as_str(), "success" | "ok");
        return ok == want_ok;
    }
    // `if` node outputs are also addressable as `true`/`false` labels.
    if source.kind == "if" {
        if let Some(result) = source_out.get("result").and_then(Value::as_bool) {
            if lower == if result { "true" } else { "false" } {
                return true;
            }
        }
    }
    eval_condition(cond, ctx)
}

async fn insert_log(
    db: &DbPool,
    run_id: &str,
    node_id: &str,
    level: &str,
    message: &str,
    detail: Option<String>,
    logs: &mut Vec<WorkflowRunLogDto>,
) {
    let log_id = Uuid::now_v7().to_string();
    let now = Utc::now().to_rfc3339();
    let _ = sqlx::query(
        "INSERT INTO cowork_workflow_run_logs (id, run_id, node_id, level, message, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&log_id)
    .bind(run_id)
    .bind(node_id)
    .bind(level)
    .bind(message)
    .bind(&detail)
    .bind(&now)
    .execute(db.pool())
    .await;
    logs.push(WorkflowRunLogDto {
        id: log_id,
        run_id: run_id.to_string(),
        node_id: node_id.to_string(),
        level: level.to_string(),
        message: message.to_string(),
        detail,
        created_at: now,
    });
}

pub async fn run_workflow(
    db: &DbPool,
    workflow_id: &str,
    input: Value,
    dry_run: bool,
) -> Result<WorkflowRunResponse> {
    run_workflow_with_runtime(db, None, workflow_id, input, dry_run, None).await
}

/// Executes a workflow DAG with real node semantics.
pub async fn run_workflow_with_runtime(
    db: &DbPool,
    runtime: Option<&dyn WorkflowRuntime>,
    workflow_id: &str,
    input: Value,
    dry_run: bool,
    triggered_by: Option<&str>,
) -> Result<WorkflowRunResponse> {
    let (def_str,): (String,) =
        sqlx::query_as("SELECT definition_json FROM cowork_workflows WHERE id = ?")
            .bind(workflow_id)
            .fetch_one(db.pool())
            .await?;
    let def: WorkflowDefinition = serde_json::from_str(&def_str)?;
    let order = topological_sort(&def)?;
    let node_by_id: HashMap<String, &WorkflowNode> =
        def.nodes.iter().map(|n| (n.id.clone(), n)).collect();
    let incoming: HashMap<String, Vec<&WorkflowEdge>> = {
        let mut map: HashMap<String, Vec<&WorkflowEdge>> = HashMap::new();
        for e in &def.edges {
            map.entry(e.target.clone()).or_default().push(e);
        }
        map
    };

    let run_id = Uuid::now_v7().to_string();
    let started_at = Utc::now().to_rfc3339();
    let mode_tag = if dry_run { "dry-run" } else { "manual" };
    let trigger_tag = triggered_by.unwrap_or(mode_tag);

    sqlx::query(
        "INSERT INTO cowork_workflow_runs (id, workflow_id, definition_json, status, triggered_by, input_json, started_at)
         VALUES (?, ?, ?, 'running', ?, ?, ?)",
    )
    .bind(&run_id)
    .bind(workflow_id)
    .bind(&def_str)
    .bind(trigger_tag)
    .bind(input.to_string())
    .bind(&started_at)
    .execute(db.pool())
    .await?;

    // Load persisted workflow KV state (scope_key = '').
    let mut state_map: Map<String, Value> = Map::new();
    if let Ok(rows) = sqlx::query_as::<_, (String, String)>(
        "SELECT key, value_json FROM cowork_workflow_state WHERE workflow_id = ? AND scope_key = ''",
    )
    .bind(workflow_id)
    .fetch_all(db.pool())
    .await
    {
        for (k, raw) in rows {
            state_map.insert(k, serde_json::from_str(&raw).unwrap_or(Value::Null));
        }
    }

    let mut node_outputs: HashMap<String, Value> = HashMap::new();
    let mut executed: HashSet<String> = HashSet::new();
    let mut skipped: Vec<String> = Vec::new();
    let mut logs: Vec<WorkflowRunLogDto> = Vec::new();
    let mut final_output = json!({ "status": "ok" });
    let mut has_output_node = false;
    let mut failure: Option<String> = None;

    let workspace_root = runtime
        .map(|r| r.workspace_root())
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));

    for node_id in &order {
        let Some(node) = node_by_id.get(node_id).copied() else {
            continue;
        };
        let ctx = build_ctx(
            &input,
            &node_outputs,
            &Value::Object(state_map.clone()),
        );
        let in_edges = incoming.get(node_id).cloned().unwrap_or_default();
        let active = if in_edges.is_empty() {
            true
        } else {
            in_edges.iter().any(|e| {
                if !executed.contains(&e.source) {
                    return false;
                }
                let Some(src_node) = node_by_id.get(&e.source).copied() else {
                    return false;
                };
                let src_out = node_outputs.get(&e.source).cloned().unwrap_or(Value::Null);
                edge_live(e, src_node, &src_out, &ctx)
            })
        };
        if !active {
            skipped.push(node.id.clone());
            insert_log(
                db,
                &run_id,
                &node.id,
                "info",
                &format!("[SKIP] {} ({}) branch not taken", node.label, node.kind),
                None,
                &mut logs,
            )
            .await;
            continue;
        }

        let cfg = render_value(&ctx, &node.config);
        let step_result: Result<Value> = match node.kind.as_str() {
            "start" => Ok(json!({ "started": true, "input": input })),
            "webhook" => Ok(json!({ "payload": input, "received": true })),
            "template" | "transform" => {
                let text = cfg_str(&cfg, &["text", "template"]).unwrap_or_default();
                Ok(json!({ "text": text, "label": node.label }))
            }
            "kv_set" => {
                let key = cfg_str(&cfg, &["key"]).unwrap_or_else(|| node.id.clone());
                let val = cfg.get("value").cloned().unwrap_or(json!("1"));
                if !dry_run {
                    let now = Utc::now().to_rfc3339();
                    sqlx::query(
                        "INSERT INTO cowork_workflow_state (workflow_id, scope_key, key, value_json, updated_at)
                         VALUES (?, '', ?, ?, ?)
                         ON CONFLICT(workflow_id, scope_key, key) DO UPDATE SET
                           value_json = excluded.value_json, updated_at = excluded.updated_at",
                    )
                    .bind(workflow_id)
                    .bind(&key)
                    .bind(val.to_string())
                    .bind(&now)
                    .execute(db.pool())
                    .await?;
                }
                state_map.insert(key.clone(), val.clone());
                Ok(json!({ "kvSet": key, "key": key, "value": val }))
            }
            "kv_get" => {
                let key = cfg_str(&cfg, &["key"]).unwrap_or_else(|| node.id.clone());
                let val = if let Some(v) = state_map.get(&key) {
                    v.clone()
                } else {
                    let row: Option<(String,)> = sqlx::query_as(
                        "SELECT value_json FROM cowork_workflow_state WHERE workflow_id = ? AND scope_key = '' AND key = ?",
                    )
                    .bind(workflow_id)
                    .bind(&key)
                    .fetch_optional(db.pool())
                    .await?;
                    row.and_then(|(s,)| serde_json::from_str::<Value>(&s).ok())
                        .unwrap_or(Value::Null)
                };
                state_map.insert(key.clone(), val.clone());
                Ok(json!({ "kvGet": key, "key": key, "value": val }))
            }
            "if" => {
                let condition = cfg_str(&cfg, &["condition"]).unwrap_or_else(|| "true".into());
                let result = eval_condition(&condition, &ctx);
                Ok(json!({
                    "result": result,
                    "branch": if result { "true" } else { "false" },
                    "condition": condition,
                }))
            }
            "delay" => {
                let ms = cfg_i64(&cfg, &["ms", "delayMs"])
                    .or_else(|| cfg_i64(&cfg, &["seconds"]).map(|s| s * 1000))
                    .unwrap_or(0)
                    .clamp(0, 300_000);
                if !dry_run && ms > 0 {
                    tokio::time::sleep(Duration::from_millis(ms as u64)).await;
                }
                Ok(json!({ "delayedMs": ms, "dryRun": dry_run }))
            }
            "http" => {
                let method = cfg_str(&cfg, &["method"]).unwrap_or_else(|| "GET".into());
                let url = cfg_str(&cfg, &["url"]).unwrap_or_default();
                if url.trim().is_empty() {
                    Err(anyhow!("http node requires a url"))
                } else if dry_run {
                    Ok(json!({ "dryRun": true, "method": method.to_uppercase(), "url": url }))
                } else {
                    let timeout_ms = cfg_i64(&cfg, &["timeoutMs"])
                        .unwrap_or(30_000)
                        .clamp(500, 120_000);
                    let client = reqwest::Client::builder()
                        .timeout(Duration::from_millis(timeout_ms as u64))
                        .build()?;
                    let m = reqwest::Method::from_bytes(method.trim().to_uppercase().as_bytes())
                        .map_err(|_| anyhow!("invalid HTTP method: {method}"))?;
                    let mut req = client.request(m.clone(), &url);
                    if let Some(headers) = cfg.get("headers").and_then(Value::as_object) {
                        for (k, v) in headers {
                            if let Some(s) = v.as_str() {
                                req = req.header(k, s);
                            }
                        }
                    }
                    match cfg.get("body") {
                        Some(Value::Null) | None => {}
                        Some(Value::String(s)) if s.trim().is_empty() => {}
                        Some(Value::String(s)) => {
                            req = req.header("content-type", "application/json").body(s.clone());
                        }
                        Some(v) => {
                            req = req.json(v);
                        }
                    }
                    let resp = req.send().await.context("HTTP request failed")?;
                    let status = resp.status();
                    let text = truncate_text(&resp.text().await.unwrap_or_default(), 32_000);
                    let body = serde_json::from_str::<Value>(&text).unwrap_or(Value::String(text));
                    Ok(json!({
                        "status": status.as_u16(),
                        "ok": status.is_success(),
                        "body": body,
                    }))
                }
            }
            "shell" => {
                let cmd = cfg_str(&cfg, &["cmd", "command"]).unwrap_or_default();
                let cwd_raw = cfg_str(&cfg, &["cwd", "workspace"]);
                let cwd_path = cwd_raw.map(|c| {
                    let p = PathBuf::from(c);
                    if p.is_absolute() {
                        p
                    } else {
                        workspace_root.join(p)
                    }
                });
                let timeout_secs = cfg_i64(&cfg, &["timeoutSecs", "timeout"])
                    .unwrap_or(60)
                    .clamp(1, 600) as u64;
                if dry_run {
                    Ok(json!({ "dryRun": true, "cmd": cmd }))
                } else {
                    let cwd = cwd_path.unwrap_or_else(|| workspace_root.clone());
                    let out = exec_shell(&cmd, Some(&cwd), timeout_secs).await?;
                    let allow_failure = cfg
                        .get("allowFailure")
                        .or_else(|| cfg.get("continueOnError"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let val = json!({
                        "ok": out.ok,
                        "exitCode": out.exit_code,
                        "stdout": out.stdout,
                        "stderr": out.stderr,
                        "timedOut": out.timed_out,
                    });
                    if !out.ok && !allow_failure {
                        Err(anyhow!(
                            "shell command failed: {}",
                            if out.stderr.trim().is_empty() {
                                out.stdout.trim().to_string()
                            } else {
                                out.stderr.trim().to_string()
                            }
                        ))
                    } else {
                        Ok(val)
                    }
                }
            }
            "llm" => {
                let prompt = cfg_str(&cfg, &["prompt"])
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| stringify_value(&input));
                if prompt.trim().is_empty() {
                    Err(anyhow!("llm node requires a prompt"))
                } else if dry_run {
                    Ok(json!({ "dryRun": true, "prompt": prompt }))
                } else {
                    match runtime {
                        Some(rt) => {
                            let system = cfg_str(&cfg, &["system", "systemPrompt"]);
                            let model = cfg_str(&cfg, &["model", "modelId"]);
                            let text = rt
                                .complete_llm(&prompt, system.as_deref(), model.as_deref())
                                .await?;
                            Ok(json!({ "text": text }))
                        }
                        None => Err(anyhow!("LLM node requires a workflow runtime")),
                    }
                }
            }
            "agent" => {
                let prompt = cfg_str(&cfg, &["prompt"])
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| stringify_value(&input));
                if prompt.trim().is_empty() {
                    Err(anyhow!("agent node requires a prompt"))
                } else if dry_run {
                    Ok(json!({ "dryRun": true, "prompt": prompt }))
                } else {
                    match runtime {
                        Some(rt) => {
                            let assistant = cfg_str(&cfg, &["assistant", "assistantCode"]);
                            let thread =
                                cfg_str(&cfg, &["threadId"]).or_else(|| rt.default_thread_id());
                            let out = rt
                                .run_agent(&prompt, thread.as_deref(), assistant.as_deref())
                                .await?;
                            Ok(out)
                        }
                        None => Err(anyhow!("agent node requires a workflow runtime")),
                    }
                }
            }
            "extract" => {
                let from = cfg_str(&cfg, &["from", "source"]);
                let source = match from {
                    Some(path) => lookup_path(&ctx, &path),
                    None => {
                        if input.is_object() {
                            input.clone()
                        } else {
                            ctx.clone()
                        }
                    }
                };
                if let Some(fields) = cfg.get("fields").and_then(Value::as_array) {
                    let mut out = Map::new();
                    for f in fields {
                        if let Some(name) = f.as_str() {
                            out.insert(name.to_string(), lookup_path(&source, name));
                        }
                    }
                    Ok(Value::Object(out))
                } else if let Some(pattern) = cfg_str(&cfg, &["pattern", "regex"]) {
                    let re = Regex::new(&pattern).map_err(|e| anyhow!("invalid regex: {e}"))?;
                    let text = stringify_value(&source);
                    match re.captures(&text) {
                        None => Ok(json!({ "matched": false, "value": null })),
                        Some(caps) => {
                            let mut out = Map::new();
                            for (i, cap) in caps.iter().enumerate() {
                                if let Some(m) = cap {
                                    out.insert(i.to_string(), Value::String(m.as_str().to_string()));
                                }
                            }
                            Ok(json!({ "matched": true, "captures": Value::Object(out) }))
                        }
                    }
                } else if let Some(path) = cfg_str(&cfg, &["path"]) {
                    Ok(lookup_path(&source, &path))
                } else {
                    Ok(source)
                }
            }
            "output" => {
                let out = if let Some(v) = cfg.get("value") {
                    v.clone()
                } else if let Some(text) = cfg_str(&cfg, &["text", "template"]) {
                    json!({ "text": text })
                } else {
                    let results: Map<String, Value> = node_outputs
                        .iter()
                        .map(|(k, v)| (k.clone(), v.clone()))
                        .collect();
                    json!({
                        "status": "ok",
                        "input": input,
                        "results": Value::Object(results),
                        "state": state_map,
                    })
                };
                final_output = out.clone();
                has_output_node = true;
                Ok(out)
            }
            other => Ok(json!({
                "node": node.label,
                "kind": other,
                "dryRun": dry_run,
                "unsupported": true,
            })),
        };

        match step_result {
            Ok(step_out) => {
                node_outputs.insert(node.id.clone(), step_out.clone());
                executed.insert(node.id.clone());
                let detail = Some(truncate_text(&step_out.to_string(), 4000));
                let msg = format!(
                    "[{}] {} ({}) completed",
                    if dry_run { "DRY" } else { "RUN" },
                    node.label,
                    node.kind
                );
                insert_log(db, &run_id, &node.id, "info", &msg, detail, &mut logs).await;
            }
            Err(e) => {
                let msg = format!("[ERROR] {} ({}) failed: {e}", node.label, node.kind);
                insert_log(
                    db,
                    &run_id,
                    &node.id,
                    "error",
                    &msg,
                    Some(e.to_string()),
                    &mut logs,
                )
                .await;
                failure = Some(e.to_string());
                break;
            }
        }
    }

    if !has_output_node && failure.is_none() {
        let results: Map<String, Value> = node_outputs
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        final_output = json!({
            "status": "ok",
            "dryRun": dry_run,
            "nodesExecuted": executed.len(),
            "skipped": skipped,
            "results": Value::Object(results),
            "state": state_map,
        });
    }

    let finished_at = Utc::now().to_rfc3339();
    let status = if failure.is_some() { "failed" } else { "completed" };
    let summary = match &failure {
        Some(err) => format!(
            "Failed after {} of {} nodes ({}): {}",
            executed.len(),
            def.nodes.len(),
            trigger_tag,
            truncate_text(err, 300)
        ),
        None => format!(
            "Executed {} nodes, skipped {} ({})",
            executed.len(),
            skipped.len(),
            trigger_tag
        ),
    };
    sqlx::query(
        "UPDATE cowork_workflow_runs SET status = ?, output_json = ?, summary = ?, finished_at = ? WHERE id = ?",
    )
    .bind(status)
    .bind(final_output.to_string())
    .bind(&summary)
    .bind(&finished_at)
    .bind(&run_id)
    .execute(db.pool())
    .await?;

    Ok(WorkflowRunResponse {
        run: WorkflowRunDto {
            id: run_id,
            workflow_id: workflow_id.to_string(),
            status: status.to_string(),
            triggered_by: Some(trigger_tag.to_string()),
            output_json: Some(final_output.clone()),
            summary: Some(summary),
            started_at,
            finished_at: Some(finished_at),
        },
        logs,
        output: final_output,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn dag_detects_cycles_and_runs_topological_pipeline() {
        let cyclic = WorkflowDefinition {
            nodes: vec![
                WorkflowNode { id: "a".into(), kind: "start".into(), label: "A".into(), config: json!({}), x: 0.0, y: 0.0 },
                WorkflowNode { id: "b".into(), kind: "output".into(), label: "B".into(), config: json!({}), x: 100.0, y: 0.0 },
            ],
            edges: vec![
                WorkflowEdge { id: "e1".into(), source: "a".into(), target: "b".into(), condition: None },
                WorkflowEdge { id: "e2".into(), source: "b".into(), target: "a".into(), condition: None },
            ],
        };
        assert!(topological_sort(&cyclic).is_err());

        let db = DbPool::open_in_memory().await.unwrap();
        let (owner_id,): (String,) = sqlx::query_as("SELECT id FROM users LIMIT 1")
            .fetch_one(db.pool())
            .await
            .unwrap();
        let valid = WorkflowDefinition {
            nodes: vec![
                WorkflowNode { id: "n1".into(), kind: "start".into(), label: "Start".into(), config: json!({}), x: 40.0, y: 80.0 },
                WorkflowNode { id: "n2".into(), kind: "kv_set".into(), label: "Store Flag".into(), config: json!({"key":"ok","value":"yes"}), x: 220.0, y: 80.0 },
                WorkflowNode { id: "n3".into(), kind: "output".into(), label: "Result".into(), config: json!({}), x: 400.0, y: 80.0 },
            ],
            edges: vec![
                WorkflowEdge { id: "e1".into(), source: "n1".into(), target: "n2".into(), condition: None },
                WorkflowEdge { id: "e2".into(), source: "n2".into(), target: "n3".into(), condition: None },
            ],
        };
        let wf = create_workflow(
            &db,
            &owner_id,
            CreateWorkflowReq {
                name: "Pipeline Test".into(),
                description: None,
                definition_json: valid,
                cron_expression: None,
            },
        )
        .await
        .unwrap();
        let res = run_workflow(&db, &wf.id, json!({"hello":"world"}), false).await.unwrap();
        assert_eq!(res.run.status, "completed");
        assert_eq!(res.logs.len(), 3);
        assert_eq!(res.output["results"]["n2"]["value"], "yes");
    }

    #[tokio::test]
    async fn branches_skip_inactive_nodes_and_shell_runs() {
        let db = DbPool::open_in_memory().await.unwrap();
        let (owner_id,): (String,) = sqlx::query_as("SELECT id FROM users LIMIT 1")
            .fetch_one(db.pool())
            .await
            .unwrap();
        let valid = WorkflowDefinition {
            nodes: vec![
                WorkflowNode { id: "n1".into(), kind: "start".into(), label: "Start".into(), config: json!({}), x: 0.0, y: 0.0 },
                WorkflowNode { id: "n2".into(), kind: "if".into(), label: "Check".into(), config: json!({"condition":"{{input.flag}} == true"}), x: 100.0, y: 0.0 },
                WorkflowNode { id: "n3".into(), kind: "template".into(), label: "Yes".into(), config: json!({"text":"yes {{input.name}}"}), x: 200.0, y: 0.0 },
                WorkflowNode { id: "n4".into(), kind: "template".into(), label: "No".into(), config: json!({"text":"no"}), x: 200.0, y: 100.0 },
                WorkflowNode { id: "n5".into(), kind: "output".into(), label: "Out".into(), config: json!({"value":"done"}), x: 300.0, y: 0.0 },
            ],
            edges: vec![
                WorkflowEdge { id: "e1".into(), source: "n1".into(), target: "n2".into(), condition: None },
                WorkflowEdge { id: "e2".into(), source: "n2".into(), target: "n3".into(), condition: Some("true".into()) },
                WorkflowEdge { id: "e3".into(), source: "n2".into(), target: "n4".into(), condition: Some("false".into()) },
                WorkflowEdge { id: "e4".into(), source: "n3".into(), target: "n5".into(), condition: None },
                WorkflowEdge { id: "e5".into(), source: "n4".into(), target: "n5".into(), condition: None },
            ],
        };
        let wf = create_workflow(
            &db,
            &owner_id,
            CreateWorkflowReq {
                name: "Branch Test".into(),
                description: None,
                definition_json: valid,
                cron_expression: None,
            },
        )
        .await
        .unwrap();
        let res = run_workflow(&db, &wf.id, json!({"flag": true, "name":"vc"}), false)
            .await
            .unwrap();
        assert_eq!(res.run.status, "completed");
        assert_eq!(res.output, json!("done"));
        assert!(res.logs.iter().any(|l| l.node_id == "n4" && l.message.contains("SKIP")));
        assert!(res
            .logs
            .iter()
            .any(|l| l.node_id == "n3" && l.detail.as_deref().unwrap_or("").contains("yes vc")));
    }
}
