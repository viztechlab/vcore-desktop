use anyhow::{anyhow, Result};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use uuid::Uuid;
use vcore_core::path_guard::resolve_contained_path;
use vcore_db::DbPool;

pub const COMMANDS_DIR: &str = "commands";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillCommandInfo {
    pub name: String,
    pub description: String,
    pub argument_hint: Option<String>,
    pub aliases: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillDto {
    pub id: String,
    pub name: String,
    pub description: String,
    pub content: String,
    pub source: String,
    pub is_auto_inject: bool,
    pub auto_inject_scope: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commands: Option<Vec<SkillCommandInfo>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSkillReq {
    pub name: String,
    pub description: String,
    pub content: String,
    pub is_auto_inject: Option<bool>,
    pub auto_inject_scope: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSkillReq {
    pub description: Option<String>,
    pub content: Option<String>,
    pub is_auto_inject: Option<bool>,
    pub auto_inject_scope: Option<String>,
}

#[derive(Debug, Clone)]
pub struct SkillInvocation {
    pub skill_name: String,
    pub command_name: String,
    pub mode: &'static str,
    pub prompt: String,
}

// Only the embedded official skills (in `skills_builtin.rs`) are seeded as BUILTIN.
const BUILTIN_SKILLS: &[(&str, &str, &str, bool)] = &[];

pub fn is_valid_skill_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.is_empty() || bytes.len() > 100 {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

pub fn sanitize_slug(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.trim().to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            prev_dash = false;
        } else if (ch == '-' || ch == '_' || ch == ' ') && !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 96 {
            break;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
}

pub fn clean_auto_inject_scope(raw: Option<&str>) -> Result<String> {
    let value = raw.unwrap_or("").trim().to_lowercase();
    match value.as_str() {
        "" | "both" => Ok("both".into()),
        "local" => Ok("local".into()),
        "remote" => Ok("remote".into()),
        _ => Err(anyhow!("autoInjectScope must be \"local\", \"remote\" or \"both\".")),
    }
}

/// Parse SKILL.md YAML frontmatter (`name`, `description`) and markdown body.
pub fn parse_skill_md(text: &str) -> (Option<String>, Option<String>, String) {
    let cleaned = text.strip_prefix('\u{feff}').unwrap_or(text);
    if let Some(rest) = cleaned.strip_prefix("---\r\n").or_else(|| cleaned.strip_prefix("---\n")) {
        let end_idx = rest.find("\n---\r\n").map(|i| (i, 6)).or_else(|| rest.find("\n---\n").map(|i| (i, 5)));
        if let Some((idx, skip)) = end_idx {
            let fm = &rest[..idx];
            let body = rest[idx + skip..].trim().to_string();
            let mut name = None;
            let mut desc = None;
            let mut lines = fm.lines().peekable();
            while let Some(line) = lines.next() {
                let t = line.trim();
                let Some((k, v)) = t.split_once(':') else { continue };
                let key = k.trim().to_lowercase();
                let raw = v.trim();
                if key == "name" {
                    let val = raw.trim_matches(|c| c == '"' || c == '\'').to_string();
                    if !val.is_empty() {
                        name = Some(val);
                    }
                } else if key == "description" {
                    let val = if matches!(raw, ">" | ">-" | ">+" | "|" | "|-" | "|+") || raw.is_empty() {
                        // YAML folded (>) or literal (|) block scalar: collect indented continuation lines.
                        let folded = !raw.starts_with('|');
                        let mut parts: Vec<String> = Vec::new();
                        while let Some(next) = lines.peek().copied() {
                            if next.starts_with(' ') || next.starts_with('\t') {
                                lines.next();
                                let piece = next.trim();
                                if !piece.is_empty() {
                                    parts.push(piece.to_string());
                                } else if !folded {
                                    parts.push(String::new());
                                }
                            } else {
                                break;
                            }
                        }
                        if folded {
                            parts.join(" ")
                        } else {
                            parts.join("\n")
                        }
                    } else {
                        raw.trim_matches(|c| c == '"' || c == '\'').to_string()
                    };
                    let val = val.trim().to_string();
                    if !val.is_empty() {
                        desc = Some(val);
                    }
                }
            }
            return (name, desc, body);
        }
    }
    (None, None, cleaned.trim().to_string())
}

/// Parse `commands/<name>.md` frontmatter + prompt template body.
pub fn parse_command_md(text: &str) -> (String, Option<String>, Vec<String>, String) {
    let cleaned = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut description = String::new();
    let mut argument_hint = None;
    let mut aliases = Vec::new();
    let mut body = cleaned.trim().to_string();

    if let Some(rest) = cleaned.strip_prefix("---\r\n").or_else(|| cleaned.strip_prefix("---\n")) {
        let end_idx = rest.find("\n---\r\n").map(|i| (i, 6)).or_else(|| rest.find("\n---\n").map(|i| (i, 5)));
        if let Some((idx, skip)) = end_idx {
            let fm = &rest[..idx];
            body = rest[idx + skip..].trim().to_string();
            for line in fm.lines() {
                let t = line.trim();
                if let Some((k, v)) = t.split_once(':') {
                    let key = k.trim().to_lowercase();
                    let val = v.trim();
                    match key.as_str() {
                        "description" => {
                            description = val.trim_matches(|c| c == '"' || c == '\'').to_string();
                        }
                        "argument-hint" | "argument_hint" => {
                            let h = val.trim_matches(|c| c == '"' || c == '\'').trim();
                            if !h.is_empty() {
                                argument_hint = Some(h.to_string());
                            }
                        }
                        "aliases" => {
                            aliases = val
                                .trim_start_matches('[')
                                .trim_end_matches(']')
                                .split(',')
                                .map(|s| s.trim().trim_matches(|c| c == '"' || c == '\'').to_lowercase())
                                .filter(|s| !s.is_empty())
                                .collect();
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    if description.is_empty() {
        for line in body.lines() {
            let t = line.trim();
            if let Some(h) = t.strip_prefix('#') {
                let heading = h.trim_start_matches('#').trim();
                if !heading.is_empty() {
                    description = heading.to_string();
                    break;
                }
            }
        }
    }
    (description, argument_hint, aliases, body)
}

/// Serialize a skill command back to `commands/<name>.md` with stable frontmatter.
pub fn serialize_command_md(
    description: &str,
    argument_hint: Option<&str>,
    aliases: &[String],
    body: &str,
) -> String {
    let mut lines = vec!["---".to_string()];
    let desc_clean = description.replace(['\r', '\n'], " ").trim().to_string();
    if !desc_clean.is_empty() {
        lines.push(format!("description: {desc_clean}"));
    }
    if let Some(h) = argument_hint.map(str::trim).filter(|s| !s.is_empty()) {
        lines.push(format!("argument-hint: {}", serde_json::to_string(h).unwrap_or_else(|_| format!("\"{h}\""))));
    }
    let clean_aliases: Vec<String> = aliases
        .iter()
        .map(|a| a.trim().to_lowercase())
        .filter(|a| !a.is_empty())
        .collect();
    if !clean_aliases.is_empty() {
        lines.push(format!("aliases: [{}]", clean_aliases.join(", ")));
    }
    lines.push("---".into());
    lines.push(String::new());
    lines.push(body.trim().to_string());
    lines.push(String::new());
    lines.join("\n")
}

pub fn list_commands(skill_dir: &Path, with_body: bool) -> Vec<SkillCommandInfo> {
    let dir = skill_dir.join(COMMANDS_DIR);
    let Ok(rd) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut files: Vec<PathBuf> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && p.extension().and_then(|s| s.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("md")))
        .collect();
    files.sort();
    for path in files {
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else { continue };
        let name = stem.to_lowercase();
        if !is_valid_skill_name(&name) {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        let (description, argument_hint, aliases, body) = parse_command_md(&text);
        out.push(SkillCommandInfo {
            name,
            description,
            argument_hint,
            aliases,
            body: if with_body { Some(body) } else { None },
        });
    }
    out
}

pub fn write_command(
    skill_dir: &Path,
    name: &str,
    description: &str,
    argument_hint: Option<&str>,
    aliases: &[String],
    body: &str,
) -> Result<SkillCommandInfo> {
    let command_name = name.trim().to_lowercase();
    if !is_valid_skill_name(&command_name) {
        return Err(anyhow!("Command name must be lowercase letters, numbers and hyphens (e.g. \"polish\")."));
    }
    if body.trim().is_empty() {
        return Err(anyhow!("Command needs a prompt template."));
    }
    let dir = skill_dir.join(COMMANDS_DIR);
    std::fs::create_dir_all(&dir)?;
    let content = serialize_command_md(description, argument_hint, aliases, body);
    let target = resolve_contained_path(skill_dir, &format!("{COMMANDS_DIR}/{command_name}.md"))?;
    std::fs::write(&target, content.as_bytes())?;
    Ok(SkillCommandInfo {
        name: command_name,
        description: description.trim().to_string(),
        argument_hint: argument_hint.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        aliases: aliases.iter().map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()).collect(),
        body: Some(body.trim().to_string()),
    })
}

pub fn delete_command(skill_dir: &Path, name: &str) -> Result<()> {
    let command_name = name.trim().to_lowercase();
    if !is_valid_skill_name(&command_name) {
        return Err(anyhow!("Invalid command name."));
    }
    let target = resolve_contained_path(skill_dir, &format!("{COMMANDS_DIR}/{command_name}.md"))?;
    if target.is_file() {
        std::fs::remove_file(target)?;
    }
    Ok(())
}

fn split_command_args(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut chars = raw.chars().peekable();
    while let Some(&c) = chars.peek() {
        if c.is_whitespace() {
            chars.next();
            continue;
        }
        if c == '"' || c == '\'' {
            let quote = c;
            chars.next();
            let mut buf = String::new();
            for ch in chars.by_ref() {
                if ch == quote {
                    break;
                }
                buf.push(ch);
            }
            out.push(buf);
        } else {
            let mut buf = String::new();
            while let Some(&ch) = chars.peek() {
                if ch.is_whitespace() {
                    break;
                }
                buf.push(ch);
                chars.next();
            }
            out.push(buf);
        }
    }
    out
}

pub fn render_command_template(body: &str, args: &str) -> String {
    let positional = split_command_args(args);
    let trimmed = args.trim();
    let uses_placeholder = body.contains("$ARGUMENTS")
        || (1..=9).any(|d| body.contains(&format!("${d}")));
    let mut out = body.replace("$ARGUMENTS", trimmed);
    for d in 1..=9usize {
        let token = format!("${d}");
        if out.contains(&token) {
            let replacement = positional.get(d - 1).map(String::as_str).unwrap_or("");
            out = out.replace(&token, replacement);
        }
    }
    if !uses_placeholder && !trimmed.is_empty() {
        out.push_str("\n\nArguments: ");
        out.push_str(trimmed);
    }
    out.trim().to_string()
}

/// Resolve `/<skill> [command] [args]` against a skill folder (Cowork web parity).
pub fn resolve_skill_invocation(
    skill_dir: &Path,
    skill_name: &str,
    rest: &str,
) -> SkillInvocation {
    let trimmed = rest.trim();
    let (first, tail) = match trimmed.split_once(char::is_whitespace) {
        Some((a, b)) => (a.trim(), b.trim()),
        None => (trimmed, ""),
    };
    let first_low = first.to_lowercase();
    let commands = list_commands(skill_dir, true);
    let matched = if !first_low.is_empty() {
        commands
            .iter()
            .find(|c| c.name == first_low || c.aliases.iter().any(|a| a == &first_low))
    } else {
        None
    };

    if let Some(cmd) = matched {
        let rendered = render_command_template(cmd.body.as_deref().unwrap_or(""), tail);
        let prompt = format!(
            "[Skill command] /{skill_name} {}\n\n{rendered}\n\n(Skill \"{skill_name}\": the full guide is .skills/{skill_name}/SKILL.md and this command's file is .skills/{skill_name}/{COMMANDS_DIR}/{}.md - read them when you need the details.)",
            cmd.name, cmd.name
        );
        return SkillInvocation {
            skill_name: skill_name.to_string(),
            command_name: cmd.name.clone(),
            mode: "command",
            prompt,
        };
    }

    let list_str = if commands.is_empty() {
        String::new()
    } else {
        format!(
            "\nCommands this skill exposes: {} (use one when it fits the request).",
            commands.iter().map(|c| c.name.as_str()).collect::<Vec<_>>().join(", ")
        )
    };
    let req_body = if trimmed.is_empty() {
        "(no request text was given: follow this skill's own default for a bare invocation; if it has none, ask what to do.)"
    } else {
        trimmed
    };
    let prompt = format!(
        "[Skill focus] /{skill_name}\n\nThe user asked for this skill BY NAME. Use the \"{skill_name}\" skill for this turn: read .skills/{skill_name}/SKILL.md before you act, follow its lanes, gates and output contract, and say which lane or route you took. Do not answer from general knowledge where the skill covers it.{list_str}\n\nRequest:\n{req_body}"
    );
    SkillInvocation {
        skill_name: skill_name.to_string(),
        command_name: String::new(),
        mode: "focus",
        prompt,
    }
}

/// Recursively copy a directory tree (skipping symlinks and `.git`).
pub fn copy_dir_all(src: &Path, dst: &Path) -> Result<usize> {
    std::fs::create_dir_all(dst)?;
    let mut count = 0usize;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name();
        if name == ".git" {
            continue;
        }
        let target = dst.join(&name);
        if file_type.is_dir() {
            count += copy_dir_all(&entry.path(), &target)?;
        } else if file_type.is_file() {
            std::fs::copy(entry.path(), &target)?;
            count += 1;
        }
    }
    Ok(count)
}

pub async fn ensure_builtin_skills(db: &DbPool) -> Result<()> {
    let now = Utc::now().to_rfc3339();
    // Keep only current embedded official skills; retired BUILTIN rows are removed
    // while official packs (antislop suite + Taste Skill) stay seeded.
    let official_names: Vec<&str> = crate::skills_builtin::OFFICIAL_SKILLS
        .iter()
        .map(|s| s.name)
        .collect();
    let existing: Vec<(String, String)> =
        sqlx::query_as("SELECT id, name FROM cowork_skills WHERE source = 'BUILTIN'")
            .fetch_all(db.pool())
            .await?;
    for (id, name) in existing {
        if !official_names.contains(&name.as_str()) {
            sqlx::query("DELETE FROM cowork_skills WHERE id = ?")
                .bind(&id)
                .execute(db.pool())
                .await?;
        }
    }
    for (name, desc, content, auto) in BUILTIN_SKILLS {
        sqlx::query(
            "INSERT INTO cowork_skills (id, name, description, content, source, is_auto_inject, auto_inject_scope, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'BUILTIN', ?, 'both', ?, ?)
             ON CONFLICT(name) DO NOTHING",
        )
        .bind(Uuid::now_v7().to_string())
        .bind(name)
        .bind(desc)
        .bind(content)
        .bind(if *auto { 1 } else { 0 })
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await?;
    }
    // Embedded official skill packs (antislop suite + Taste Skill 2.6).
    for pack in crate::skills_builtin::OFFICIAL_SKILLS {
        let (_, fm_desc, body) = parse_skill_md(pack.skill_md);
        let desc = fm_desc.as_deref().unwrap_or(pack.description);
        sqlx::query(
            "INSERT INTO cowork_skills (id, name, description, content, source, is_auto_inject, auto_inject_scope, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'BUILTIN', 0, 'both', ?, ?)
             ON CONFLICT(name) DO NOTHING",
        )
        .bind(Uuid::now_v7().to_string())
        .bind(pack.name)
        .bind(desc)
        .bind(&body)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await?;
    }
    Ok(())
}

pub async fn list_skills(db: &DbPool) -> Result<Vec<SkillDto>> {
    ensure_builtin_skills(db).await?;
    let rows: Vec<(String, String, String, String, String, i64, Option<String>, String, String)> = sqlx::query_as(
        "SELECT id, name, description, content, source, is_auto_inject, auto_inject_scope, created_at, updated_at
         FROM cowork_skills ORDER BY source ASC, name ASC",
    )
    .fetch_all(db.pool())
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| SkillDto {
            id: r.0,
            name: r.1,
            description: r.2,
            content: r.3,
            source: r.4,
            is_auto_inject: r.5 != 0,
            auto_inject_scope: r.6.filter(|s| !s.is_empty()).unwrap_or_else(|| "both".into()),
            created_at: r.7,
            updated_at: r.8,
            commands: None,
        })
        .collect())
}

pub async fn create_skill(
    db: &DbPool,
    owner_id: &str,
    req: CreateSkillReq,
) -> Result<SkillDto> {
    let name = sanitize_slug(&req.name);
    if !is_valid_skill_name(&name) {
        return Err(anyhow!("Skill name must be lowercase letters, numbers, and hyphens (e.g. my-skill)."));
    }
    let scope = clean_auto_inject_scope(req.auto_inject_scope.as_deref())?;
    let id = Uuid::now_v7().to_string();
    let now = Utc::now().to_rfc3339();
    let auto = req.is_auto_inject.unwrap_or(false);

    sqlx::query(
        "INSERT INTO cowork_skills (id, name, description, content, source, is_auto_inject, auto_inject_scope, owner_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'CUSTOM', ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&name)
    .bind(req.description.trim())
    .bind(&req.content)
    .bind(if auto { 1 } else { 0 })
    .bind(&scope)
    .bind(owner_id)
    .bind(&now)
    .bind(&now)
    .execute(db.pool())
    .await?;

    Ok(SkillDto {
        id,
        name,
        description: req.description.trim().to_string(),
        content: req.content,
        source: "CUSTOM".into(),
        is_auto_inject: auto,
        auto_inject_scope: scope,
        created_at: now.clone(),
        updated_at: now,
        commands: None,
    })
}

pub async fn update_skill(db: &DbPool, id: &str, req: UpdateSkillReq) -> Result<SkillDto> {
    let row: Option<(String, String, String, String, i64, Option<String>, String)> = sqlx::query_as(
        "SELECT name, description, content, source, is_auto_inject, auto_inject_scope, created_at FROM cowork_skills WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(db.pool())
    .await?;
    let Some((name, old_desc, old_content, source, old_auto, old_scope, created_at)) = row else {
        return Err(anyhow!("skill not found"));
    };
    let description = req.description.unwrap_or(old_desc);
    let content = req.content.unwrap_or(old_content);
    let is_auto_inject = req.is_auto_inject.unwrap_or(old_auto != 0);
    let auto_inject_scope = match req.auto_inject_scope {
        Some(s) => clean_auto_inject_scope(Some(&s))?,
        None => old_scope.filter(|s| !s.is_empty()).unwrap_or_else(|| "both".into()),
    };
    let now = Utc::now().to_rfc3339();

    sqlx::query("UPDATE cowork_skills SET description = ?, content = ?, is_auto_inject = ?, auto_inject_scope = ?, updated_at = ? WHERE id = ?")
        .bind(&description)
        .bind(&content)
        .bind(if is_auto_inject { 1 } else { 0 })
        .bind(&auto_inject_scope)
        .bind(&now)
        .bind(id)
        .execute(db.pool())
        .await?;

    Ok(SkillDto {
        id: id.to_string(),
        name,
        description,
        content,
        source,
        is_auto_inject,
        auto_inject_scope,
        created_at,
        updated_at: now,
        commands: None,
    })
}

pub async fn duplicate_skill(
    db: &DbPool,
    owner_id: &str,
    id: &str,
    skills_base_dir: &Path,
) -> Result<SkillDto> {
    let row: Option<(String, String, String)> = sqlx::query_as(
        "SELECT name, description, content FROM cowork_skills WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(db.pool())
    .await?;
    let Some((orig_name, description, content)) = row else {
        return Err(anyhow!("skill not found"));
    };
    let mut next_name = format!("{orig_name}-copy");
    let mut n = 2;
    loop {
        let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM cowork_skills WHERE name = ?)")
            .bind(&next_name)
            .fetch_one(db.pool())
            .await?;
        if !exists {
            break;
        }
        next_name = format!("{orig_name}-copy-{n}");
        n += 1;
        if n > 999 {
            return Err(anyhow!("Could not pick a unique copy name"));
        }
    }
    let created = create_skill(
        db,
        owner_id,
        CreateSkillReq {
            name: next_name.clone(),
            description,
            content,
            is_auto_inject: Some(false),
            auto_inject_scope: Some("both".into()),
        },
    )
    .await?;
    let src_dir = skills_base_dir.join(&orig_name);
    let dst_dir = skills_base_dir.join(&next_name);
    if src_dir.is_dir() {
        let _ = copy_dir_all(&src_dir, &dst_dir);
    }
    Ok(created)
}

pub async fn delete_skill(db: &DbPool, id: &str) -> Result<()> {
    sqlx::query("DELETE FROM cowork_skills WHERE id = ? AND source != 'BUILTIN'")
        .bind(id)
        .execute(db.pool())
        .await?;
    Ok(())
}

/// Materializes `<workspace>/.skills/<name>/` (SKILL.md + full folder tree) safely.
pub async fn materialize_skill_with_store(
    db: &DbPool,
    skills_base_dir: Option<&Path>,
    workspace_root: &Path,
    skill_id_or_name: &str,
) -> Result<PathBuf> {
    let (name, description, content): (String, String, String) =
        sqlx::query_as("SELECT name, description, content FROM cowork_skills WHERE id = ? OR name = ? LIMIT 1")
            .bind(skill_id_or_name)
            .bind(skill_id_or_name)
            .fetch_one(db.pool())
            .await?;
    let rel = format!(".skills/{name}");
    let target_dir = resolve_contained_path(workspace_root, &rel)?;
    std::fs::create_dir_all(&target_dir)?;
    if let Some(base) = skills_base_dir {
        crate::skills_builtin::sync_builtin_skill_files(base, Some(&name));
        let src_dir = base.join(&name);
        if src_dir.is_dir() {
            let _ = copy_dir_all(&src_dir, &target_dir);
        }
    }
    let skill_md = target_dir.join("SKILL.md");
    if !skill_md.exists() {
        let body = format!("---\nname: {name}\ndescription: {description}\n---\n\n{content}\n");
        std::fs::write(&skill_md, body.as_bytes())?;
    }
    Ok(skill_md)
}

pub async fn materialize_skill(
    db: &DbPool,
    workspace_root: &Path,
    skill_id: &str,
) -> Result<PathBuf> {
    materialize_skill_with_store(db, None, workspace_root, skill_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_folded_frontmatter_description() {
        let text = "---\nname: design-taste-frontend\ndescription: >-\n  Design, build or critique distinctive websites.\n  Includes a local browser check.\n---\n\n# Body";
        let (name, desc, body) = parse_skill_md(text);
        assert_eq!(name.as_deref(), Some("design-taste-frontend"));
        assert_eq!(
            desc.as_deref(),
            Some("Design, build or critique distinctive websites. Includes a local browser check.")
        );
        assert_eq!(body, "# Body");
    }

    #[test]
    fn embeds_taste_skill_official_packs() {
        let design = crate::skills_builtin::OFFICIAL_SKILLS
            .iter()
            .find(|s| s.name == "design-taste-frontend")
            .expect("design-taste-frontend embedded");
        let (name, desc, _) = parse_skill_md(design.skill_md);
        assert_eq!(name.as_deref(), Some("design-taste-frontend"));
        assert!(desc
            .as_deref()
            .is_some_and(|d| d.starts_with("Design, build or critique distinctive websites")));
        assert!(design.files.len() >= 160);
        assert!(design
            .files
            .iter()
            .any(|(rel, bytes)| *rel == "scripts/lib/mascot-source.mjs" && !bytes.is_empty()));
        assert!(design
            .files
            .iter()
            .any(|(rel, bytes)| rel.ends_with(".woff2") && bytes.len() > 1000));
        assert!(design.files.iter().any(|(rel, _)| *rel == "LICENSE"));

        let copy = crate::skills_builtin::OFFICIAL_SKILLS
            .iter()
            .find(|s| s.name == "taste-copywriting")
            .expect("taste-copywriting embedded");
        let (name, desc, _) = parse_skill_md(copy.skill_md);
        assert_eq!(name.as_deref(), Some("taste-copywriting"));
        assert!(desc
            .as_deref()
            .is_some_and(|d| d.starts_with("Write or edit website and interface copy")));
    }

    #[test]
    fn syncs_embedded_taste_skill_files_and_fonts() {
        let dir = std::env::temp_dir().join(format!("vcore-taste-skill-{}", Uuid::now_v7()));
        crate::skills_builtin::sync_builtin_skill_files(&dir, Some("design-taste-frontend"));
        let root = dir.join("design-taste-frontend");
        assert!(root.join("SKILL.md").is_file());
        assert!(root.join("LICENSE").is_file());
        assert!(root.join("VERSION").is_file());
        let font = root.join("assets/fonts/public-sans/latin.woff2");
        let bytes = std::fs::read(&font).expect("embedded woff2 font written");
        assert!(bytes.len() > 1000);
        assert!(root.join("scripts/style.mjs").is_file());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
