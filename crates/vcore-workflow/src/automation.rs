//! Automations: trigger + action + lifecycle (OpenCode Automation parity).
//!
//! Timer triggers (`at`, `every`, `cron`) and event triggers (`event`) run a
//! `prompt`, `shell`, `workflow`, or `code` action. The server owns the tick;
//! this module owns definitions, scheduling math, and persistence.

use anyhow::{anyhow, bail, Result};
use chrono::{DateTime, Datelike, LocalResult, NaiveDateTime, TimeZone, Timelike, Utc};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::Row;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationDto {
    pub id: String,
    pub name: String,
    pub trigger: Value,
    pub tz: String,
    pub action: Value,
    pub status: String,
    pub next_due_at: Option<String>,
    pub expires_at: Option<String>,
    pub timeout_secs: Option<i64>,
    pub state: Option<Value>,
    pub run_count: i64,
    pub last_run_at: Option<String>,
    pub last_outcome: Option<String>,
    pub last_output: Option<String>,
    pub last_error: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRunDto {
    pub id: String,
    pub automation_id: String,
    pub trigger_kind: String,
    pub status: String,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub output: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateAutomationReq {
    pub name: String,
    pub trigger: Value,
    pub tz: Option<String>,
    pub action: Value,
    pub expires_at: Option<String>,
    pub timeout_secs: Option<i64>,
    pub state: Option<Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAutomationReq {
    pub name: Option<String>,
    pub trigger: Option<Value>,
    pub tz: Option<String>,
    pub action: Option<Value>,
    pub expires_at: Option<String>,
    pub timeout_secs: Option<i64>,
    pub state: Option<Value>,
    pub status: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmitEventReq {
    pub event: String,
    #[serde(default)]
    pub payload: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmitEventResult {
    pub matched: usize,
    pub triggered: Vec<String>,
}

fn uuid() -> String {
    Uuid::now_v7().to_string()
}

fn fmt_time(dt: DateTime<Utc>) -> String {
    dt.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

fn parse_naive(s: &str) -> Option<NaiveDateTime> {
    if let Ok(dt) = NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S") {
        return Some(dt);
    }
    if let Ok(dt) = NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M") {
        return Some(dt);
    }
    if let Ok(dt) = NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S") {
        return Some(dt);
    }
    if let Ok(dt) = NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M") {
        return Some(dt);
    }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        return d.and_hms_opt(0, 0, 0);
    }
    None
}

fn parse_tz(name: &str) -> Tz {
    name.trim()
        .parse::<Tz>()
        .unwrap_or(chrono_tz::UTC)
}

fn parse_time_in(raw: &str, tz_name: &str) -> Option<DateTime<Utc>> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Some(dt.with_timezone(&Utc));
    }
    let naive = parse_naive(s)?;
    let tz = parse_tz(tz_name);
    match tz.from_local_datetime(&naive) {
        LocalResult::Single(dt) => Some(dt.with_timezone(&Utc)),
        LocalResult::Ambiguous(a, b) => Some(a.min(b).with_timezone(&Utc)),
        LocalResult::None => None,
    }
}

/// Parse a human duration such as "90 seconds", "5 minutes", "2 hours",
/// "1 day" or shorthand "15m". Returns seconds.
pub fn parse_duration_secs(raw: &str) -> Result<i64> {
    let s = raw.trim().to_lowercase();
    if s.is_empty() {
        bail!("Duration is required");
    }
    let parts: Vec<&str> = s.split_whitespace().collect();
    let (num, unit) = if parts.len() == 2 {
        (parts[0], parts[1])
    } else if parts.len() == 1 {
        let p = parts[0];
        let split = p
            .find(|c: char| !c.is_ascii_digit() && c != '.')
            .unwrap_or(p.len());
        (&p[..split], &p[split..])
    } else {
        bail!("Invalid duration: {raw}");
    };
    let n: f64 = num.parse().map_err(|_| anyhow!("Invalid duration: {raw}"))?;
    let mult: f64 = match unit.trim_end_matches('s') {
        "s" | "sec" | "second" => 1.0,
        "m" | "min" | "minute" => 60.0,
        "h" | "hr" | "hour" => 3600.0,
        "d" | "day" => 86400.0,
        "w" | "week" => 604800.0,
        other => {
            // bare number means seconds
            if other.is_empty() {
                1.0
            } else {
                bail!("Unknown duration unit: {other}");
            }
        }
    };
    let secs = (n * mult).round() as i64;
    if secs <= 0 {
        bail!("Duration must be positive");
    }
    Ok(secs)
}

