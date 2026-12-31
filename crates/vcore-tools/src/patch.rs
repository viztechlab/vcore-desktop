use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use vcore_core::path_guard::resolve_contained_path;

struct Change {
    path: PathBuf,
    label: String,
    before: Option<String>,
    after: Option<String>,
}

fn update(old: &str, body: &[&str]) -> Result<String> {
    let nl = if old.contains("\r\n") { "\r\n" } else { "\n" };
    let mut src: Vec<String> = old.lines().map(str::to_owned).collect();
    let mut cursor = 0;
    let mut hunks = 0;
    let mut i = 0;
    ensure!(!body.is_empty(), "Empty update");
    while i < body.len() {
        hunks += 1;
        ensure!(hunks <= 300, "Split patches with over 300 hunks per file");
        let mut anchor = "";
        if let Some(a) = body[i].strip_prefix("@@") {
            anchor = a.trim();
            i += 1;
        }
        if !anchor.is_empty() && !anchor.starts_with('-') {
            cursor += src[cursor..]
                .iter()
                .position(|s| s.trim() == anchor)
                .context("Section anchor missing")?;
        }
        let (mut from, mut to) = (vec![], vec![]);
        let mut eof = false;
        while i < body.len() && !body[i].starts_with("@@") {
            let line = body[i];
            i += 1;
            if line == "*** End of File" {
                eof = true;
                break;
            }
            if let Some(s) = line.strip_prefix('-') {
                from.push(s.to_owned())
            } else if let Some(s) = line.strip_prefix('+') {
                to.push(s.to_owned())
            } else if line.starts_with(' ') || line.is_empty() {
                let s = line.strip_prefix(' ').unwrap_or(line);
                from.push(s.to_owned());
                to.push(s.to_owned());
            } else {
                bail!("Expected space, + or - before patch line")
            }
        }
        ensure!(from != to, "Empty or unchanged hunk");
        let start = if from.is_empty() {
            ensure!(src.is_empty() || eof, "Add context to insertion");
            src.len()
        } else {
            let mut hits = src[cursor..]
                .windows(from.len())
                .enumerate()
                .filter(|(n, w)| *w == from && (!eof || cursor + n + from.len() == src.len()));
            let pos = hits.next().context("Patch context no longer matches")?.0;
            ensure!(
                hits.next().is_none(),
                "Ambiguous patch context, include more lines"
            );
            cursor + pos
        };
        cursor = start + to.len();
        src.splice(start..start + from.len(), to);
    }
    let mut out = src.join(nl);
    if !src.is_empty() && (old.ends_with('\n') || old.is_empty()) {
        out.push_str(nl);
    }
    Ok(out)
}

