use anyhow::{anyhow, Result};
use crate::catalog::{ToolMetadata, ToolTier};
use reqwest::Client;
use serde_json::{json, Value};

pub fn definitions() -> Vec<ToolMetadata> {
    vec![
        ToolMetadata {
            name: "webfetch".into(),
            category: "web".into(),
            tier: ToolTier::Core,
            read_only: true,
            description: "Fetch a URL over HTTP/HTTPS and return its text body.".into(),
            parameters: json!({
                "type": "object",
                "properties": { "url": { "type": "string" } },
                "required": ["url"]
            }),
        },
        ToolMetadata {
            name: "http_request".into(),
            category: "web".into(),
            tier: ToolTier::Situated,
            read_only: false,
            description: "Send a generic HTTP request (GET, POST, PUT, PATCH, DELETE).".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "method": { "type": "string" },
                    "url": { "type": "string" },
                    "body": { "type": "string" }
                },
                "required": ["method", "url"]
            }),
        },
    ]
}

pub fn handles(name: &str) -> bool {
    matches!(name, "webfetch" | "http_request")
}

pub async fn execute(name: &str, args: Value) -> Result<Value> {
    let client = Client::builder().timeout(std::time::Duration::from_secs(30)).build()?;
    match name {
        "webfetch" => {
            let url = args.get("url").and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing url"))?;
            let resp = client.get(url).send().await?;
            let status = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            Ok(json!({ "status": status, "body": text.chars().take(24000).collect::<String>() }))
        }
        "http_request" => {
            let method = args.get("method").and_then(|v| v.as_str()).unwrap_or("GET").to_uppercase();
            let url = args.get("url").and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing url"))?;
            let parsed_method = reqwest::Method::from_bytes(method.as_bytes())?;
            let mut req = client.request(parsed_method, url);
            if let Some(body) = args.get("body").and_then(|v| v.as_str()) {
                req = req.body(body.to_string());
            }
            let resp = req.send().await?;
            let status = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            Ok(json!({ "status": status, "body": text.chars().take(24000).collect::<String>() }))
        }
        _ => Err(anyhow!("unknown web tool")),
    }
}