pub fn parse_at(raw: &str, now: DateTime<Utc>) -> Result<DateTime<Utc>> {
    parse_at_in(raw, now, "UTC")
}

/// Parses an absolute time (in `tz` when no offset is given) or relative
/// `"in <duration>"` string.
pub fn parse_at_in(raw: &str, now: DateTime<Utc>, tz: &str) -> Result<DateTime<Utc>> {
    let s = raw.trim();
    if let Some(rest) = s.strip_prefix("in ").or_else(|| s.strip_prefix("In ")) {
        let secs = parse_duration_secs(rest)?;
        return Ok(now + chrono::Duration::seconds(secs));
    }
    parse_time_in(s, tz).ok_or_else(|| anyhow!("Invalid time: {raw}"))
}

fn month_num(s: &str) -> Option<u32> {
    match s {
        "jan" => Some(1),
        "feb" => Some(2),
        "mar" => Some(3),
        "apr" => Some(4),
        "may" => Some(5),
        "jun" => Some(6),
        "jul" => Some(7),
        "aug" => Some(8),
        "sep" => Some(9),
        "oct" => Some(10),
        "nov" => Some(11),
        "dec" => Some(12),
        _ => s.parse().ok(),
    }
}

fn dow_num(s: &str) -> Option<u32> {
    match s {
        "sun" => Some(0),
        "mon" => Some(1),
        "tue" => Some(2),
        "wed" => Some(3),
        "thu" => Some(4),
        "fri" => Some(5),
        "sat" => Some(6),
        _ => s.parse::<u32>().ok().map(|v| if v == 7 { 0 } else { v }),
    }
}

fn cron_field_matches(field: &str, value: u32, min: u32, max: u32, names: bool) -> bool {
    for part in field.split(',') {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        let (range, step) = match part.split_once('/') {
            Some((r, s)) => (r, s.parse::<u32>().unwrap_or(1).max(1)),
            None => (part, 1),
        };
        let (lo, hi) = if range == "*" || range == "?" {
            (min, max)
        } else if let Some((a, b)) = range.split_once('-') {
            let parse = |x: &str| -> Option<u32> {
                if names {
                    month_num(x).or_else(|| dow_num(x))
                } else {
                    x.parse().ok()
                }
            };
            match (parse(a.trim()), parse(b.trim())) {
                (Some(a), Some(b)) if a <= b => (a, b),
                _ => continue,
            }
        } else {
            let v = if names {
                month_num(range).or_else(|| dow_num(range))
            } else {
                range.parse::<u32>().ok()
            };
            match v {
                Some(v) => (v, v),
                None => continue,
            }
        };
        let mut v = lo;
        while v <= hi {
            if v == value && (v - lo) % step == 0 {
                return true;
            }
            v += 1;
        }
    }
    false
}

fn cron_matches_naive(parts: &[&str], t: NaiveDateTime) -> bool {
    let dom_wild = parts[2] == "*" || parts[2] == "?";
    let dow_wild = parts[4] == "*" || parts[4] == "?";
    let dom_ok = cron_field_matches(parts[2], t.day(), 1, 31, false);
    let dow_ok = cron_field_matches(parts[4], t.weekday().num_days_from_sunday(), 0, 6, true);
    let day_ok = if dom_wild && dow_wild {
        true
    } else if dom_wild {
        dow_ok
    } else if dow_wild {
        dom_ok
    } else {
        dom_ok || dow_ok
    };
    day_ok
        && cron_field_matches(parts[3], t.month(), 1, 12, true)
        && cron_field_matches(parts[1], t.hour(), 0, 23, false)
        && cron_field_matches(parts[0], t.minute(), 0, 59, false)
}

