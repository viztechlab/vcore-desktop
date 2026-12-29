use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthMetadata {
    pub authorization_endpoint: Option<String>,
    pub token_endpoint: Option<String>,
    pub registration_endpoint: Option<String>,
    pub issuer: Option<String>,
}

pub async fn mcp_http_rpc(
    url: &str,
    method: &str,
    params: Value,
) -> Result<Value> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .build()?;
    let payload = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": method,
        "params": params
    });
    let resp = client.post(url).json(&payload).send().await?;
    if !resp.status().is_success() {
        return Err(anyhow!("MCP HTTP status {}", resp.status()));
    }
    let body: Value = resp.json().await?;
    Ok(body)
}

/// RFC 9728 / RFC 8414 well-known OAuth2 discovery for remote MCP servers.
pub async fn discover_oauth_metadata(base_url: &str) -> Result<OAuthMetadata> {
    let clean = base_url.trim_end_matches('/');
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()?;
    for suffix in [
        "/.well-known/oauth-authorization-server",
        "/.well-known/oauth-protected-resource",
    ] {
        let probe = format!("{clean}{suffix}");
        if let Ok(resp) = client.get(&probe).send().await {
            if resp.status().is_success() {
                if let Ok(val) = resp.json::<Value>().await {
                    return Ok(OAuthMetadata {
                        authorization_endpoint: val.get("authorization_endpoint").and_then(|v| v.as_str()).map(ToString::to_string),
                        token_endpoint: val.get("token_endpoint").and_then(|v| v.as_str()).map(ToString::to_string),
                        registration_endpoint: val.get("registration_endpoint").and_then(|v| v.as_str()).map(ToString::to_string),
                        issuer: val.get("issuer").and_then(|v| v.as_str()).map(ToString::to_string),
                    });
                }
            }
        }
    }
    Err(anyhow!("no OAuth2 well-known metadata found at {clean}"))
}
