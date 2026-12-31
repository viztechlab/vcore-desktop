use crate::catalog::{ToolContext, ToolMetadata, ToolTier};
use anyhow::{anyhow, Result};
use globset::Glob;
use ignore::WalkBuilder;
use regex::Regex;
use serde_json::{json, Value};
use vcore_core::path_guard::{resolve_tool_path, safe_delete_path, scrub_fs_paths};

pub fn definitions() -> Vec<ToolMetadata> {
    vec![
        ToolMetadata {
            name: "list_files".into(),
            category: "file".into(),
            tier: ToolTier::Core,
            read_only: true,
            description: "List files and directories inside the workspace.".into(),
            parameters: json!({
                "type": "object",
                "properties": { "path": { "type": "string" } }
            }),
        },
        ToolMetadata {
            name: "glob".into(),
            category: "file".into(),
            tier: ToolTier::Core,
            read_only: true,
            description: "Find files matching a glob pattern inside the workspace.".into(),
            parameters: json!({
                "type": "object",
                "properties": { "pattern": { "type": "string" } },
                "required": ["pattern"]
            }),
        },
        ToolMetadata {
            name: "grep".into(),
            category: "file".into(),
            tier: ToolTier::Core,
            read_only: true,
            description: "Fast in-process ripgrep regex search across workspace files.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "pattern": { "type": "string" },
                    "path": { "type": "string" }
                },
                "required": ["pattern"]
            }),
        },
        ToolMetadata {
            name: "read_file".into(),
            category: "file".into(),
            tier: ToolTier::Core,
            read_only: true,
            description: "Read a workspace text file with optional 1-based offset and line limit. Also supports MEDIA files (images, PDFs, audio, video): delivers the media right after the tool result (natively or via the configured media proxy). Pass optional `prompt` on media files to request a specific task or output format (e.g. `[MM:SS.ms]` / LRC / JSON timestamps, lyric alignment, OCR, or structured extraction) - works for both proxy and native delivery.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "offset": { "type": "integer" },
                    "limit": { "type": "integer" },
                    "prompt": {
                        "type": "string",
                        "description": "Optional instruction/question for MEDIA files (image, PDF, audio, video). Forwarded to the media proxy when configured, or attached as reading focus when delivered natively. Ignored for plain text files."
                    }
                },
                "required": ["path"]
            }),
        },
        ToolMetadata {
            name: "write_file".into(),
            category: "file".into(),
            tier: ToolTier::Core,
            read_only: false,
            description: "Create a file or overwrite a text file. Read existing files with read_file in this run before overwriting.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "content": { "type": "string" }
                },
                "required": ["path", "content"]
            }),
        },
        ToolMetadata {
            name: "edit".into(),
            category: "file".into(),
            tier: ToolTier::Core,
            read_only: false,
            description: "Make a surgical exact-string replacement in an existing workspace file. Read the file first. `oldString` (or `target`) must appear exactly once unless `replaceAll: true`. Tolerates CRLF, smart quotes/dashes, and trailing whitespace while preserving the file's line endings. On a miss, returns the closest matching lines so you can fix the edit without re-reading the file.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Workspace-relative path of an existing file." },
                    "oldString": { "type": "string", "description": "Exact text to find and replace." },
                    "newString": { "type": "string", "description": "Replacement text (must differ from oldString)." },
                    "target": { "type": "string", "description": "Alias for oldString." },
                    "replacement": { "type": "string", "description": "Alias for newString." },
                    "replaceAll": { "type": "boolean", "description": "Replace every occurrence instead of failing on multiple matches." }
                },
                "required": ["path"]
            }),
        },
        ToolMetadata {
            name: "delete_file".into(),
            category: "file".into(),
            tier: ToolTier::Core,
            read_only: false,
            description: "Delete a file inside the workspace.".into(),
            parameters: json!({
                "type": "object",
                "properties": { "path": { "type": "string" } },
                "required": ["path"]
            }),
        },
        ToolMetadata {
            name: "move_file".into(),
            category: "file".into(),
            tier: ToolTier::Core,
            read_only: false,
            description: "Move or rename a file inside the workspace.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "from": { "type": "string" },
                    "to": { "type": "string" }
                },
                "required": ["from", "to"]
            }),
        },
    ]
}