fn load(path: &Path) -> Result<Option<String>> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
        Ok(m) => {
            ensure!(
                m.is_file() && m.len() <= 2_000_000,
                "Expected text file under 2 MB"
            );
            let text = fs::read_to_string(path)?;
            ensure!(!text.contains('\0'), "Binary file");
            Ok(Some(text))
        }
    }
}
fn target(root: &Path, label: &str) -> Result<PathBuf> {
    ensure!(
        !label.is_empty()
            && !label.contains([':', '\t'])
            && !label.split(['/', '\\']).any(|x| x.eq_ignore_ascii_case(".git")),
        "Invalid patch path"
    );
    let path = resolve_contained_path(root, label)?;
    ensure!(root.join(label) == path, "Symlinks are not patch targets");
    Ok(path)
}
pub(crate) fn put(path: &Path, value: Option<&str>, new: bool) -> Result<()> {
    if let Some(content) = value {
        let dir = path.parent().context("Missing parent")?;
        fs::create_dir_all(dir)?;
        let mut temp = tempfile::NamedTempFile::new_in(dir)?;
        temp.write_all(content.as_bytes())?;
        if let Ok(meta) = fs::metadata(path) {
            temp.as_file().set_permissions(meta.permissions())?;
        }
        if new {
            temp.persist_noclobber(path)?;
        } else {
            temp.persist(path)?;
        }
    } else {
        fs::remove_file(path)?;
    }
    Ok(())
}
pub(crate) static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub fn apply(root: &Path, text: &str, dry: bool) -> Result<Value> {
    let _guard = LOCK
        .lock()
        .map_err(|_| anyhow::anyhow!("Patch lock unavailable"))?;
    ensure!(text.len() <= 512_000, "Split patches over 512 KB");
    let root = root.canonicalize()?;
    let mut lines = text.trim().lines().collect::<Vec<_>>();
    ensure!(
        lines.first() == Some(&"*** Begin Patch") && lines.pop() == Some("*** End Patch"),
        "Invalid patch envelope"
    );
    let mut changes = Vec::new();
    let mut total_bytes = 0;
    let mut i = 1;
    while i < lines.len() {
        let (op, label) = lines[i].split_once(": ").context("Expected file directive")?;
        let label = label.trim();
        let path = target(&root, label)?;
        let before = load(&path)?;
        total_bytes += before.as_deref().unwrap_or("").len();
        ensure!(total_bytes <= 12_000_000, "Split large file batches");
        i += 1;
        let dest = lines.get(i).and_then(|s| s.strip_prefix("*** Move to: "));
        if dest.is_some() {
            ensure!(op == "*** Update File", "Move requires Update");
            i += 1;
        }
        let start = i;
        while i < lines.len() && (!lines[i].starts_with("*** ") || lines[i] == "*** End of File") {
            i += 1;
        }
        let body = &lines[start..i];
        let after = match op {
            "*** Add File" => {
                ensure!(before.is_none(), "Already exists: {label}");
                let mut value = String::new();
                for line in body {
                    value.push_str(line.strip_prefix('+').context("Expected + on new line")?);
                    value.push('\n');
                }
                Some(value)
            }
            "*** Delete File" => {
                ensure!(
                    before.is_some() && body.is_empty(),
                    "Missing file or invalid delete: {label}"
                );
                None
            }
            "*** Update File" => {
                let old = before.as_deref().context("File does not exist")?;
                let content = if body.is_empty() && dest.is_some() {
                    old.to_owned()
                } else {
                    update(old, body)
                        .with_context(|| format!("Conflict in {label}"))
                        .map_err(|e| anyhow::anyhow!("{e:#}"))?
                };
                if let Some(to) = dest {
                    let new_path = target(&root, to)?;
                    ensure!(load(&new_path)?.is_none(), "Destination exists");
                    changes.push(Change {
                        path: new_path,
                        label: to.into(),
                        before: None,
                        after: Some(content),
                    });
                    None
                } else {
                    Some(content)
                }
            }
            _ => bail!("Unknown directive {op}"),
        };
        changes.push(Change {
            path,
            label: label.into(),
            before,
            after,
        });
        ensure!(changes.len() <= 40, "Split patches over 40 files");
    }
    ensure!(!changes.is_empty(), "Empty patch");
    let mut seen = std::collections::HashSet::new();
    let mut diff = String::new();
    let mut files = Vec::new();
    for c in &changes {
        ensure!(
            seen.insert(c.path.to_string_lossy().to_lowercase()),
            "Combine all edits to {} in one directive",
            c.label
        );
        let chunk = crate::fs_tools::patch(
            &c.label,
            Some(c.before.as_deref().unwrap_or("")),
            c.after.as_deref().unwrap_or(""),
        )
        .context("Diff too large, split patch")?;
        diff.push_str(&format!("diff --git a/{} b/{}\n", c.label, c.label));
        diff.push_str(&chunk);
        if !diff.ends_with('\n') {
            diff.push('\n');
        }
        ensure!(diff.len() <= 256000, "Split patches with over 256 KB of diff");
        files.push(json!({"path":c.label,"action":if c.before.is_none(){"add"}else if c.after.is_none(){"delete"}else{"update"}}));
    }
    if !dry {
        for (index, c) in changes.iter().enumerate() {
            let result = (|| -> Result<()> {
                ensure!(
                    target(&root, &c.label)? == c.path && load(&c.path)? == c.before,
                    "File changed during patch"
                );
                put(&c.path, c.after.as_deref(), c.before.is_none())
            })();
            if let Err(error) = result {
                let mut failed = vec![];
                for prev in changes[..index].iter().rev() {
                    if load(&prev.path).ok().as_ref() != Some(&prev.after)
                        || put(&prev.path, prev.before.as_deref(), prev.after.is_none()).is_err()
                    {
                        failed.push(&prev.label);
                    }
                }
                bail!(
                    "Patch failed at {}: {error}. Unrestored files: {failed:?}",
                    c.label
                );
            }
        }
    }
    Ok(json!({"applied":!dry,"files":files,"diff":diff}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn verifies_whole_patch_and_preserves_crlf() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path();
        fs::write(root.join("a"), "alpha\r\nbeta\r\n").unwrap();
        let patch =
            "*** Begin Patch\n*** Add File: b\n+new\n*** Update File: a\n@@\n-beta\n+gamma\n*** End Patch";
        assert!(apply(root, &patch.replace("-beta", "-missing"), false).is_err());
        assert!(!root.join("b").exists());
        assert!(apply(root, &patch.replace(": b", ": ../bad"), false).is_err());
        assert_eq!(apply(root, patch, true).unwrap()["applied"], false);
        assert!(!root.join("b").exists());
        assert!(apply(root, patch, false).unwrap()["diff"]
            .as_str()
            .unwrap()
            .contains("+gamma"));
        assert_eq!(fs::read_to_string(root.join("a")).unwrap(), "alpha\r\ngamma\r\n");
        apply(
            root,
            "*** Begin Patch\n*** Update File: b\n*** Move to: sub/c\n*** Delete File: a\n*** End Patch",
            false,
        )
        .unwrap();
        assert_eq!(fs::read_to_string(root.join("sub/c")).unwrap(), "new\n");
        assert!(!root.join("a").exists() && !root.join("b").exists());
        assert!(update("x\nx\n", &["@@", "-x", "+y"]).is_err());
    }
}