/// Next matching UTC instant strictly after `after` for a standard 5-field cron.
pub fn next_cron(expr: &str, after: DateTime<Utc>) -> Option<DateTime<Utc>> {
    next_cron_tz(expr, after, "UTC")
}

/// Next matching instant strictly after `after`, evaluating cron fields in `tz`.
pub fn next_cron_tz(expr: &str, after: DateTime<Utc>, tz_name: &str) -> Option<DateTime<Utc>> {
    let parts: Vec<&str> = expr.split_whitespace().collect();
    if parts.len() != 5 {
        return None;
    }
    let tz = parse_tz(tz_name);
    let local_after = after.with_timezone(&tz).naive_local();
    let mut t = local_after.with_second(0)?.with_nanosecond(0)? + chrono::Duration::minutes(1);
    // Cap the scan at ~2 years so an impossible expression doesn't spin.
    for _ in 0..(60 * 24 * 366 * 2) {
        if cron_matches_naive(&parts, t) {
            match tz.from_local_datetime(&t) {
                LocalResult::Single(dt) => return Some(dt.with_timezone(&Utc)),
                LocalResult::Ambiguous(a, _) => return Some(a.with_timezone(&Utc)),
                LocalResult::None => {}
            }
        }
        t += chrono::Duration::minutes(1);
    }
    None
}

pub fn validate_trigger(trigger: &Value) -> Result<()> {
    let tz = trigger
        .get("tz")
        .and_then(Value::as_str)
        .unwrap_or("UTC")
        .to_string();
    validate_trigger_with_tz(trigger, &tz)
}

pub fn validate_trigger_with_tz(trigger: &Value, tz: &str) -> Result<()> {
    let kind = trigger.get("type").and_then(Value::as_str).unwrap_or("");
    match kind {
        "at" => {
            let raw = trigger.get("at").and_then(Value::as_str).unwrap_or("").trim();
            if raw.is_empty() {
                bail!("at trigger requires a time");
            }
            parse_at_in(raw, Utc::now(), tz)?;
        }
        "every" => {
            let raw = trigger.get("every").and_then(Value::as_str).unwrap_or("");
            parse_duration_secs(raw)?;
        }
        "cron" => {
            let expr = trigger.get("cron").and_then(Value::as_str).unwrap_or("");
            if expr.split_whitespace().count() != 5 {
                bail!("cron trigger needs 5 fields");
            }
            if next_cron_tz(expr, Utc::now(), tz).is_none() {
                bail!("cron expression never matches");
            }
        }
        "event" => {
            let name = trigger.get("event").and_then(Value::as_str).unwrap_or("").trim();
            if name.is_empty() {
                bail!("event trigger requires an event name");
            }
        }
        _ => bail!("Unknown trigger type"),
    }
    Ok(())
}

pub fn validate_action(action: &Value) -> Result<()> {
    let kind = action.get("type").and_then(Value::as_str).unwrap_or("");
    match kind {
        "prompt" => {
            let prompt = action.get("prompt").and_then(Value::as_str).unwrap_or("").trim();
            let thread = action.get("threadId").and_then(Value::as_str).unwrap_or("").trim();
            if prompt.is_empty() {
                bail!("prompt action requires a prompt");
            }
            if thread.is_empty() {
                bail!("prompt action requires a threadId");
            }
        }
        "shell" => {
            let cmd = action.get("command").and_then(Value::as_str).unwrap_or("").trim();
            if cmd.is_empty() {
                bail!("shell action requires a command");
            }
        }
        "workflow" => {
            let id = action.get("workflowId").and_then(Value::as_str).unwrap_or("").trim();
            if id.is_empty() {
                bail!("workflow action requires a workflowId");
            }
        }
        "code" => {
            let code = action.get("code").and_then(Value::as_str).unwrap_or("").trim();
            if code.is_empty() {
                bail!("code action requires code");
            }
        }
        _ => bail!("Unknown action type"),
    }
    Ok(())
}