pub fn handles(name: &str) -> bool {
    matches!(
        name,
        "list_files" | "glob" | "grep" | "read_file" | "write_file" | "edit" | "delete_file" | "move_file"
    )
}

use sha2::{Digest, Sha256};
use std::{collections::HashMap, path::{Path, PathBuf}, sync::{Arc, Mutex}};

#[derive(Clone, Default, Debug)]
pub struct Versions(Arc<Mutex<HashMap<PathBuf, [u8; 32]>>>);

impl Versions {
    fn remember(&self, path: &Path, text: &str) {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
            .insert(path.to_owned(), Sha256::digest(text.as_bytes()).into());
    }
    fn check(&self, path: &Path, text: &str, require_read: bool) -> Result<()> {
        let expected = self.0.lock().unwrap_or_else(|e| e.into_inner()).get(path).copied();
        if expected.is_none() && require_read {
            return Err(anyhow!("Read this file with read_file before overwriting it."));
        }
        if let Some(hash) = expected {
            let actual: [u8; 32] = Sha256::digest(text.as_bytes()).into();
            if actual != hash {
                return Err(anyhow!("File changed since the last read. Read it again and reconcile the changes."));
            }
        }
        Ok(())
    }
}

pub async fn execute(name: &str, args: Value, ctx: &ToolContext) -> Result<Value> {
    let name_owned = name.to_string();
    let workspace_root = ctx.workspace_root.clone();
    let versions = ctx.versions.clone();
    let res = tokio::task::spawn_blocking(move || execute_sync(&name_owned, args, &workspace_root, versions.as_ref()))
        .await
        .map_err(|e| anyhow!("fs tool task failed: {e}"))?;

    res.map_err(|e| anyhow!("{}", scrub_fs_paths(&e.to_string(), &ctx.workspace_root)))
}

