use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
pub fn extract(raw: &str) -> Result<String> {
    fn content(v: Value) -> Option<String> {
        if v.pointer("/result/isError") == Some(&Value::Bool(true)) {
            return None;
        }
        let blocks = v.pointer("/result/content")?.as_array()?;
        let text = blocks
            .iter()
            .filter_map(|v| v["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n");
        (!text.trim().is_empty()).then_some(text)
    }
    serde_json::from_str(raw)
        .ok()
        .and_then(content)
        .or_else(|| {
            raw.lines()
                .filter_map(|line| line.strip_prefix("data:"))
                .filter_map(|s| serde_json::from_str(s.trim()).ok())
                .find_map(content)
        })
        .context("No search results from provider")
}
async fn query(client: &reqwest::Client, provider: &str, q: &str, count: u64, cap: usize) -> Result<String> {
    let (req, tool, args) = if provider == "exa" {
        let mut req = client.post("https://mcp.exa.ai/mcp");
        if let Ok(key) = std::env::var("EXA_API_KEY") {
            req = req.query(&[("exaApiKey", key)]);
        }
        (
            req,
            "web_search_exa",
            json!({"query":q,"numResults":count,"type":"auto","livecrawl":"fallback","contextMaxCharacters":cap}),
        )
    } else {
        let mut req = client.post("https://search.parallel.ai/mcp");
        if let Ok(key) = std::env::var("PARALLEL_API_KEY") {
            req = req.bearer_auth(key);
        }
        (
            req,
            "web_search",
            json!({"objective":q,"search_queries":[q],"session_id":"vcore"}),
        )
    };
    let mut res = req
        .header("Accept", "application/json, text/event-stream")
        .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":tool,"arguments":args}}))
        .send()
        .await
        .map_err(|e| e.without_url())?;
    ensure!(res.status().is_success(), "Search returned HTTP {}", res.status());
    let mut raw = vec![];
    while let Some(chunk) = res.chunk().await.map_err(|e| e.without_url())? {
        ensure!(raw.len() + chunk.len() <= 262144, "Search response too large");
        raw.extend_from_slice(&chunk);
        if let Ok(data) = std::str::from_utf8(&raw) {
            if data.ends_with('\n') {
                if let Ok(text) = extract(data) {
                    return Ok(text);
                }
            }
        }
    }
    extract(std::str::from_utf8(&raw)?)
}
pub async fn search(a: &Value) -> Result<Value> {
    let q = crate::advanced::string(a, "query")?;
    ensure!(q.len() <= 2000, "Shorten query");
    let count = a["numResults"].as_u64().unwrap_or(5).clamp(1, 20);
    let cap = a["contextMaxCharacters"]
        .as_u64()
        .unwrap_or(5000)
        .clamp(500, 14000) as usize;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .user_agent("vcore")
        .build()?;
    let fixed = a["provider"]
        .as_str()
        .map(str::to_owned)
        .or_else(|| std::env::var("VCORE_WEBSEARCH_PROVIDER").ok());
    let providers: &[&str] = match fixed.as_deref() {
        Some("parallel") => &["parallel"],
        Some("exa") => &["exa"],
        None => &["exa", "parallel"],
        _ => anyhow::bail!("Expected exa or parallel"),
    };
    let mut errors = vec![];
    for &p in providers {
        match query(&client, p, q, count, cap).await {
            Ok(t) => {
                return Ok(
                    json!({"provider":p,"results":t.chars().take(cap).collect::<String>(),"truncated":t.chars().count()>cap}),
                )
            }
            Err(e) => errors.push(format!("{p} {e}")),
        }
    }
    anyhow::bail!("{}", errors.join(", "))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "live search provider smoke test"]
    async fn live_search() {
        let v = search(
            &json!({"query":"Rust programming language homepage","numResults":2,"contextMaxCharacters":3000}),
        )
        .await
        .unwrap();
        assert!(v["results"].as_str().unwrap().contains("https://"));
        eprintln!("Search provider {}", v["provider"]);
    }
    #[test]
    fn json_and_sse() {
        let body = r#"{"result":{"content":[{"text":"https://example.org"}]}}"#;
        assert_eq!(
            extract(body).unwrap(),
            extract(&format!("event: message\ndata: {body}\n")).unwrap()
        );
        assert!(extract(r#"{"result":{"isError":true,"content":[{"text":"bad"}]}}"#).is_err());
    }
}
