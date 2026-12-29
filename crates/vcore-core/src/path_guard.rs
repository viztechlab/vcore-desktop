use anyhow::{anyhow, Result};
use std::path::{Component, Path, PathBuf};

/// Enforces BOTH lexical and `canonicalize` (`realpath`) containment inside `root`.
/// Rejects `..` traversal components rather than silently stripping them.
pub fn resolve_contained_path(root: &Path, relative: &str) -> Result<PathBuf> {
    let rel_path = Path::new(relative);
    if rel_path.is_absolute() {
        return Err(anyhow!("absolute paths are not allowed inside workspace"));
    }
    for comp in rel_path.components() {
        match comp {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(anyhow!("path traversal component rejected"));
            }
            Component::CurDir | Component::Normal(_) => {}
        }
    }

    let canon_root = std::fs::canonicalize(root)?;
    let candidate = canon_root.join(rel_path);

    if candidate.exists() {
        let canon_target = std::fs::canonicalize(&candidate)?;
        if !canon_target.starts_with(&canon_root) {
            return Err(anyhow!("symlink/junction escapes workspace root"));
        }
        return Ok(canon_target);
    }

    // For new files, verify the nearest existing ancestor is inside `canon_root`.
    let mut cursor = candidate.parent();
    while let Some(dir) = cursor {
        if dir.exists() {
            let canon_dir = std::fs::canonicalize(dir)?;
            if !canon_dir.starts_with(&canon_root) {
                return Err(anyhow!("parent directory escapes workspace root"));
            }
            return Ok(candidate);
        }
        cursor = dir.parent();
    }

    Err(anyhow!("workspace root does not exist"))
}

/// Resolves a path for local desktop AI tools: allows absolute paths (so the
/// local desktop agent has full PC and multi-folder project access) while
/// keeping relative paths safely anchored inside `root`.
pub fn resolve_tool_path(root: &Path, raw: &str) -> Result<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return resolve_contained_path(root, ".");
    }
    let p = Path::new(trimmed);
    if p.is_absolute() {
        if p.exists() {
            return Ok(std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf()));
        }
        return Ok(p.to_path_buf());
    }
    resolve_contained_path(root, trimmed)
}

/// Scrubs physical host workspace prefixes from error messages returned to non-admin guests.
pub fn scrub_fs_paths(text: &str, host_root: &Path) -> String {
    let root_str = host_root.to_string_lossy();
    if root_str.is_empty() {
        return text.to_string();
    }
    text.replace(root_str.as_ref(), "<workspace>")
}

/// Decodes percent-encoded workspace paths (`%20` -> ` `, `%2F` -> `/`, etc.) safely.
pub fn decode_percent_path(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// Safe file/folder deletion syncing VCORE b3a13fe5: retries transient locks and on Windows
/// EPERM/OneDrive Cloud Filter falls back to Win32 Recycle Bin (`FileSystem::DeleteDirectory`).
pub fn safe_delete_path(target: &Path) -> Result<()> {
    let mut last_err = None;
    for attempt in 0..3 {
        let res = if target.is_dir() {
            std::fs::remove_dir_all(target)
        } else {
            std::fs::remove_file(target)
        };
        match res {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = Some(e);
                if attempt < 2 {
                    std::thread::sleep(std::time::Duration::from_millis(60 * (attempt + 1) as u64));
                }
            }
        }
    }

    #[cfg(windows)]
    {
        if target.exists() {
            let escaped = target.to_string_lossy().replace('\'', "''");
            let method = if target.is_dir() {
                "DeleteDirectory"
            } else {
                "DeleteFile"
            };
            let script = format!(
                "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::{}('{}', 'OnlyErrorDialogs', 'SendToRecycleBin')",
                method, escaped
            );
            let mut cmd = std::process::Command::new("powershell.exe");
            cmd.args(["-NoProfile", "-NonInteractive", "-Command", &script]);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(crate::CREATE_NO_WINDOW);
            }
            if let Ok(out) = cmd.output() {
                if out.status.success() && !target.exists() {
                    return Ok(());
                }
            }
        }
    }

    Err(anyhow!(
        "failed to remove '{}' (handle may be open or locked): {}",
        target.display(),
        last_err.map(|e| e.to_string()).unwrap_or_default()
    ))
}

/// VCORE 3cb8939d guard: ignores stale PLAYWRIGHT_BROWSERS_PATH pointing to a non-existent folder.
pub fn sanitize_stale_playwright_env() {
    if let Ok(val) = std::env::var("PLAYWRIGHT_BROWSERS_PATH") {
        let p = Path::new(val.trim());
        if val.trim().is_empty() || !p.exists() {
            std::env::remove_var("PLAYWRIGHT_BROWSERS_PATH");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_parent_traversal() {
        let tmp = std::env::temp_dir();
        assert!(resolve_contained_path(&tmp, "../secret.txt").is_err());
        assert!(resolve_contained_path(&tmp, "a/../../secret.txt").is_err());
        assert_eq!(decode_percent_path("2026/Data%20Pendukung/moodboard.html"), "2026/Data Pendukung/moodboard.html");
    }
}