fn execute_sync(name: &str, args: Value, workspace_root: &std::path::Path, versions: Option<&Versions>) -> Result<Value> {
    let _guard = if matches!(name, "write_file" | "edit" | "move_file" | "delete_file") {
        Some(crate::patch::LOCK.lock().map_err(|_| anyhow!("File lock unavailable"))?)
    } else { None };
    match name {
        "list_files" => {
            let rel = args.get("path").and_then(|v| v.as_str()).unwrap_or(".");
            let target = resolve_tool_path(workspace_root, rel)?;
            let mut entries = Vec::new();
            for entry in std::fs::read_dir(&target)? {
                let e = entry?;
                let meta = e.metadata()?;
                entries.push(json!({
                    "name": e.file_name().to_string_lossy(),
                    "isDir": meta.is_dir(),
                    "size": meta.len()
                }));
            }
            Ok(json!({ "entries": entries }))
        }
        "glob" => {
            let pat = args.get("pattern").and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing pattern"))?;
            let matcher = Glob::new(pat)?.compile_matcher();
            let mut files = Vec::new();
            for entry in WalkBuilder::new(workspace_root).build().flatten() {
                if entry.file_type().map(|f| f.is_file()).unwrap_or(false) {
                    if let Ok(rel) = entry.path().strip_prefix(workspace_root) {
                        if matcher.is_match(rel) {
                            files.push(rel.to_string_lossy().replace('\\', "/"));
                        }
                    }
                }
                if files.len() >= 250 {
                    break;
                }
            }
            Ok(json!({ "files": files }))
        }
        "grep" => {
            let pat = args.get("pattern").and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing pattern"))?;
            let rel = args.get("path").and_then(|v| v.as_str()).unwrap_or(".");
            let root = resolve_tool_path(workspace_root, rel)?;
            let re = Regex::new(pat)?;
            let mut hits = Vec::new();
            for entry in WalkBuilder::new(&root).build().flatten() {
                if !entry.file_type().map(|f| f.is_file()).unwrap_or(false) {
                    continue;
                }
                if let Ok(text) = std::fs::read_to_string(entry.path()) {
                    let rel_file = entry
                        .path()
                        .strip_prefix(workspace_root)
                        .unwrap_or(entry.path())
                        .to_string_lossy()
                        .replace('\\', "/");
                    for (idx, line) in text.lines().enumerate() {
                        if re.is_match(line) {
                            hits.push(json!({ "file": rel_file, "line": idx + 1, "text": line }));
                            if hits.len() >= 100 {
                                break;
                            }
                        }
                    }
                }
                if hits.len() >= 100 {
                    break;
                }
            }
            Ok(json!({ "matches": hits }))
        }
        "read_file" => {
            let rel = args.get("path").and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing path"))?;
            let target = resolve_tool_path(workspace_root, rel)?;
            if target.is_dir() {
                return Err(anyhow!("path is a directory; use list_files to list its entries"));
            }
            let mime = vcore_llm::mime_for_path(rel);
            let kind = vcore_llm::media_kind(mime);
            if kind != vcore_llm::MediaKind::Other {
                let meta = std::fs::metadata(&target)?;
                let prompt = args
                    .get("prompt")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let mut res = json!({
                    "path": rel,
                    "type": kind.label(),
                    "mime": mime,
                    "bytes": meta.len(),
                    "delivered": true,
                    "note": format!(
                        "Queued as a {} attachment right after this tool result (delivered natively or via the configured {} proxy) - read it from there.",
                        kind.label(),
                        kind.label()
                    ),
                });
                if let Some(p) = prompt {
                    res["prompt"] = json!(p);
                }
                return Ok(res);
            }
            let content = std::fs::read_to_string(&target)?;
            if let Some(v) = versions { v.remember(&target, &content); }
            let offset = args.get("offset").and_then(|v| v.as_u64()).unwrap_or(1).max(1) as usize;
            let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(400) as usize;
            let lines: Vec<String> = content
                .lines()
                .enumerate()
                .skip(offset - 1)
                .take(limit)
                .map(|(i, l)| format!("{}: {}", i + 1, l))
                .collect();
            Ok(json!({ "content": lines.join("\n"), "totalLines": content.lines().count() }))
        }
        "write_file" => {
            let rel = args.get("path").and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing path"))?;
            let content = args.get("content").and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing content"))?;
            let target = resolve_tool_path(workspace_root, rel)?;
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)?;
            }
            let new = !target.try_exists()?;
            let before = if new { Some(String::new()) } else { Some(std::fs::read_to_string(&target)?) };
            if let Some(v) = versions {
                if !new { v.check(&target, before.as_deref().unwrap_or_default(), true)?; }
            }
            crate::patch::put(&target, Some(content), new)?;
            if let Some(v) = versions { v.remember(&target, content); }
            Ok(json!({ "ok": true, "bytes": content.len(), "diff": patch(rel, before.as_deref(), content) }))
        }
        "edit" => {
            let rel = args.get("path").and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing path"))?;
            let target_str = args
                .get("oldString")
                .or_else(|| args.get("target"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("missing oldString (or target)"))?;
            let replacement = args
                .get("newString")
                .or_else(|| args.get("replacement"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("missing newString (or replacement)"))?;
            let replace_all = args.get("replaceAll").and_then(|v| v.as_bool()).unwrap_or(false);
            if target_str.is_empty() {
                return Err(anyhow!(
                    "oldString cannot be empty when editing an existing file. Provide exact text to replace, or use write_file."
                ));
            }
            if target_str == replacement {
                return Err(anyhow!("newString must differ from oldString."));
            }
            let target = resolve_tool_path(workspace_root, rel)?;
            let existing = std::fs::read_to_string(&target)?;
            let (updated, replacements, strategy) = apply_smart_edit(&existing, target_str, replacement, replace_all)?;
            if let Some(v) = versions { v.check(&target, &existing, false)?; }
            if std::fs::read_to_string(&target)? != existing { return Err(anyhow!("File changed during edit")); }
            crate::patch::put(&target, Some(&updated), false)?;
            if let Some(v) = versions { v.remember(&target, &updated); }
            Ok(json!({
                "ok": true,
                "replacements": replacements,
                "matchStrategy": strategy,
                "diff": patch(rel, Some(&existing), &updated)
            }))
        }
        "delete_file" => {
            let rel = args.get("path").and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing path"))?;
            let target = resolve_tool_path(workspace_root, rel)?;
            let before = snapshot(&target);
            safe_delete_path(&target)?;
            Ok(json!({ "ok": true, "diff": patch(rel, before.as_deref(), "") }))
        }
        "move_file" => {
            let from = args.get("from").and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing from"))?;
            let to = args.get("to").and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing to"))?;
            let src = resolve_tool_path(workspace_root, from)?;
            let dst = resolve_tool_path(workspace_root, to)?;
            if let Some(parent) = dst.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::rename(src, dst)?;
            Ok(json!({ "ok": true }))
        }
        _ => Err(anyhow!("unknown fs tool")),
    }
}