/// Next occurrence of a trigger after `now`, or None for event triggers / done.
pub fn compute_next_due(trigger: &Value, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    compute_next_due_in(trigger, now, "UTC")
}

pub fn compute_next_due_in(trigger: &Value, now: DateTime<Utc>, tz: &str) -> Option<DateTime<Utc>> {
    let kind = trigger.get("type").and_then(Value::as_str).unwrap_or("");
    match kind {
        "at" => trigger
            .get("at")
            .and_then(Value::as_str)
            .and_then(|raw| parse_at_in(raw, now, tz).ok()),
        "every" => trigger
            .get("every")
            .and_then(Value::as_str)
            .and_then(|raw| parse_duration_secs(raw).ok())
            .map(|secs| now + chrono::Duration::seconds(secs)),
        "cron" => trigger
            .get("cron")
            .and_then(Value::as_str)
            .and_then(|expr| next_cron_tz(expr, now, tz)),
        _ => None,
    }
}

fn row_to_dto(row: &sqlx::sqlite::SqliteRow) -> AutomationDto {
    let state_raw: Option<String> = row.get("state_json");
    AutomationDto {
        id: row.get("id"),
        name: row.get("name"),
        trigger: serde_json::from_str(&row.get::<String, _>("trigger_json")).unwrap_or(Value::Null),
        tz: row.get("tz"),
        action: serde_json::from_str(&row.get::<String, _>("action_json")).unwrap_or(Value::Null),
        status: row.get("status"),
        next_due_at: row.get("next_due_at"),
        expires_at: row.get("expires_at"),
        timeout_secs: row.get("timeout_secs"),
        state: state_raw.and_then(|s| serde_json::from_str::<Value>(&s).ok()),
        run_count: row.get("run_count"),
        last_run_at: row.get("last_run_at"),
        last_outcome: row.get("last_outcome"),
        last_output: row.get("last_output"),
        last_error: row.get("last_error"),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    }
}

pub async fn list_automations(db: &vcore_db::DbPool) -> Result<Vec<AutomationDto>> {
    let rows = sqlx::query(
        "SELECT id,name,trigger_json,tz,action_json,status,next_due_at,expires_at,timeout_secs,state_json,\
         run_count,last_run_at,last_outcome,last_output,last_error,created_at,updated_at \
         FROM cowork_automations ORDER BY created_at DESC",
    )
    .fetch_all(db.pool())
    .await?;
    Ok(rows.iter().map(row_to_dto).collect())
}

pub async fn get_automation(db: &vcore_db::DbPool, id: &str) -> Result<Option<AutomationDto>> {
    let row = sqlx::query(
        "SELECT id,name,trigger_json,tz,action_json,status,next_due_at,expires_at,timeout_secs,state_json,\
         run_count,last_run_at,last_outcome,last_output,last_error,created_at,updated_at \
         FROM cowork_automations WHERE id=?",
    )
    .bind(id)
    .fetch_optional(db.pool())
    .await?;
    Ok(row.as_ref().map(row_to_dto))
}

