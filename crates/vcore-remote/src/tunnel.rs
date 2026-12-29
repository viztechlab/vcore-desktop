use anyhow::{anyhow, Result};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::process::{Child, Command};
use tokio::sync::RwLock;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAgentStatus {
    pub running: bool,
    pub port: u16,
    pub url: String,
    pub token: Option<String>,
}

#[derive(Debug)]
struct ActiveTunnel {
    local_port: u16,
    child: Child,
}

#[derive(Debug, Default)]
pub struct TunnelManager {
    tunnels: RwLock<HashMap<String, ActiveTunnel>>,
    local_agent: RwLock<LocalAgentStatus>,
}

impl TunnelManager {
    pub fn new() -> Self {
        Self {
            tunnels: RwLock::new(HashMap::new()),
            local_agent: RwLock::new(LocalAgentStatus {
                running: false,
                port: 8799,
                url: "http://127.0.0.1:8799".into(),
                token: None,
            }),
        }
    }

    pub async fn local_agent_status(&self) -> LocalAgentStatus {
        self.local_agent.read().await.clone()
    }

    /// Toggles 1-Click Local Agent exposure for `JOIN` mode clients so the remote Host can
    /// drive the user's own local workspace / terminal / browser securely using a fresh bearer token.
    pub async fn set_local_agent(&self, enabled: bool, port: Option<u16>) -> LocalAgentStatus {
        let mut guard = self.local_agent.write().await;
        if enabled {
            let p = port.unwrap_or(guard.port);
            let token = guard.token.clone().unwrap_or_else(|| {
                let mut b = [0u8; 20];
                rand::thread_rng().fill_bytes(&mut b);
                format!("vca_{}", hex::encode(b))
            });
            guard.running = true;
            guard.port = p;
            guard.url = format!("http://127.0.0.1:{p}");
            guard.token = Some(token);
        } else {
            guard.running = false;
        }
        guard.clone()
    }

    pub async fn ensure_ssh_tunnel(
        &self,
        workspace_id: &str,
        ssh_host: &str,
        ssh_port: u16,
        ssh_user: &str,
        remote_agent_port: u16,
    ) -> Result<u16> {
        {
            let guard = self.tunnels.read().await;
            if let Some(t) = guard.get(workspace_id) {
                return Ok(t.local_port);
            }
        }

        // Ephemeral loopback port allocation
        let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
        let local_port = listener.local_addr()?.port();
        drop(listener);

        let target = format!("{ssh_user}@{ssh_host}");
        let forward = format!("127.0.0.1:{local_port}:127.0.0.1:{remote_agent_port}");
        let mut cmd = Command::new("ssh");
        cmd.args([
                "-N",
                "-o",
                "BatchMode=yes",
                "-o",
                "ExitOnForwardFailure=yes",
                "-p",
                &ssh_port.to_string(),
                "-L",
                &forward,
                &target,
            ]);
        #[cfg(windows)]
        cmd.creation_flags(vcore_core::CREATE_NO_WINDOW);
        let child = cmd
            .spawn()
            .map_err(|e| anyhow!("failed to launch ssh tunnel: {e}"))?;

        self.tunnels.write().await.insert(
            workspace_id.to_string(),
            ActiveTunnel { local_port, child },
        );
        Ok(local_port)
    }

    pub async fn stop_ssh_tunnel(&self, workspace_id: &str) {
        if let Some(mut active) = self.tunnels.write().await.remove(workspace_id) {
            let _ = active.child.kill().await;
        }
    }
}

pub type SharedTunnelManager = Arc<TunnelManager>;