/// Normalize typographic quotes, dashes, and exotic spaces (OpenCode `edit.ts` parity).
fn normalize_for_match(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}' => '\'',
            '\u{201C}' | '\u{201D}' | '\u{201E}' | '\u{201F}' => '"',
            '\u{2010}' | '\u{2011}' | '\u{2012}' | '\u{2013}' | '\u{2014}' | '\u{2015}' | '\u{2212}' => '-',
            '\u{00A0}' | '\u{2002}'..='\u{200A}' | '\u{202F}' | '\u{205F}' | '\u{3000}' => ' ',
            other => other,
        })
        .collect()
}

fn find_non_overlapping(hay: &str, needle: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    if needle.is_empty() {
        return out;
    }
    let mut offset = 0;
    while let Some(pos) = hay[offset..].find(needle) {
        let start = offset + pos;
        let end = start + needle.len();
        out.push((start, end));
        offset = end;
    }
    out
}

/// Map character ranges in a normalized string back to byte ranges in `view`
/// (safe even when Unicode chars had multi-byte UTF-8 encodings in `view`).
fn find_normalized_byte_matches(view: &str, needle: &str) -> Vec<(usize, usize)> {
    let norm_chars: Vec<char> = normalize_for_match(view).chars().collect();
    let needle_chars: Vec<char> = normalize_for_match(needle).chars().collect();
    if needle_chars.is_empty() || needle_chars.len() > norm_chars.len() {
        return Vec::new();
    }
    let byte_offsets: Vec<usize> = view.char_indices().map(|(b, _)| b).chain(std::iter::once(view.len())).collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i + needle_chars.len() <= norm_chars.len() {
        if norm_chars[i..i + needle_chars.len()] == needle_chars[..] {
            out.push((byte_offsets[i], byte_offsets[i + needle_chars.len()]));
            i += needle_chars.len();
        } else {
            i += 1;
        }
    }
    out
}

/// Line-level matching ignoring trailing whitespace + typographic differences.
fn find_line_trimmed_matches(view: &str, search: &str) -> Vec<(usize, usize)> {
    let trailing_nl = search.ends_with('\n');
    let mut expected: Vec<&str> = search.split('\n').collect();
    if trailing_nl {
        expected.pop();
    }
    if expected.is_empty() {
        return Vec::new();
    }
    let expected_norm: Vec<String> = expected
        .iter()
        .map(|l| normalize_for_match(l.trim_end()))
        .collect();

    struct LineSpan<'a> {
        start: usize,
        end: usize,
        content_end: usize,
        has_nl: bool,
        text: &'a str,
    }
    let mut lines: Vec<LineSpan<'_>> = Vec::new();
    let mut pos = 0;
    for chunk in view.split_inclusive('\n') {
        let has_nl = chunk.ends_with('\n');
        let text = if has_nl { &chunk[..chunk.len() - 1] } else { chunk };
        let start = pos;
        let end = pos + chunk.len();
        let content_end = start + text.len();
        lines.push(LineSpan { start, end, content_end, has_nl, text });
        pos = end;
    }
    if lines.len() < expected_norm.len() {
        return Vec::new();
    }

    let mut out = Vec::new();
    let mut i = 0;
    while i + expected_norm.len() <= lines.len() {
        let matched = (0..expected_norm.len())
            .all(|k| normalize_for_match(lines[i + k].text.trim_end()) == expected_norm[k]);
        if matched {
            let last = &lines[i + expected_norm.len() - 1];
            if !trailing_nl || last.has_nl {
                let end = if trailing_nl { last.end } else { last.content_end };
                out.push((lines[i].start, end));
                i += expected_norm.len();
                continue;
            }
        }
        i += 1;
    }
    out
}