pub async fn create_automation(
    db: &vcore_db::DbPool,
    owner_id: &str,
    req: CreateAutomationReq,
) -> Result<AutomationDto> {
    let name = req.name.trim();
    if name.is_empty() {
        bail!("Automation name is required");
    }
    let tz = req
        .tz
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("UTC")
        .to_string();
    validate_trigger_with_tz(&req.trigger, &tz)?;
    validate_action(&req.action)?;
    let now = Utc::now();
    let next_due = compute_next_due_in(&req.trigger, now, &tz).map(fmt_time);
    let expires_at = match req.expires_at.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(fmt_time(parse_at_in(raw, now, &tz)?)),
        None => None,
    };
    let id = format!("aut_{}", uuid());
    let now_s = fmt_time(now);
    let state_s = req.state.as_ref().map(|v| v.to_string());
    sqlx::query(
        "INSERT INTO cowork_automations(id,owner_id,name,trigger_json,tz,action_json,status,next_due_at,expires_at,timeout_secs,state_json,created_at,updated_at) \
         VALUES(?,?,?,?,?,?,'active',?,?,?,?,?,?)",
    )
    .bind(&id)
    .bind(owner_id)
    .bind(name)
    .bind(req.trigger.to_string())
    .bind(&tz)
    .bind(req.action.to_string())
    .bind(&next_due)
    .bind(&expires_at)
    .bind(req.timeout_secs)
    .bind(&state_s)
    .bind(&now_s)
    .bind(&now_s)
    .execute(db.pool())
    .await?;
    get_automation(db, &id)
        .await?
        .ok_or_else(|| anyhow!("Automation not created"))
}

pub async fn update_automation(
    db: &vcore_db::DbPool,
    id: &str,
    req: UpdateAutomationReq,
) -> Result<AutomationDto> {
    let Some(cur) = get_automation(db, id).await? else {
        bail!("Automation not found");
    };
    let now = Utc::now();
    let name = req.name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or(cur.name.clone());
    let trigger = req.trigger.unwrap_or_else(|| cur.trigger.clone());
    let action = req.action.unwrap_or_else(|| cur.action.clone());
    let tz = req
        .tz
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| cur.tz.clone());
    validate_trigger_with_tz(&trigger, &tz)?;
    validate_action(&action)?;
    let timeout_secs = req.timeout_secs.or(cur.timeout_secs);
    let state_s = req.state.as_ref().map(|v| v.to_string()).or_else(|| {
        cur.state.as_ref().map(|v| v.to_string())
    });
    let trigger_changed = trigger != cur.trigger || tz != cur.tz;
    let expires_at = match req.expires_at {
        Some(raw) => {
            let t = raw.trim();
            if t.is_empty() {
                None
            } else {
                Some(fmt_time(parse_at_in(t, now, &tz)?))
            }
        }
        None => cur.expires_at.clone(),
    };
    let status = match req.status.as_deref() {
        Some(s) if matches!(s, "active" | "paused" | "done") => s.to_string(),
        _ => {
            if cur.status == "done" && (trigger_changed || expires_at != cur.expires_at) {
                "active".to_string()
            } else {
                cur.status.clone()
            }
        }
    };
    let next_due = if status == "active" {
        if trigger_changed || cur.status != "active" || cur.next_due_at.is_none() {
            compute_next_due_in(&trigger, now, &tz).map(fmt_time)
        } else {
            cur.next_due_at.clone()
        }
    } else {
        cur.next_due_at.clone()
    };
    let now_s = fmt_time(now);
    sqlx::query(
        "UPDATE cowork_automations SET name=?,trigger_json=?,tz=?,action_json=?,status=?,next_due_at=?,expires_at=?,timeout_secs=?,state_json=?,updated_at=? WHERE id=?",
    )
    .bind(&name)
    .bind(trigger.to_string())
    .bind(&tz)
    .bind(action.to_string())
    .bind(&status)
    .bind(&next_due)
    .bind(&expires_at)
    .bind(timeout_secs)
    .bind(&state_s)
    .bind(&now_s)
    .bind(id)
    .execute(db.pool())
    .await?;
    get_automation(db, id)
        .await?
        .ok_or_else(|| anyhow!("Automation not found"))
}

