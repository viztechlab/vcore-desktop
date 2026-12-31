use super::run_git;
use anyhow::{anyhow, ensure, Context, Result};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
};
use tokio::process::Command;

pub async fn create(root: &Path, dest: &Path) -> Result<String> {
    ensure!(
        root.join(".git").exists() && dest.is_absolute() && !dest.try_exists()?,
        "Isolation requires a Git root and a new absolute worktree path"
    );
    let base = run_git(root, &["rev-parse", "--verify", "HEAD"])
        .await?
        .trim()
        .to_owned();
    run_git(
        root,
        &[
            "worktree",
            "add",
            "--detach",
            "--",
            dest.to_str().context("Invalid checkout path")?,
            &base,
        ],
    )
    .await?;
    Ok(base)
}

async fn indexed(root: &Path, index: &Path, args: &[&str]) -> Result<Vec<u8>> {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(root)
        .args(args)
        .env("GIT_INDEX_FILE", index)
        .env("GIT_TERMINAL_PROMPT", "0")
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(vcore_core::CREATE_NO_WINDOW);
    let out = cmd.output().await?;
    ensure!(
        out.status.success(),
        "Git snapshot failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    Ok(out.stdout)
}

pub struct Review {
    pub head: String,
    pub patch: String,
    pub files: Vec<String>,
}

pub async fn review(root: &Path, trees: &[(PathBuf, String)]) -> Result<Review> {
    let mut files = Vec::new();
    let mut seen = BTreeSet::new();
    let mut patch = String::new();
    let parent = common_dir(root).await?;
    let head = run_git(root, &["rev-parse", "--verify", "HEAD"]).await?;
    for (tree, base) in trees {
        ensure!(
            tree.join(".git").is_file() && common_dir(tree).await? == parent,
            "Checkout no longer belongs to this repository"
        );
        ensure!(
            (base.len() == 40 || base.len() == 64) && base.bytes().all(|c| c.is_ascii_hexdigit()),
            "Invalid checkout base"
        );
        let temp = tempfile::tempdir()?;
        let index = temp.path().join("snapshot");
        indexed(tree, &index, &["read-tree", base]).await?;
        indexed(
            tree,
            &index,
            &[
                "add",
                "-A",
                "--",
                ".",
                ":(exclude).vcore",
                ":(exclude).skills",
            ],
        )
        .await?;
        let names = indexed(
            tree,
            &index,
            &[
                "diff",
                "--cached",
                "--no-renames",
                "--name-only",
                "-z",
                base,
                "--",
            ],
        )
        .await?;
        ensure!(
            !names.is_empty(),
            "No changes in {}. Deselect this checkout.",
            tree.display()
        );
        for name in std::str::from_utf8(&names)?.split_terminator('\0') {
            ensure!(
                seen.insert(name.to_lowercase()),
                "Overlapping edits to {name}. Review and apply the checkouts separately."
            );
            ensure!(
                files.len() < 200,
                "Review at most 200 changed files at a time"
            );
            files.push(name.to_owned());
        }
        let diff = indexed(
            tree,
            &index,
            &[
                "diff",
                "--cached",
                "--binary",
                "--no-color",
                "--no-textconv",
                "--no-ext-diff",
                "--no-renames",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                base,
                "--",
            ],
        )
        .await?;
        ensure!(
            patch.len() + diff.len() <= 1_000_000,
            "Combined patch exceeds 1 MB. Review large changes manually."
        );
        let diff = std::str::from_utf8(&diff).context("Review non-UTF-8 changes manually")?;
        ensure!(
            !diff.lines().any(|l| l == "GIT binary patch"
                || l.starts_with("new file mode 120000")
                || l.starts_with("new mode 120000")
                || l.starts_with("deleted file mode 120000")
                || l.starts_with("deleted file mode 160000")
                || l.starts_with("new mode 160000")
                || (l.starts_with("index ") && (l.ends_with(" 160000") || l.ends_with(" 120000")))
                || l.starts_with("new file mode 160000")),
            "Review binary files, links and submodules manually"
        );
        patch.push_str(diff);
    }
    ensure!(!files.is_empty(), "Select at least one checkout");
    // Keep each command below the Windows argument length limit.
    let specs = files
        .iter()
        .map(|name| format!(":(literal){name}"))
        .collect::<Vec<_>>();
    for paths in specs.chunks(24) {
        let mut args = vec![
            "status",
            "--porcelain",
            "--untracked-files=all",
            "--ignored",
            "--",
        ];
        args.extend(paths.iter().map(String::as_str));
        let dirty = run_git(root, &args).await?;
        ensure!(
            dirty.is_empty(),
            "Resolve local changes before merging: {}",
            dirty.trim()
        );
    }
    apply(root, &patch, true).await?;
    Ok(Review { head, patch, files })
}

async fn common_dir(root: &Path) -> Result<PathBuf> {
    let raw = run_git(
        root,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )
    .await?;
    Ok(Path::new(raw.trim()).canonicalize()?)
}

// Only apply a freshly regenerated server-side review, never a client patch.
pub async fn apply(root: &Path, patch: &str, check: bool) -> Result<()> {
    let tmp = tempfile::NamedTempFile::new()?;
    std::fs::write(tmp.path(), patch)?;
    let path = tmp
        .path()
        .to_str()
        .ok_or_else(|| anyhow!("Invalid patch path"))?;
    let mut args = vec!["apply", "--whitespace=nowarn"];
    if check {
        args.push("--check");
    }
    args.push(path);
    run_git(root, &args).await?;
    Ok(())
}