/// OpenCode `missHint` parity: tells the model if `newString` is already applied
/// or shows the closest numbered lines via whitespace-collapsed line voting so
/// the next edit succeeds without wasting a turn re-reading the file.
fn build_miss_hint(view: &str, search: &str, replacement: &str) -> Option<String> {
    let norm_rep = normalize_for_match(replacement);
    if norm_rep.trim().len() >= 20 && normalize_for_match(view).contains(&norm_rep) {
        return Some("Hint: newString is already present in the file, so this edit may already be applied.".into());
    }
    let collapse = |line: &str| -> String {
        normalize_for_match(line)
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
    };
    let distinct = |line: &str| line.chars().any(|c| c.is_alphanumeric());

    let lines: Vec<&str> = view.split('\n').collect();
    let search_lines: Vec<&str> = search.split('\n').collect();
    let mut positions: std::collections::HashMap<String, Vec<usize>> = std::collections::HashMap::new();
    for (idx, line) in lines.iter().enumerate() {
        let k = collapse(line);
        if distinct(&k) {
            positions.entry(k).or_default().push(idx);
        }
    }

    let mut votes: std::collections::HashMap<isize, usize> = std::collections::HashMap::new();
    let mut wanted = 0usize;
    for (offset, line) in search_lines.iter().enumerate() {
        let k = collapse(line);
        if !distinct(&k) {
            continue;
        }
        wanted += 1;
        if let Some(indices) = positions.get(&k) {
            for &idx in indices {
                let start = idx as isize - offset as isize;
                *votes.entry(start).or_insert(0) += 1;
            }
        }
    }
    if wanted == 0 {
        return None;
    }
    let (best_start, best_count) = votes
        .into_iter()
        .max_by_key(|&(_, count)| count)
        .unwrap_or((0, 0));
    if best_count == 0 || best_count * 2 < wanted {
        return None;
    }
    let start_idx = best_start.max(0) as usize;
    let end_idx = (start_idx + search_lines.len().min(12)).min(lines.len());
    if start_idx >= end_idx {
        return None;
    }
    let excerpt: Vec<String> = (start_idx..end_idx)
        .map(|i| {
            let text: String = lines[i].chars().take(200).collect();
            format!("{}: {}", i + 1, text)
        })
        .collect();
    Some(format!(
        "Closest lines in file (lines {}-{}):\n{}",
        start_idx + 1,
        end_idx,
        excerpt.join("\n")
    ))
}

fn apply_smart_edit(
    source: &str,
    old_string: &str,
    new_string: &str,
    replace_all: bool,
) -> Result<(String, usize, &'static str)> {
    let uses_crlf = source.contains("\r\n");
    let lf_source = if uses_crlf {
        source.replace("\r\n", "\n")
    } else {
        source.to_string()
    };
    let lf_old = old_string.replace("\r\n", "\n");
    let lf_new = new_string.replace("\r\n", "\n");

    let (matches, strategy) = {
        let exact = find_non_overlapping(&lf_source, &lf_old);
        if !exact.is_empty() {
            (exact, "exact")
        } else {
            let unicode = find_normalized_byte_matches(&lf_source, &lf_old);
            if !unicode.is_empty() {
                (unicode, "unicode")
            } else {
                let trimmed = find_line_trimmed_matches(&lf_source, &lf_old);
                if !trimmed.is_empty() {
                    (trimmed, "line-trimmed")
                } else {
                    (Vec::new(), "none")
                }
            }
        }
    };

    if matches.is_empty() {
        let hint = build_miss_hint(&lf_source, &lf_old, &lf_new)
            .map(|h| format!("\n\n{h}"))
            .unwrap_or_default();
        return Err(anyhow!(
            "oldString not found in file. Verify the exact surrounding context.{hint}"
        ));
    }

    if matches.len() > 1 && !replace_all {
        return Err(anyhow!(
            "Found {} matches for oldString. Provide more surrounding context to make it unique, or set replaceAll: true.",
            matches.len()
        ));
    }

    let targets: &[(usize, usize)] = if replace_all { &matches } else { &matches[..1] };
    let mut updated_lf = String::with_capacity(lf_source.len() + lf_new.len());
    let mut cursor = 0usize;
    for &(start, end) in targets {
        updated_lf.push_str(&lf_source[cursor..start]);
        updated_lf.push_str(&lf_new);
        cursor = end;
    }
    updated_lf.push_str(&lf_source[cursor..]);

    let final_text = if uses_crlf {
        updated_lf.replace('\n', "\r\n")
    } else {
        updated_lf
    };
    Ok((final_text, targets.len(), strategy))
}