pub async fn set_automation_status(
    db: &vcore_db::DbPool,
    id: &str,
    status: &str,
) -> Result<AutomationDto> {
    let Some(cur) = get_automation(db, id).await? else {
        bail!("Automation not found");
    };
    let now = Utc::now();
    let next_due = if status == "active" {
        match compute_next_due_in(&cur.trigger, now, &cur.tz) {
            Some(dt) => Some(fmt_time(dt)),
            None => cur.next_due_at.clone(),
        }
    } else {
        cur.next_due_at.clone()
    };
    sqlx::query("UPDATE cowork_automations SET status=?,next_due_at=?,updated_at=? WHERE id=?")
        .bind(status)
        .bind(&next_due)
        .bind(fmt_time(now))
        .bind(id)
        .execute(db.pool())
        .await?;
    get_automation(db, id)
        .await?
        .ok_or_else(|| anyhow!("Automation not found"))
}

pub async fn delete_automation(db: &vcore_db::DbPool, id: &str) -> Result<()> {
    sqlx::query("DELETE FROM cowork_automations WHERE id=?")
        .bind(id)
        .execute(db.pool())
        .await?;
    Ok(())
}

/// Active timer/event automations whose `next_due_at` is at or before now.
pub async fn due_automations(db: &vcore_db::DbPool, now: DateTime<Utc>) -> Result<Vec<AutomationDto>> {
    let now_s = fmt_time(now);
    let rows = sqlx::query(
        "SELECT id,name,trigger_json,tz,action_json,status,next_due_at,expires_at,timeout_secs,state_json,\
         run_count,last_run_at,last_outcome,last_output,last_error,created_at,updated_at \
         FROM cowork_automations \
         WHERE status='active' AND next_due_at IS NOT NULL AND next_due_at <= ? \
         ORDER BY next_due_at ASC LIMIT 32",
    )
    .bind(&now_s)
    .fetch_all(db.pool())
    .await?;
    Ok(rows.iter().map(row_to_dto).collect())
}

/// Claim a due slot by advancing `next_due_at` before the run starts (so a
/// slow run or crash never fires the same slot twice). Compare-and-swap on the
/// expected `next_due_at`; returns false when another tick already claimed it.
pub async fn claim_due_slot(
    db: &vcore_db::DbPool,
    id: &str,
    expected_due: &str,
    next_due: Option<&str>,
    status: &str,
) -> Result<bool> {
    let res = sqlx::query(
        "UPDATE cowork_automations SET next_due_at=?,status=?,updated_at=? \
         WHERE id=? AND status='active' AND next_due_at=?",
    )
    .bind(next_due)
    .bind(status)
    .bind(fmt_time(Utc::now()))
    .bind(id)
    .bind(expected_due)
    .execute(db.pool())
    .await?;
    Ok(res.rows_affected() == 1)
}

/// Initializes `next_due_at` for active timer automations that were migrated or
/// created without a computed due time (e.g. workflow cron backfill).
pub async fn backfill_next_due(db: &vcore_db::DbPool, now: DateTime<Utc>) -> Result<u64> {
    let rows: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT id, trigger_json, tz FROM cowork_automations \
         WHERE status='active' AND next_due_at IS NULL \
           AND json_extract(trigger_json, '$.type') IN ('at','every','cron')",
    )
    .fetch_all(db.pool())
    .await?;
    let mut updated = 0u64;
    for (id, trigger_s, tz) in rows {
        let Ok(trigger) = serde_json::from_str::<Value>(&trigger_s) else {
            continue;
        };
        if let Some(next) = compute_next_due_in(&trigger, now, &tz) {
            let res = sqlx::query(
                "UPDATE cowork_automations SET next_due_at=?, updated_at=? \
                 WHERE id=? AND status='active' AND next_due_at IS NULL",
            )
            .bind(fmt_time(next))
            .bind(fmt_time(now))
            .bind(&id)
            .execute(db.pool())
            .await?;
            updated += res.rows_affected();
        }
    }
    Ok(updated)
}

