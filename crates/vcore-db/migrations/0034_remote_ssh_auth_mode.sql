-- Support dual SSH authentication modes on remote workspaces:
-- 'key' (SSH private key file or ssh-agent/OpenSSH default) and 'password' (username + password).
ALTER TABLE cowork_remote_workspaces
  ADD COLUMN ssh_auth_mode TEXT NOT NULL DEFAULT 'key';
