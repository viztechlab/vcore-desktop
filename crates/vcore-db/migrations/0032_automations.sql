-- Automations: trigger + action + lifecycle (inspired by OpenCode Automation).
-- Replaces the old scheduled-tasks runner while keeping old rows migrated.
CREATE TABLE IF NOT EXISTS cowork_automations (
    id TEXT PRIMARY KEY NOT NULL,
    owner_id TEXT,
    name TEXT NOT NULL,
    trigger_json TEXT NOT NULL,
    tz TEXT NOT NULL DEFAULT 'UTC',
    action_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','done')),
    next_due_at TEXT,
    expires_at TEXT,
    timeout_secs INTEGER,
    state_json TEXT,
    run_count INTEGER NOT NULL DEFAULT 0,
    last_run_at TEXT,
    last_outcome TEXT,
    last_output TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS cowork_automations_due_idx
    ON cowork_automations(status, next_due_at);

CREATE TABLE IF NOT EXISTS cowork_automation_runs (
    id TEXT PRIMARY KEY NOT NULL,
    automation_id TEXT NOT NULL REFERENCES cowork_automations(id) ON DELETE CASCADE,
    trigger_kind TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    output TEXT,
    error TEXT
);

CREATE INDEX IF NOT EXISTS cowork_automation_runs_auto_idx
    ON cowork_automation_runs(automation_id, started_at DESC);

INSERT OR IGNORE INTO cowork_automations (
    id, owner_id, name, trigger_json, tz, action_json, status, next_due_at,
    run_count, last_run_at, last_outcome, created_at, updated_at
)
SELECT
    'aut_' || s.id,
    s.owner_id,
    s.name,
    json_object('type', 'cron', 'cron', s.cron_expression, 'tz', s.timezone),
    s.timezone,
    json_object('type', 'prompt', 'prompt', s.prompt, 'threadId', s.thread_id),
    CASE WHEN s.is_active = 1 THEN 'active' ELSE 'paused' END,
    s.next_run_at,
    s.run_count,
    s.last_run_at,
    CASE WHEN s.last_run_at IS NOT NULL THEN 'fired' ELSE NULL END,
    s.created_at,
    s.updated_at
FROM cowork_scheduled_tasks s;

-- Existing workflows with a cron expression become workflow automations.
-- next_due_at starts NULL and the automation engine backfills it on first tick.
INSERT OR IGNORE INTO cowork_automations (
    id, owner_id, name, trigger_json, tz, action_json, status, next_due_at,
    run_count, last_run_at, last_outcome, created_at, updated_at
)
SELECT
    'aut_wf_' || w.id,
    w.owner_id,
    'Workflow: ' || w.name,
    json_object('type', 'cron', 'cron', trim(w.cron_expression), 'tz', 'UTC'),
    'UTC',
    json_object('type', 'workflow', 'workflowId', w.id),
    CASE WHEN w.is_active = 1 THEN 'active' ELSE 'paused' END,
    NULL,
    0,
    NULL,
    NULL,
    w.created_at,
    w.updated_at
FROM cowork_workflows w
WHERE trim(coalesce(w.cron_expression, '')) != '';
