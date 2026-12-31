//! Optional per-language stdio servers installed and selected by the desktop owner.
use anyhow::{anyhow, ensure, Context, Result};
use reqwest::Url;
use serde_json::{json, Value};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    process::Command,
};

async fn send(out: &mut (impl AsyncWrite + Unpin), value: Value) -> Result<()> {
    let body = serde_json::to_vec(&value)?;
    out.write_all(format!("Content-Length: {}\r\n\r\n", body.len()).as_bytes())
        .await?;
    out.write_all(&body).await?;
    out.flush().await?;
    Ok(())
}

async fn read(input: &mut (impl AsyncBufRead + Unpin)) -> Result<Value> {
    let mut size = None;
    let mut total = 0;
    loop {
        let mut header = String::new();
        let n = (&mut *input).take(8192).read_line(&mut header).await?;
        total += n;
        ensure!(n > 0 && total < 8192, "Invalid LSP header or server exited");
        if header.trim().is_empty() {
            break;
        }
        if let Some((key, value)) = header.split_once(':') {
            if key.eq_ignore_ascii_case("Content-Length") {
                size = Some(value.trim().parse::<usize>()?);
            }
        }
    }
    let size = size.context("Missing LSP frame length")?;
    ensure!(size <= 8_000_000, "LSP response exceeds 8 MB");
    let mut body = vec![0; size];
    input.read_exact(&mut body).await?;
    Ok(serde_json::from_slice(&body)?)
}

fn uri(path: &Path) -> Result<String> {
    Url::from_file_path(path)
        .map(String::from)
        .map_err(|_| anyhow!("Invalid file URI"))
}

pub async fn query(root: &Path, file: &Path, args: &Value) -> Result<Value> {
    let extension = file
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let language = match extension.as_str() {
        "rs" => "rust",
        "py" | "pyi" => "python",
        "c" | "h" => "c",
        "cc" | "cpp" | "hpp" => "cpp",
        "go" => "go",
        "cs" => "csharp",
        "json" => "json",
        "yaml" | "yml" => "yaml",
        "html" => "html",
        "css" => "css",
        _ => anyhow::bail!("Unsupported language server file type"),
    };
    let key = format!("VCORE_LSP_{}", language.to_ascii_uppercase());
    let config = std::env::var(&key).with_context(|| {
        format!("Configure {key} with an absolute executable and arguments as a JSON array")
    })?;
    let command: Vec<String> = serde_json::from_str(&config)?;
    run(root, file, args, language, &command).await
}

