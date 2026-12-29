use directories::ProjectDirs;
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;

/// Operating mode of the VCORE Cowork Desktop binary.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AppMode {
    Local,
    Host,
    Join,
}

impl Default for AppMode {
    fn default() -> Self {
        Self::Local
    }
}

/// Runtime server & storage configuration.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub mode: AppMode,
    pub port: u16,
    pub data_dir: PathBuf,
    pub db_path: PathBuf,
    pub join_url: Option<String>,
    pub mdns_enabled: bool,
}

impl AppConfig {
    /// Resolves OS-appropriate application data directory (`%LOCALAPPDATA%\VCORE\CoworkDesktop` on Windows).
    pub fn default_data_dir() -> PathBuf {
        if let Some(proj) = ProjectDirs::from("com", "VCORE", "CoworkDesktop") {
            return proj.data_local_dir().to_path_buf();
        }
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(".vcore-data")
    }

    pub fn from_env() -> Self {
        let data_dir = std::env::var("VCORE_DATA_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| Self::default_data_dir());
        let db_path = std::env::var("VCORE_DB_PATH")
            .map(PathBuf::from)
            .unwrap_or_else(|_| data_dir.join("cowork.db"));
        let port = std::env::var("VCORE_PORT")
            .ok()
            .and_then(|s| s.parse::<u16>().ok())
            .unwrap_or(8788);
        let mode = match std::env::var("VCORE_MODE")
            .unwrap_or_default()
            .to_lowercase()
            .as_str()
        {
            "host" => AppMode::Host,
            "join" => AppMode::Join,
            _ => AppMode::Local,
        };
        Self {
            mode,
            port,
            data_dir,
            db_path,
            join_url: std::env::var("VCORE_JOIN_URL").ok(),
            mdns_enabled: true,
        }
    }

    /// Default Team/Host HTTPS port (`VCORE_HOST_PORT`, fallback 8790).
    pub fn default_host_port() -> u16 {
        std::env::var("VCORE_HOST_PORT")
            .ok()
            .and_then(|s| s.parse::<u16>().ok())
            .filter(|&p| p >= 1024)
            .unwrap_or(8790)
    }

    /// Default mobile/web Pairing Gateway port (`VCORE_PAIRING_PORT`, fallback 8792).
    pub fn default_pairing_port() -> u16 {
        std::env::var("VCORE_PAIRING_PORT")
            .ok()
            .and_then(|s| s.parse::<u16>().ok())
            .filter(|&p| p >= 1024)
            .unwrap_or(8792)
    }

    /// Personal desktop APIs and Socket.IO never listen on LAN. Team traffic
    /// uses a separate, authenticated TLS listener in Host mode.
    pub fn bind_addr(&self)->SocketAddr{
        SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), self.port)
    }

}