fn snapshot(path: &std::path::Path) -> Option<String> {
    if !path.exists() { return Some(String::new()); }
    let meta = path.metadata().ok()?;
    if !meta.is_file() || meta.len() > 2_000_000 { return None; }
    std::fs::read_to_string(path).ok()
}

// Keep a bounded, immutable patch for history, even after later edits to the file.
pub(crate) fn patch(path: &str, before: Option<&str>, after: &str) -> Option<String> {
    let before = before?;
    if before.len().max(after.len()) > 2_000_000 || before.contains('\0') || after.contains('\0') {
        return None;
    }
    let diff = similar::TextDiff::configure()
        .timeout(std::time::Duration::from_millis(300))
        .diff_lines(before, after);
    let patch = diff.unified_diff().header(path, path).to_string();
    (patch.len() <= 256_000).then_some(patch)
}

#[cfg(test)]
mod tests {
    use super::*;
    use vcore_db::DbPool;

    #[test]
    fn concurrent_overwrite_preserves_external_edit() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.txt");
        std::fs::write(&path,"original").unwrap();
        let versions = Versions::default();
        let write = || execute_sync("write_file",json!({"path":"a.txt","content":"agent"}),dir.path(),Some(&versions));
        assert!(write().is_err());
        execute_sync("read_file",json!({"path":"a.txt"}),dir.path(),Some(&versions)).unwrap();
        std::fs::write(&path,"external").unwrap();
        assert!(write().is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(),"external");
        execute_sync("read_file",json!({"path":"a.txt"}),dir.path(),Some(&versions)).unwrap();
        write().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(),"agent");
    }

    #[tokio::test]
    async fn write_grep_read_edit_and_reject_escape() {
        let dir = std::env::temp_dir().join(format!("vcore-fs-test-{}", vcore_core::new_uuid_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = DbPool::open_in_memory().await.unwrap();
        let ctx = ToolContext {
            versions: None,
            terminals: Default::default(),
            on_terminal: None,
            on_background: None,
            on_progress: None,
            thread_id: "t1".into(),
            workspace_root: dir.clone(),
            db,
            is_admin: true,
            mode: "agent".into(),
            image_gen: None,
            host_call: None,
        };

        execute("write_file", json!({ "path": "hello.txt", "content": "alpha\nbeta\ngamma" }), &ctx)
            .await
            .unwrap();
        let grep_res = execute("grep", json!({ "pattern": "beta" }), &ctx).await.unwrap();
        assert_eq!(grep_res["matches"][0]["line"], json!(2));

        let edited = execute("edit", json!({ "path": "hello.txt", "target": "beta", "replacement": "BETA" }), &ctx)
            .await
            .unwrap();
        assert!(edited["diff"].as_str().unwrap().contains("-beta\n+BETA"));
        let read_res = execute("read_file", json!({ "path": "hello.txt" }), &ctx).await.unwrap();
        assert!(read_res["content"].as_str().unwrap().contains("2: BETA"));

        // Media files (audio/pdf/image/video) queue for multimodal delivery and preserve `prompt`.
        std::fs::write(dir.join("clip.mp3"), b"\xFF\xFB\x90\x00fake-mp3").unwrap();
        let media_res = execute(
            "read_file",
            json!({ "path": "clip.mp3", "prompt": "Return [MM:SS.ms] timestamps" }),
            &ctx,
        )
        .await
        .unwrap();
        assert_eq!(media_res["delivered"], true);
        assert_eq!(media_res["type"], "audio");
        assert_eq!(media_res["mime"], "audio/mpeg");
        assert_eq!(media_res["prompt"], "Return [MM:SS.ms] timestamps");

        // Path traversal must fail.
        assert!(execute("read_file", json!({ "path": "../outside.txt" }), &ctx).await.is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
