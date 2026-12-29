-- VCORE Cowork Desktop — Embedded SQLite Schema (WAL)
-- Ports all 44 Cowork tables + 3 Shared Visual tables + 6 Core Identity/AI tables from DPCORE.
-- Preserves SQL Server NULL uniqueness invariants via SQLite partial unique indexes.

-- ============================================================================
-- 1. Core Identity, Auth & AI Configuration (6 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY NOT NULL,
    username TEXT NOT NULL UNIQUE,
    email TEXT UNIQUE,
    display_name TEXT NOT NULL,
    nickname TEXT,
    password_hash TEXT,
    is_admin INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    avatar_key TEXT,
    avatar_thumb_key TEXT,
    scene_avatar_id TEXT,
    phone TEXT,
    bio TEXT,
    browser_notifications_enabled INTEGER NOT NULL DEFAULT 1,
    presence_status TEXT NOT NULL DEFAULT 'online',
    presence_message TEXT,
    presence_message_expires_at TEXT,
    last_seen_at TEXT,
    auth_invalidated_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    family_id TEXT NOT NULL,
    persistent INTEGER NOT NULL DEFAULT 1,
    session_started_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_tokens (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    token_prefix TEXT NOT NULL,
    last_used_at TEXT,
    expires_at TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS one_time_tokens (
    id TEXT PRIMARY KEY NOT NULL,
    type TEXT NOT NULL,
    subject_type TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    link TEXT,
    source_type TEXT,
    source_id TEXT,
    count INTEGER NOT NULL DEFAULT 1,
    is_read INTEGER NOT NULL DEFAULT 0,
    icon_key TEXT,
    icon_name TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_thinking_profiles (
    code TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    api_style TEXT NOT NULL,
    levels_json TEXT NOT NULL,
    default_level TEXT,
    budget_map_json TEXT,
    options_json TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS external_credentials (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL UNIQUE,
    provider TEXT NOT NULL,
    credential_encrypted TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_backend_configs (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    provider_type TEXT NOT NULL,
    api_type TEXT NOT NULL DEFAULT 'chat-completions',
    base_url TEXT,
    use_full_url INTEGER NOT NULL DEFAULT 0,
    model_id TEXT NOT NULL,
    custom_headers_json TEXT,
    api_key_encrypted TEXT,
    credential_id TEXT REFERENCES external_credentials(id) ON DELETE SET NULL,
    is_vision INTEGER NOT NULL DEFAULT 0,
    supports_pdf INTEGER NOT NULL DEFAULT 0,
    supports_audio INTEGER NOT NULL DEFAULT 0,
    supports_video INTEGER NOT NULL DEFAULT 0,
    supports_image_gen INTEGER NOT NULL DEFAULT 0,
    max_tokens INTEGER,
    context_window INTEGER,
    temperature REAL,
    top_p REAL,
    seed INTEGER,
    thinking INTEGER NOT NULL DEFAULT 0,
    thinking_profile TEXT,
    debug_reasoning INTEGER NOT NULL DEFAULT 0,
    fallback_backend_ids_json TEXT,
    orchestrator_config_json TEXT,
    retry_count INTEGER NOT NULL DEFAULT 2,
    timeout_ms INTEGER NOT NULL DEFAULT 120000,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS groups (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL UNIQUE,
    description TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_groups (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, group_id)
);

-- ============================================================================
-- 2. Shared Visual Office Tables (3 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS agent_avatars (
    id TEXT PRIMARY KEY NOT NULL,
    owner_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    palette_json TEXT NOT NULL,
    art_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_avatars_owner_name ON agent_avatars(owner_id, name) WHERE owner_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_avatars_builtin_name ON agent_avatars(name) WHERE owner_id IS NULL;

CREATE TABLE IF NOT EXISTS agent_working_areas (
    id TEXT PRIMARY KEY NOT NULL,
    owner_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    capacity INTEGER NOT NULL DEFAULT 8,
    scene_json TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'PRIVATE',
    created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_areas_owner_code ON agent_working_areas(owner_id, code) WHERE owner_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_areas_builtin_code ON agent_working_areas(code) WHERE owner_id IS NULL;

-- ============================================================================
-- 3. Cowork Teams, Rooms, Threads & Messages (14 tables + slots)
-- ============================================================================

CREATE TABLE IF NOT EXISTS cowork_teams (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    avatar_key TEXT,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    audio_enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cowork_team_members (
    id TEXT PRIMARY KEY NOT NULL,
    team_id TEXT NOT NULL REFERENCES cowork_teams(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'MEMBER',
    invited_by_id TEXT,
    joined_at TEXT NOT NULL,
    UNIQUE (team_id, user_id)
);

CREATE TABLE IF NOT EXISTS cowork_rooms (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'NORMAL',
    team_id TEXT REFERENCES cowork_teams(id) ON DELETE CASCADE,
    working_area_id TEXT REFERENCES agent_working_areas(id) ON DELETE SET NULL,
    visibility TEXT NOT NULL DEFAULT 'INVITE_ONLY',
    password_hash TEXT,
    seats_copied_at TEXT,
    is_archived INTEGER NOT NULL DEFAULT 0,
    audio_enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_cowork_rooms_team ON cowork_rooms(team_id) WHERE team_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_cowork_rooms_owner_normal ON cowork_rooms(owner_id, name) WHERE kind = 'NORMAL';

CREATE TABLE IF NOT EXISTS agent_working_area_slots (
    id TEXT PRIMARY KEY NOT NULL,
    working_area_id TEXT NOT NULL REFERENCES agent_working_areas(id) ON DELETE CASCADE,
    room_id TEXT REFERENCES cowork_rooms(id) ON DELETE CASCADE,
    slot_index INTEGER NOT NULL,
    agent_id TEXT,
    assistant_id TEXT,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    x INTEGER NOT NULL DEFAULT 0,
    y INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_area_slots_template ON agent_working_area_slots(working_area_id, slot_index) WHERE room_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_area_slots_room ON agent_working_area_slots(room_id, slot_index) WHERE room_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS cowork_room_members (
    id TEXT PRIMARY KEY NOT NULL,
    room_id TEXT NOT NULL REFERENCES cowork_rooms(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'MEMBER',
    joined_via TEXT NOT NULL DEFAULT 'INVITE',
    joined_at TEXT NOT NULL,
    UNIQUE (room_id, user_id)
);

CREATE TABLE IF NOT EXISTS cowork_resident_positions (
    id TEXT PRIMARY KEY NOT NULL,
    scene_key TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    x INTEGER NOT NULL DEFAULT 0,
    y INTEGER NOT NULL DEFAULT 0,
    facing TEXT NOT NULL DEFAULT 'front',
    updated_at TEXT NOT NULL,
    UNIQUE (scene_key, user_id)
);

CREATE TABLE IF NOT EXISTS cowork_channels (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    platform TEXT NOT NULL,
    webhook_token TEXT NOT NULL UNIQUE,
    secret_json_encrypted TEXT NOT NULL,
    pairing_enabled INTEGER NOT NULL DEFAULT 1,
    allow_tools INTEGER NOT NULL DEFAULT 1,
    last_update_id TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_by_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (platform, name)
);

CREATE TABLE IF NOT EXISTS cowork_channel_contacts (
    id TEXT PRIMARY KEY NOT NULL,
    channel_id TEXT NOT NULL REFERENCES cowork_channels(id) ON DELETE CASCADE,
    external_user_id TEXT NOT NULL,
    display_name TEXT,
    pairing_code TEXT,
    pairing_expires_at TEXT,
    is_authorized INTEGER NOT NULL DEFAULT 0,
    is_blocked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    UNIQUE (channel_id, external_user_id)
);

CREATE TABLE IF NOT EXISTS cowork_channel_messages (
    id TEXT PRIMARY KEY NOT NULL,
    channel_id TEXT NOT NULL REFERENCES cowork_channels(id) ON DELETE CASCADE,
    external_message_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (channel_id, external_message_id)
);

CREATE TABLE IF NOT EXISTS cowork_assistants (
    id TEXT PRIMARY KEY NOT NULL,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'CUSTOM',
    category TEXT NOT NULL DEFAULT 'General',
    avatar TEXT,
    agent_avatar_id TEXT REFERENCES agent_avatars(id) ON DELETE SET NULL,
    description TEXT NOT NULL DEFAULT '',
    system_prompt TEXT NOT NULL DEFAULT '',
    default_skills_json TEXT NOT NULL DEFAULT '[]',
    default_disabled_skills_json TEXT NOT NULL DEFAULT '[]',
    default_mcp_ids_json TEXT NOT NULL DEFAULT '[]',
    tool_policy_json TEXT,
    default_model_id TEXT,
    prompts_json TEXT NOT NULL DEFAULT '[]',
    owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    is_official INTEGER NOT NULL DEFAULT 0,
    is_shared INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cowork_threads (
    id TEXT PRIMARY KEY NOT NULL,
    type TEXT NOT NULL DEFAULT 'ai',
    title TEXT NOT NULL,
    external_key TEXT,
    scope_type TEXT,
    channel_id TEXT REFERENCES cowork_channels(id) ON DELETE SET NULL,
    team_id TEXT REFERENCES cowork_teams(id) ON DELETE CASCADE,
    working_area_id TEXT REFERENCES agent_working_areas(id) ON DELETE SET NULL,
    room_id TEXT REFERENCES cowork_rooms(id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workspace_type TEXT NOT NULL DEFAULT 'private',
    workspace_key TEXT,
    settings_json TEXT NOT NULL DEFAULT '{}',
    last_token_usage_json TEXT,
    context_limit INTEGER,
    last_message_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_cowork_threads_external_key ON cowork_threads(external_key) WHERE external_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_cowork_threads_working_area ON cowork_threads(working_area_id) WHERE working_area_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_cowork_threads_room ON cowork_threads(room_id) WHERE room_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS cowork_thread_participants (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL REFERENCES cowork_threads(id) ON DELETE CASCADE,
    participant_type TEXT NOT NULL,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    assistant_id TEXT REFERENCES cowork_assistants(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member',
    last_read_at TEXT,
    archived_at TEXT,
    cleared_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_thread_part_user ON cowork_thread_participants(thread_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_thread_part_asst ON cowork_thread_participants(thread_id, assistant_id) WHERE assistant_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS cowork_room_assistant_threads (
    id TEXT PRIMARY KEY NOT NULL,
    room_thread_id TEXT NOT NULL REFERENCES cowork_threads(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    assistant_id TEXT NOT NULL REFERENCES cowork_assistants(id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL REFERENCES cowork_threads(id) ON DELETE CASCADE,
    UNIQUE (room_thread_id, user_id, assistant_id)
);

CREATE TABLE IF NOT EXISTS cowork_messages (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL REFERENCES cowork_threads(id) ON DELETE CASCADE,
    sender_type TEXT NOT NULL,
    sender_id TEXT,
    sender_name TEXT NOT NULL,
    avatar TEXT,
    content TEXT NOT NULL DEFAULT '',
    content_type TEXT NOT NULL DEFAULT 'text',
    attachments_json TEXT,
    tool_calls_json TEXT,
    metadata_json TEXT,
    usage_json TEXT,
    reply_to_id TEXT,
    forwarded_from_json TEXT,
    status TEXT NOT NULL DEFAULT 'sent',
    error_message TEXT,
    visible_to_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    edited_at TEXT,
    deleted_at TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cowork_messages_thread_created ON cowork_messages(thread_id, created_at);

CREATE TABLE IF NOT EXISTS cowork_team_tasks (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL REFERENCES cowork_threads(id) ON DELETE CASCADE,
    team_id TEXT REFERENCES cowork_teams(id) ON DELETE CASCADE,
    subject TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    owner_id TEXT,
    blocked_by_ids_json TEXT,
    created_by_id TEXT,
    retry_count INTEGER NOT NULL DEFAULT 0,
    last_retry_at TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cowork_invitations (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    target_id TEXT NOT NULL,
    target_name TEXT NOT NULL,
    target_hint TEXT,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT,
    status TEXT NOT NULL DEFAULT 'PENDING',
    message TEXT,
    email_sent_at TEXT,
    email_send_count INTEGER NOT NULL DEFAULT 0,
    invited_by_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    decided_at TEXT,
    created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_cowork_invites_pending ON cowork_invitations(kind, target_id, user_id) WHERE status = 'PENDING';

CREATE TABLE IF NOT EXISTS cowork_projects (
    id TEXT PRIMARY KEY NOT NULL,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT,
    default_workspace_key TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cowork_project_items (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES cowork_projects(id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL REFERENCES cowork_threads(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE (user_id, thread_id)
);

CREATE TABLE IF NOT EXISTS cowork_thread_pins (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL REFERENCES cowork_threads(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    pinned_at TEXT NOT NULL,
    UNIQUE (user_id, thread_id)
);

CREATE TABLE IF NOT EXISTS cowork_thread_archives (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL REFERENCES cowork_threads(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    archived_at TEXT NOT NULL,
    UNIQUE (user_id, thread_id)
);

-- ============================================================================
-- 4. Thread Knowledge, Room Audio, Scheduled Tasks & Artifacts (8 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS cowork_notes (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL REFERENCES cowork_threads(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'manual',
    origin_session_id TEXT,
    origin_message_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cowork_todos (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL REFERENCES cowork_threads(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    completed INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cowork_plans (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL REFERENCES cowork_threads(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cowork_scheduled_tasks (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL REFERENCES cowork_threads(id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    cron_expression TEXT NOT NULL,
    timezone TEXT NOT NULL DEFAULT 'UTC',
    prompt TEXT NOT NULL,
    execution_mode TEXT NOT NULL DEFAULT 'existing',
    queue_enabled INTEGER NOT NULL DEFAULT 1,
    mention_assistant_ids_json TEXT NOT NULL DEFAULT '[]',
    is_active INTEGER NOT NULL DEFAULT 1,
    next_run_at TEXT,
    last_run_at TEXT,
    last_status TEXT,
    last_error TEXT,
    run_count INTEGER NOT NULL DEFAULT 0,
    retry_count INTEGER NOT NULL DEFAULT 0,
    max_retries INTEGER NOT NULL DEFAULT 2,
    last_spawned_thread_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cowork_room_audio_states (
    thread_id TEXT PRIMARY KEY NOT NULL REFERENCES cowork_threads(id) ON DELETE CASCADE,
    mode TEXT NOT NULL DEFAULT 'default',
    track_id TEXT,
    playing INTEGER NOT NULL DEFAULT 0,
    shuffle INTEGER NOT NULL DEFAULT 0,
    position_sec REAL NOT NULL DEFAULT 0,
    started_at TEXT,
    queue_json TEXT NOT NULL DEFAULT '[]',
    updated_by_id TEXT,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cowork_room_audio_tracks (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL REFERENCES cowork_threads(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    artist TEXT,
    duration_sec REAL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    storage_key TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    license TEXT,
    uploaded_by_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    UNIQUE (thread_id, sha256)
);

CREATE TABLE IF NOT EXISTS cowork_artifacts (
    id TEXT PRIMARY KEY NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    alias TEXT,
    title TEXT NOT NULL,
    description TEXT,
    kind TEXT NOT NULL DEFAULT 'html',
    entry TEXT NOT NULL DEFAULT 'index.html',
    scope TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    folder TEXT NOT NULL,
    created_by_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    data_entry INTEGER NOT NULL DEFAULT 0,
    public_enabled INTEGER NOT NULL DEFAULT 0,
    released_id TEXT,
    released_commit TEXT,
    released_hash TEXT,
    released_at TEXT,
    desired_state TEXT NOT NULL DEFAULT 'STOPPED',
    auto_start INTEGER NOT NULL DEFAULT 0,
    last_exit_code INTEGER,
    last_stop_reason TEXT,
    restart_count INTEGER NOT NULL DEFAULT 0,
    archived_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_cowork_artifacts_alias ON cowork_artifacts(alias) WHERE alias IS NOT NULL;

CREATE TABLE IF NOT EXISTS cowork_artifact_aliases (
    alias TEXT PRIMARY KEY NOT NULL,
    artifact_id TEXT NOT NULL REFERENCES cowork_artifacts(id) ON DELETE CASCADE
);

-- ============================================================================
-- 5. Skills, MCP, Workflows, Remote Workspaces, Credentials & Sharing (19 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS cowork_user_assistant_prefs (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    assistant_id TEXT NOT NULL REFERENCES cowork_assistants(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (user_id, assistant_id)
);

CREATE TABLE IF NOT EXISTS cowork_skills (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'CUSTOM',
    is_auto_inject INTEGER NOT NULL DEFAULT 0,
    auto_inject_scope TEXT,
    owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cowork_user_skill_prefs (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    skill_id TEXT NOT NULL REFERENCES cowork_skills(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (user_id, skill_id)
);

CREATE TABLE IF NOT EXISTS cowork_mcp_servers (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    transport TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'MAIN',
    url TEXT,
    command TEXT,
    args_json TEXT,
    env_encrypted TEXT,
    headers_encrypted TEXT,
    oauth_json_encrypted TEXT,
    bridge_config_json TEXT,
    owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cowork_mcp_fallback_rules (
    id TEXT PRIMARY KEY NOT NULL,
    main_mcp_id TEXT NOT NULL REFERENCES cowork_mcp_servers(id) ON DELETE CASCADE,
    fallback_mcp_id TEXT NOT NULL REFERENCES cowork_mcp_servers(id) ON DELETE CASCADE,
    retry_count INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS cowork_mcp_templates (
    id TEXT PRIMARY KEY NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    transport TEXT NOT NULL,
    icon TEXT,
    tools_json TEXT NOT NULL DEFAULT '[]',
    config_schema_json TEXT,
    is_official INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cowork_user_mcp_prefs (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mcp_id TEXT NOT NULL REFERENCES cowork_mcp_servers(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (user_id, mcp_id)
);

CREATE TABLE IF NOT EXISTS cowork_workflows (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    definition_json TEXT NOT NULL,
    max_iterations INTEGER NOT NULL DEFAULT 50,
    concurrency INTEGER NOT NULL DEFAULT 1,
    cron_expression TEXT,
    workspace_mode TEXT NOT NULL DEFAULT 'own',
    remote_workspace_id TEXT,
    chat_thread_id TEXT,
    browser_cookie_source TEXT,
    allow_remote_shell INTEGER NOT NULL DEFAULT 0,
    python_interpreter TEXT,
    current_version INTEGER NOT NULL DEFAULT 1,
    owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cowork_workflow_versions (
    id TEXT PRIMARY KEY NOT NULL,
    workflow_id TEXT NOT NULL REFERENCES cowork_workflows(id) ON DELETE CASCADE,
    version_number INTEGER NOT NULL,
    definition_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (workflow_id, version_number)
);

CREATE TABLE IF NOT EXISTS cowork_user_workflow_prefs (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workflow_id TEXT NOT NULL REFERENCES cowork_workflows(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (user_id, workflow_id)
);

CREATE TABLE IF NOT EXISTS cowork_workflow_runs (
    id TEXT PRIMARY KEY NOT NULL,
    workflow_id TEXT NOT NULL REFERENCES cowork_workflows(id) ON DELETE CASCADE,
    definition_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',
    triggered_by TEXT,
    input_json TEXT,
    output_json TEXT,
    summary TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT
);

CREATE TABLE IF NOT EXISTS cowork_workflow_run_logs (
    id TEXT PRIMARY KEY NOT NULL,
    run_id TEXT NOT NULL REFERENCES cowork_workflow_runs(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL,
    level TEXT NOT NULL DEFAULT 'info',
    message TEXT NOT NULL,
    detail TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cowork_workflow_state (
    workflow_id TEXT NOT NULL REFERENCES cowork_workflows(id) ON DELETE CASCADE,
    scope_key TEXT NOT NULL DEFAULT '',
    key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    expires_at TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (workflow_id, scope_key, key)
);

CREATE TABLE IF NOT EXISTS cowork_remote_workspaces (
    id TEXT PRIMARY KEY NOT NULL,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    transport TEXT NOT NULL DEFAULT 'exe',
    base_url TEXT,
    token_encrypted TEXT,
    ssh_host TEXT,
    ssh_port INTEGER,
    ssh_username TEXT,
    ssh_auth_encrypted TEXT,
    ssh_host_key TEXT,
    agent_capabilities_json TEXT,
    last_seen_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cowork_git_credentials (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL DEFAULT 'github',
    username TEXT,
    pat_encrypted TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cowork_credentials (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    credential_data_encrypted TEXT NOT NULL,
    field_schema_json TEXT NOT NULL,
    allowed_hosts_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (user_id, code)
);

CREATE TABLE IF NOT EXISTS cowork_share_grants (
    id TEXT PRIMARY KEY NOT NULL,
    resource_type TEXT NOT NULL,
    resource_id TEXT NOT NULL,
    subject_type TEXT NOT NULL,
    subject_id TEXT,
    created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_share_grants_subject ON cowork_share_grants(resource_type, resource_id, subject_type, subject_id) WHERE subject_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_share_grants_everyone ON cowork_share_grants(resource_type, resource_id, subject_type) WHERE subject_id IS NULL;