/// Mark active automations whose `expires_at` has passed as `done` / `expired`.
pub async fn expire_automations(db: &vcore_db::DbPool, now: DateTime<Utc>) -> Result<u64> {
    let now_s = fmt_time(now);
    let res = sqlx::query(
        "UPDATE cowork_automations SET status='done',next_due_at=NULL,last_outcome='expired',updated_at=? \
         WHERE status='active' AND expires_at IS NOT NULL AND expires_at <= ?",
    )
    .bind(&now_s)
    .bind(&now_s)
    .execute(db.pool())
    .await?;
    Ok(res.rows_affected())
}

/// Record a completed run and persist lifecycle/output fields.
pub async fn finish_run(
    db: &vcore_db::DbPool,
    id: &str,
    run_id: &str,
    trigger_kind: &str,
    started_at: &str,
    outcome: &str,
    output: Option<&str>,
    error: Option<&str>,
    next_due: Option<&str>,
    status: &str,
    state: Option<&Value>,
) -> Result<()> {
    let now_s = fmt_time(Utc::now());
    let state_s = state.map(|v| v.to_string());
    sqlx::query(
        "UPDATE cowork_automations SET status=?,next_due_at=?,run_count=run_count+1,last_run_at=?,last_outcome=?,last_output=?,last_error=?,state_json=COALESCE(?,state_json),updated_at=? WHERE id=?",
    )
    .bind(status)
    .bind(next_due)
    .bind(&now_s)
    .bind(outcome)
    .bind(output)
    .bind(error)
    .bind(&state_s)
    .bind(&now_s)
    .bind(id)
    .execute(db.pool())
    .await?;
    let _ = sqlx::query(
        "INSERT INTO cowork_automation_runs(id,automation_id,trigger_kind,status,started_at,finished_at,output,error) \
         VALUES(?,?,?,?,?,?,?,?)",
    )
    .bind(run_id)
    .bind(id)
    .bind(trigger_kind)
    .bind(outcome)
    .bind(started_at)
    .bind(&now_s)
    .bind(output)
    .bind(error)
    .execute(db.pool())
    .await;
    Ok(())
}

pub async fn list_automation_runs(db: &vcore_db::DbPool, id: &str) -> Result<Vec<AutomationRunDto>> {
    let rows = sqlx::query(
        "SELECT id,automation_id,trigger_kind,status,started_at,finished_at,output,error \
         FROM cowork_automation_runs WHERE automation_id=? ORDER BY started_at DESC LIMIT 50",
    )
    .bind(id)
    .fetch_all(db.pool())
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| AutomationRunDto {
            id: r.get("id"),
            automation_id: r.get("automation_id"),
            trigger_kind: r.get("trigger_kind"),
            status: r.get("status"),
            started_at: r.get("started_at"),
            finished_at: r.get("finished_at"),
            output: r.get("output"),
            error: r.get("error"),
        })
        .collect())
}

/// Event pattern match: exact, `*` wildcard, or `prefix.*` namespace match.
pub fn event_matches(pattern: &str, event: &str) -> bool {
    let p = pattern.trim();
    if p == "*" || p == event {
        return true;
    }
    if let Some(prefix) = p.strip_suffix(".*") {
        return event.starts_with(&format!("{prefix}.")) || event == prefix;
    }
    false
}

/// Active event automations matching an emitted event name.
pub async fn event_automations(db: &vcore_db::DbPool, event: &str) -> Result<Vec<AutomationDto>> {
    let rows = sqlx::query(
        "SELECT id,name,trigger_json,tz,action_json,status,next_due_at,expires_at,timeout_secs,state_json,\
         run_count,last_run_at,last_outcome,last_output,last_error,created_at,updated_at \
         FROM cowork_automations WHERE status='active' AND json_extract(trigger_json,'$.type')='event'",
    )
    .fetch_all(db.pool())
    .await?;
    Ok(rows
        .iter()
        .map(row_to_dto)
        .filter(|a| {
            a.trigger
                .get("event")
                .and_then(Value::as_str)
                .is_some_and(|p| event_matches(p, event))
        })
        .collect())
}

