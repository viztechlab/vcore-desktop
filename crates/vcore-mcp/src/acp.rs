use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpCapabilities {
    pub protocol_version: &'static str,
    pub server_name: &'static str,
    pub methods: Vec<&'static str>,
    pub transports: Vec<&'static str>,
    pub warm_pool_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpSessionEntry {
    pub thread_id: String,
    pub provider_id: String,
    pub turn_index: u32,
    pub last_used_at: DateTime<Utc>,
}

/// VCORE 1d857777 parity: Warm-pool ACP session tracker supporting delta follow-ups & stale sweep.
#[derive(Debug, Default, Clone)]
pub struct AcpWarmPool {
    sessions: Arc<Mutex<HashMap<String, AcpSessionEntry>>>,
}

impl AcpWarmPool {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn touch_session(&self, thread_id: &str, provider_id: &str) -> AcpSessionEntry {
        let mut guard = self.sessions.lock().await;
        let entry = guard
            .entry(thread_id.to_string())
            .and_modify(|e| {
                e.turn_index += 1;
                e.last_used_at = Utc::now();
            })
            .or_insert_with(|| AcpSessionEntry {
                thread_id: thread_id.to_string(),
                provider_id: provider_id.to_string(),
                turn_index: 1,
                last_used_at: Utc::now(),
            });
        entry.clone()
    }

    pub async fn list_sessions(&self) -> Vec<AcpSessionEntry> {
        self.sessions.lock().await.values().cloned().collect()
    }

    pub async fn evict_stale(&self, max_idle_secs: i64) -> usize {
        let cutoff = Utc::now() - chrono::Duration::seconds(max_idle_secs);
        let mut guard = self.sessions.lock().await;
        let before = guard.len();
        guard.retain(|_, v| v.last_used_at >= cutoff);
        before.saturating_sub(guard.len())
    }
}

pub fn acp_handshake_info() -> AcpCapabilities {
    AcpCapabilities {
        protocol_version: "1.0",
        server_name: "vcore-cowork-acp",
        methods: vec!["initialize", "session/new", "session/prompt", "tools/list", "tools/call"],
        transports: vec!["stdio", "streamable-http"],
        warm_pool_enabled: true,
    }
}
