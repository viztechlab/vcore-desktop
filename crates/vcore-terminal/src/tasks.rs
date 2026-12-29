use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTask {
    pub label: String,
    pub task_type: String,
    pub command: String,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub group: Option<String>,
    pub is_background: bool,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskInputSpec {
    pub id: String,
    pub input_type: String,
    pub description: String,
    pub default: Option<String>,
    pub options: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TaskDiscoveryResult {
    pub tasks: Vec<WorkspaceTask>,
    pub inputs: Vec<TaskInputSpec>,
}

pub fn discover_tasks(workspace_root: &Path) -> Result<TaskDiscoveryResult> {
    let mut out = TaskDiscoveryResult::default();
    let candidates = [(".vcore/tasks.json", "vcore"), (".vscode/tasks.json", "vscode")];

    for (rel, source) in candidates {
        let file = workspace_root.join(rel);
        if !file.is_file() {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&file) else {
            continue;
        };
        let cleaned = strip_jsonc(&raw);
        let Ok(doc) = serde_json::from_str::<Value>(&cleaned) else {
            continue;
        };

        if let Some(arr) = doc.get("tasks").and_then(|v| v.as_array()) {
            for item in arr {
                let Some(label) = item.get("label").and_then(|v| v.as_str()) else {
                    continue;
                };
                let command = item
                    .get("command")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string();
                let args = item
                    .get("args")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().filter_map(|x| x.as_str().map(ToString::to_string)).collect())
                    .unwrap_or_default();
                let group = match item.get("group") {
                    Some(Value::String(s)) => Some(s.clone()),
                    Some(Value::Object(map)) => map.get("kind").and_then(|v| v.as_str()).map(ToString::to_string),
                    _ => None,
                };
                let cwd = item
                    .get("options")
                    .and_then(|o| o.get("cwd"))
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string);

                out.tasks.push(WorkspaceTask {
                    label: label.to_string(),
                    task_type: item.get("type").and_then(|v| v.as_str()).unwrap_or("shell").to_string(),
                    command,
                    args,
                    cwd,
                    group,
                    is_background: item.get("isBackground").and_then(|v| v.as_bool()).unwrap_or(false),
                    source: source.to_string(),
                });
            }
        }

        if let Some(arr) = doc.get("inputs").and_then(|v| v.as_array()) {
            for item in arr {
                let Some(id) = item.get("id").and_then(|v| v.as_str()) else {
                    continue;
                };
                let options = item
                    .get("options")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().filter_map(|x| x.as_str().map(ToString::to_string)).collect())
                    .unwrap_or_default();
                out.inputs.push(TaskInputSpec {
                    id: id.to_string(),
                    input_type: item
                        .get("type")
                        .and_then(|v| v.as_str())
                        .unwrap_or("promptString")
                        .to_string(),
                    description: item
                        .get("description")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    default: item.get("default").and_then(|v| v.as_str()).map(ToString::to_string),
                    options,
                });
            }
        }
    }

    Ok(out)
}

pub fn resolve_task_cwd(
    task: &WorkspaceTask,
    root: &Path,
    inputs: &HashMap<String, String>,
) -> Result<std::path::PathBuf> {
    let mut folder = task
        .cwd
        .clone()
        .unwrap_or_default()
        .replace("${workspaceFolder}", &root.to_string_lossy());
    for (k, v) in inputs {
        folder = folder.replace(&format!("${{input:{k}}}"), v);
    }
    let dir = root.join(folder).canonicalize()?;
    anyhow::ensure!(
        dir.starts_with(root.canonicalize()?) && dir.is_dir(),
        "Task folder outside workspace"
    );
    #[cfg(windows)]
    {
        let s = dir.to_string_lossy();
        if let Some(unc) = s.strip_prefix(r"\\?\UNC\") {
            return Ok(std::path::PathBuf::from(format!(r"\\{unc}")));
        }
        if let Some(stripped) = s.strip_prefix(r"\\?\") {
            return Ok(std::path::PathBuf::from(stripped));
        }
    }
    Ok(dir)
}

pub fn resolve_task_command(
    task: &WorkspaceTask,
    workspace_root: &Path,
    inputs: &HashMap<String, String>,
) -> String {
    let ws = workspace_root.to_string_lossy();
    let subst = |raw: &str| -> String {
        let mut s = raw.replace("${workspaceFolder}", ws.as_ref());
        for (k, v) in inputs {
            s = s.replace(&format!("${{input:{k}}}"), v);
        }
        s
    };

    let cmd = subst(&task.command);
    if task.args.is_empty() {
        cmd
    } else {
        let args_joined: Vec<String> = task
            .args
            .iter()
            .map(|a| {
                let resolved = subst(a);
                if resolved.contains(' ') {
                    format!("\"{resolved}\"")
                } else {
                    resolved
                }
            })
            .collect();
        format!("{cmd} {}", args_joined.join(" "))
    }
}

/// Strips `//` line comments and `/* */` block comments plus trailing commas outside JSON strings.
fn strip_jsonc(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut no_comments = String::with_capacity(input.len());
    let mut i = 0;
    let mut in_str = false;
    let mut escaped = false;

    while i < chars.len() {
        let c = chars[i];
        if in_str {
            no_comments.push(c);
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if c == '"' {
            in_str = true;
            no_comments.push(c);
            i += 1;
            continue;
        }
        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i += 2;
            continue;
        }
        no_comments.push(c);
        i += 1;
    }

    // Remove trailing commas before `]` or `}` outside strings.
    let nc: Vec<char> = no_comments.chars().collect();
    let mut out = String::with_capacity(nc.len());
    in_str = false;
    escaped = false;
    let mut j = 0;
    while j < nc.len() {
        let c = nc[j];
        if in_str {
            out.push(c);
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                in_str = false;
            }
            j += 1;
            continue;
        }
        if c == '"' {
            in_str = true;
            out.push(c);
            j += 1;
            continue;
        }
        if c == ',' {
            let mut k = j + 1;
            while k < nc.len() && nc[k].is_whitespace() {
                k += 1;
            }
            if k < nc.len() && (nc[k] == '}' || nc[k] == ']') {
                j += 1;
                continue;
            }
        }
        out.push(c);
        j += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn discovers_and_resolves_vscode_tasks_json() {
        let dir = std::env::temp_dir().join(format!("vcore-tasks-{}", uuid::Uuid::now_v7()));
        fs::create_dir_all(dir.join(".vscode")).unwrap();
        fs::write(
            dir.join(".vscode/tasks.json"),
            r#"{
              // Task config with trailing comma
              "version": "2.0.0",
              "tasks": [
                {
                  "label": "Build Env",
                  "type": "shell",
                  "command": "echo",
                  "args": ["${input:env}", "${workspaceFolder}"],
                  "group": { "kind": "build" },
                }
              ],
              "inputs": [
                { "id": "env", "type": "pickString", "options": ["dev", "prod"], "default": "dev" }
              ]
            }"#,
        )
        .unwrap();

        let res = discover_tasks(&dir).unwrap();
        assert_eq!(res.tasks.len(), 1);
        assert_eq!(res.inputs.len(), 1);
        let mut inputs = HashMap::new();
        inputs.insert("env".into(), "prod".into());
        let cmd = resolve_task_command(&res.tasks[0], &dir, &inputs);
        assert!(cmd.contains("echo prod"));
        assert!(cmd.contains(dir.to_string_lossy().as_ref()));

        let _ = fs::remove_dir_all(dir);
    }
}