/// Create/update/remove the linked Automation that runs a Workflow on a cron.
pub async fn sync_workflow_cron(
    db: &vcore_db::DbPool,
    owner_id: &str,
    workflow_id: &str,
    workflow_name: &str,
    cron: Option<&str>,
    is_active: bool,
) -> Result<()> {
    let id = format!("aut_wf_{workflow_id}");
    let cron = cron.map(str::trim).filter(|s| !s.is_empty());
    let Some(cron) = cron else {
        let _ = sqlx::query("DELETE FROM cowork_automations WHERE id=?")
            .bind(&id)
            .execute(db.pool())
            .await;
        return Ok(());
    };
    let trigger = json!({"type":"cron","cron":cron,"tz":"UTC"});
    if validate_trigger(&trigger).is_err() {
        // Never leave a stale schedule behind if the cron became invalid.
        let _ = sqlx::query("DELETE FROM cowork_automations WHERE id=?")
            .bind(&id)
            .execute(db.pool())
            .await;
        return Ok(());
    }
    let action = json!({"type":"workflow","workflowId":workflow_id});
    let existing = get_automation(db, &id).await?;
    let now = Utc::now();
    let next_due = if is_active {
        compute_next_due(&trigger, now).map(fmt_time)
    } else {
        None
    };
    let status = if is_active { "active" } else { "paused" };
    if existing.is_some() {
        sqlx::query(
            "UPDATE cowork_automations SET name=?,trigger_json=?,action_json=?,status=?,next_due_at=?,updated_at=? WHERE id=?",
        )
        .bind(format!("Workflow: {workflow_name}"))
        .bind(trigger.to_string())
        .bind(action.to_string())
        .bind(status)
        .bind(&next_due)
        .bind(fmt_time(now))
        .bind(&id)
        .execute(db.pool())
        .await?;
    } else {
        let now_s = fmt_time(now);
        sqlx::query(
            "INSERT INTO cowork_automations(id,owner_id,name,trigger_json,tz,action_json,status,next_due_at,created_at,updated_at) \
             VALUES(?,?,?,?,?,?,?,?,?,?)",
        )
        .bind(&id)
        .bind(owner_id)
        .bind(format!("Workflow: {workflow_name}"))
        .bind(trigger.to_string())
        .bind("UTC")
        .bind(action.to_string())
        .bind(status)
        .bind(&next_due)
        .bind(&now_s)
        .bind(&now_s)
        .execute(db.pool())
        .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duration_and_cron_math() {
        assert_eq!(parse_duration_secs("90 seconds").unwrap(), 90);
        assert_eq!(parse_duration_secs("2 hours").unwrap(), 7200);
        assert_eq!(parse_duration_secs("15m").unwrap(), 900);
        let base = DateTime::parse_from_rfc3339("2026-10-27T09:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        // Strictly after 09:00 UTC on Tuesday -> Wednesday 09:00 UTC.
        let next = next_cron("0 9 * * 1-5", base).unwrap();
        assert_eq!(fmt_time(next), "2026-10-28T09:00:00Z");
        // 09:00 in Jakarta (UTC+7) is 02:00 UTC.
        let next_jkt = next_cron_tz("0 9 * * *", base, "Asia/Jakarta").unwrap();
        assert_eq!(fmt_time(next_jkt), "2026-10-28T02:00:00Z");
        assert!(event_matches("workflow.*", "workflow.completed"));
        assert!(!event_matches("workflow.*", "workflows.completed"));
        assert_eq!(parse_at_in("2026-10-27 09:00", base, "Asia/Jakarta").unwrap(), next_jkt - chrono::Duration::days(1));
    }
}