async fn run(
    root: &Path,
    file: &Path,
    args: &Value,
    language: &str,
    command: &[String],
) -> Result<Value> {
    let exe = command
        .first()
        .context("Missing language server executable")?;
    ensure!(
        Path::new(exe).is_absolute() && Path::new(exe).is_file(),
        "Use an absolute language server executable"
    );
    ensure!(file.metadata()?.len() <= 2_000_000, "Source exceeds 2 MB");
    let text = tokio::fs::read_to_string(file).await?;
    let target = uri(file)?;
    let root_uri = uri(root)?;
    let mut params = json!({"textDocument":{"uri":target}});
    let operation = args["operation"].as_str().unwrap_or_default();
    let method = match operation {
        "diagnostics" => "diagnostic",
        "documentSymbol" => "documentSymbol",
        "goToDefinition" => "definition",
        "hover" => "hover",
        "findReferences" => "references",
        "findImplementations" => "implementation",
        _ => anyhow::bail!("Unsupported language server operation"),
    };
    if !matches!(method, "documentSymbol" | "diagnostic") {
        let index = |k: &str| {
            args[k]
                .as_u64()
                .and_then(|n| n.checked_sub(1))
                .context("Use 1-based line and character")
        };
        params["position"] = json!({"line":index("line")?,"character":index("character")?});
    }
    if method == "references" {
        params["context"] = json!({"includeDeclaration":true});
    }
    let mut cmd = Command::new(exe);
    cmd.args(&command[1..])
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    for (key, _) in std::env::vars_os() {
        let name = key.to_string_lossy().to_ascii_uppercase();
        if [
            "_TOKEN",
            "_KEY",
            "_SECRET",
            "_PASSWORD",
            "NODE_OPTIONS",
            "NODE_PATH",
        ]
        .iter()
        .any(|s| name.ends_with(s))
        {
            cmd.env_remove(key);
        }
    }
    #[cfg(windows)]
    cmd.creation_flags(vcore_core::CREATE_NO_WINDOW);
    let mut child = cmd.spawn()?;
    let mut out = child.stdin.take().context("No LSP stdin")?;
    let mut input = BufReader::new(child.stdout.take().context("No LSP stdout")?);
    let result = tokio::time::timeout(Duration::from_secs(25), async {
        send(&mut out,json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "processId":null,"rootUri":root_uri,"workspaceFolders":[{"uri":root_uri,"name":"workspace"}],
            "capabilities":{"textDocument":{"diagnostic":{},"publishDiagnostics":{}}}
        }})).await?;
        let mut initialized = false;
        loop {
            let msg = read(&mut input).await?;
            if let Some(request) = msg["method"].as_str() {
                if !msg["id"].is_null() {
                    let response = match request {
                        "workspace/configuration"=> json!({"result": vec![Value::Null;msg["params"]["items"].as_array().map_or(0,Vec::len)]}),
                        "window/workDoneProgress/create"|"client/registerCapability"=>json!({"result":null}),
                        _=>json!({"error":{"code":-32601,"message":"Unsupported client request"}}),
                    };
                    let mut reply=response;
                    reply["id"]=msg["id"].clone();
                    reply["jsonrpc"]=json!("2.0");
                    send(&mut out,reply).await?;
                } else if method=="diagnostic" && request=="textDocument/publishDiagnostics" && msg["params"]["uri"]==target {
                    break Ok::<Value,anyhow::Error>(msg["params"]["diagnostics"].clone());
                }
                continue;
            }
            if !msg["error"].is_null() {anyhow::bail!("Language server error: {}",msg["error"]["message"]);}
            if msg["id"]==1 && !initialized {
                initialized=true;
                send(&mut out,json!({"jsonrpc":"2.0","method":"initialized","params":{}})).await?;
                send(&mut out,json!({"jsonrpc":"2.0","method":"textDocument/didOpen","params":{"textDocument":{"uri":target,"languageId":language,"version":1,"text":text}}})).await?;
                if method!="diagnostic" || msg["result"]["capabilities"]["diagnosticProvider"].is_object() {
                    send(&mut out,json!({"jsonrpc":"2.0","id":2,"method":format!("textDocument/{method}"),"params":params})).await?;
                }
            } else if msg["id"]==2 {
                break Ok(if method=="diagnostic" { msg["result"]["items"].clone() } else { msg["result"].clone() });
            }
        }
    }).await.context("Language server timed out")??;
    let _ = child.kill().await;
    let mut items = match result {
        Value::Array(a) => a,
        Value::Null => vec![],
        other => vec![other],
    };
    let total = items.len();
    items.truncate(args["limit"].as_u64().unwrap_or(25).clamp(1, 80) as usize);
    Ok(json!({"language":language,"positions":"LSP zero-based UTF-16","total":total,"items":items}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "requires Node"]
    async fn mock_stdio_diagnostics() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let file = root.join("test.py");
        std::fs::write(&file, "a=1").unwrap();
        let node = std::process::Command::new("node")
            .args(["-p", "process.execPath"])
            .output()
            .unwrap();
        let script = r#"
            let buf = Buffer.alloc(0);
            process.stdin.on('data', chunk => {
                buf = Buffer.concat([buf,chunk]);
                for (;;) {
                    const end = buf.indexOf('\r\n\r\n');
                    if (end < 0) break;
                    const len = Number(buf.subarray(0,end).toString().split(':')[1]);
                    if (buf.length < end+4+len) break;
                    const req = JSON.parse(buf.subarray(end+4,end+4+len));
                    buf = buf.subarray(end+4+len);
                    if (!req.id) continue;
                    const result = req.method === 'initialize' ? {capabilities:{diagnosticProvider:{}}}
                        : req.method === 'textDocument/diagnostic' && req.params.textDocument.uri.startsWith('file:///') ? {items:[{message:'test'}]} : {};
                    const body = JSON.stringify({id:req.id,jsonrpc:'2.0',result});
                    process.stdout.write('Content-Length: '+Buffer.byteLength(body)+'\r\n\r\n'+body);
                }
            });
        "#;
        let command = vec![
            String::from_utf8(node.stdout).unwrap().trim().to_owned(),
            "-e".into(),
            script.into(),
        ];
        let result = run(
            &root,
            &file,
            &json!({"operation":"diagnostics"}),
            "python",
            &command,
        )
        .await
        .unwrap();
        assert_eq!(result["items"][0]["message"], "test");
    }

    #[tokio::test]
    async fn utf8_frames_are_delimited_by_bytes() {
        let mut bytes = vec![];
        for id in [1, 2] {
            send(&mut bytes, json!({"id":id,"result":"東京"}))
                .await
                .unwrap();
        }
        let mut input = bytes.as_slice();
        for id in [1, 2] {
            assert_eq!(read(&mut input).await.unwrap()["id"], id);
        }
        assert!(read(&mut input).await.is_err());
    }
}
