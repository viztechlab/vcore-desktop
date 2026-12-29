pub mod acp;
pub mod client;
pub mod servers;
pub mod vault;

pub use acp::{acp_handshake_info, AcpCapabilities, AcpSessionEntry, AcpWarmPool};
pub use client::{discover_oauth_metadata, mcp_http_rpc, OAuthMetadata};
pub use servers::{
    create_server, delete_server, ensure_official_templates, list_servers, list_templates,
    update_server, CreateMcpServerReq, McpServerDto, McpTemplateDto, UpdateMcpServerReq,
};
pub use vault::{
    delete_credential, list_credentials, redact_secrets, resolve_placeholders, upsert_credential,
    CredentialDto, UpsertCredentialReq,
};
