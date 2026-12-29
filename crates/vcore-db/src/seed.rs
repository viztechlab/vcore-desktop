use anyhow::Result;
use chrono::Utc;
use sqlx::SqlitePool;
use vcore_core::new_uuid_v7;

struct BuiltinAssistantSeed {
    code: &'static str,
    name: &'static str,
    category: &'static str,
    description: &'static str,
    sort_order: i64,
    prompts: [&'static str; 3],
}

const BUILTIN_ASSISTANTS: &[BuiltinAssistantSeed] = &[
    BuiltinAssistantSeed { code: "vcore-ai", name: "VCORE AI", category: "Core", description: "Default general Cowork assistant for files, research, web, and daily collaboration.", sort_order: -10, prompts: ["Summarize the architecture of this workspace", "Draft a sprint plan and save it to Knowledge", "Search recent docs and compare options"] },
    BuiltinAssistantSeed { code: "coder", name: "Coder", category: "Engineering", description: "Software engineering persona with repo-wide search, editing, PTY, Git, and LSP tools.", sort_order: -9, prompts: ["Inspect auth.rs and review refresh token security", "Run cargo test and fix any failing assertions", "Explain the WebRTC FramePacer pipeline"] },
    BuiltinAssistantSeed { code: "vcore-butler", name: "VCORE Butler", category: "Core", description: "Meta-assistant for authoring skills, MCP bridges, templates, and custom assistants.", sort_order: -8, prompts: ["Create a custom skill with /skill commands", "Configure a new MCP REST bridge server", "Duplicate and tune an assistant tool policy"] },
    BuiltinAssistantSeed { code: "cowork", name: "Cowork", category: "Core", description: "Collaborative workspace generalist for shared rooms, teams, and multi-user threads.", sort_order: -7, prompts: ["Break down tasks across the team board", "Prepare a shared summary for the room", "Organize workspace attachments and notes"] },
    BuiltinAssistantSeed { code: "planning-with-files", name: "Planning with Files", category: "Core", description: "Structured multi-step planning anchored in workspace documents and Knowledge plans.", sort_order: -6, prompts: ["Draft a phased migration plan in Knowledge", "Audit dependencies across Cargo crates", "Create a checklist of acceptance criteria"] },
    BuiltinAssistantSeed { code: "word-creator", name: "Word Creator", category: "Office", description: "Creates polished .docx proposals, SOPs, and memos using OfficeCLI.", sort_order: 1, prompts: ["Draft an executive proposal .docx", "Format a technical SOP with numbered sections", "Convert markdown notes into a clean Word doc"] },
    BuiltinAssistantSeed { code: "word-form-creator", name: "Word Form Creator", category: "Office", description: "Builds structured fillable .docx forms, checklists, and sign-off sheets.", sort_order: 2, prompts: ["Build an onboarding checklist .docx form", "Create a vendor assessment form with tables", "Generate a QA sign-off sheet"] },
    BuiltinAssistantSeed { code: "excel-creator", name: "Excel Creator", category: "Office", description: "Generates multi-sheet .xlsx workbooks with formulas, styling, and charts.", sort_order: 3, prompts: ["Build a monthly budget .xlsx with SUMIFS", "Generate an engineering capacity tracker", "Convert CSV metrics into formatted Excel tabs"] },
    BuiltinAssistantSeed { code: "ppt-creator", name: "PPT Creator", category: "Office", description: "Creates clean presentations via OfficeCLI, Codex-PPT, or HTML presenter decks.", sort_order: 4, prompts: ["Create a 10-slide product launch deck", "Turn our architecture doc into an HTML deck", "Refine slide hierarchy and speaker notes"] },
    BuiltinAssistantSeed { code: "morph-ppt", name: "Morph PPT", category: "Office", description: "Builds PowerPoint decks featuring smooth Morph transitions and visual continuity.", sort_order: 5, prompts: ["Design a 6-slide Morph transition story", "Animate an architecture diagram across slides", "Build a visual roadmap deck with Morph"] },
    BuiltinAssistantSeed { code: "morph-ppt-3d", name: "Morph PPT 3D", category: "Office", description: "Creates 3D-camera and perspective Morph slide decks for high-impact keynotes.", sort_order: 6, prompts: ["Create a 3D perspective product showcase", "Build an isometric system flow deck", "Design a keynote opener with 3D Morph"] },
    BuiltinAssistantSeed { code: "pitch-deck-creator", name: "Pitch Deck Creator", category: "Office", description: "Structures investor-ready pitch decks with problem, market, traction, and financials.", sort_order: 7, prompts: ["Draft a 12-slide Seed pitch deck", "Structure our GTM and unit economics slides", "Review and tighten narrative flow"] },
    BuiltinAssistantSeed { code: "dashboard-creator", name: "Dashboard Creator", category: "Office", description: "Builds interactive data dashboards and KPI workbooks from raw datasets.", sort_order: 8, prompts: ["Build a KPI workbook from Q4 sales CSV", "Create an interactive HTML telemetry view", "Summarize weekly metrics with variance charts"] },
    BuiltinAssistantSeed { code: "financial-model-creator", name: "Financial Model", category: "Office", description: "Builds 3-statement financial models, unit economics, and sensitivity tables in Excel.", sort_order: 9, prompts: ["Create a 3-year SaaS P&L and cashflow model", "Add scenario toggles (Base / Bull / Bear)", "Verify balance sheet formulas and checks"] },
    BuiltinAssistantSeed { code: "academic-paper", name: "Academic Paper", category: "Office", description: "Drafts structured research papers, literature reviews, and citations.", sort_order: 10, prompts: ["Outline an IEEE-style systems paper", "Format methodology and benchmark tables", "Proofread abstract and bibliography"] },
    BuiltinAssistantSeed { code: "motion-designer", name: "Motion Designer", category: "Media & UI", description: "Produces deterministic HTML/GSAP/CSS motion graphics exported to MP4/WebM.", sort_order: 11, prompts: ["Create a 10s product teaser in HyperFrames", "Animate code diff highlights to 1080p MP4", "Lint current motion composition timeline"] },
    BuiltinAssistantSeed { code: "ui-ux-pro-max", name: "UI/UX Pro Max", category: "Media & UI", description: "Designs refined interfaces, design tokens, and interactive vcore_render prototypes.", sort_order: 12, prompts: ["Audit this UI for contrast and spacing", "Render an interactive settings prototype", "Define an accessible dark/light token set"] },
    BuiltinAssistantSeed { code: "beautiful-mermaid", name: "Beautiful Mermaid", category: "Media & UI", description: "Crafts clean sequence, architecture, and ER diagrams with high-contrast Mermaid themes.", sort_order: 13, prompts: ["Diagram the HOST/JOIN/LOCAL data flow", "Draw an ERD for the 44 Cowork SQLite tables", "Visualize the WebRTC SFU signaling sequence"] },
    BuiltinAssistantSeed { code: "game-3d", name: "Game 3D", category: "Media & UI", description: "Prototypes interactive WebGL / Three.js 3D scenes and playable mini-games.", sort_order: 14, prompts: ["Prototype a Three.js isometric office scene", "Build a physics sandbox HTML artifact", "Optimize shader draw calls to 60fps"] },
    BuiltinAssistantSeed { code: "human-3-coach", name: "Human 3.0 Coach", category: "Specialized", description: "Reflective coaching and structured goal setting for personal and team growth.", sort_order: 15, prompts: ["Run a weekly engineering retrospective", "Clarify quarterly focus and trade-offs", "Break a large goal into daily habits"] },
    BuiltinAssistantSeed { code: "story-roleplay", name: "Story Roleplay", category: "Specialized", description: "Interactive narrative writing, worldbuilding, and scenario simulation.", sort_order: 16, prompts: ["Simulate a production incident tabletop drill", "Draft a branching onboarding story", "Brainstorm user persona scenarios"] },
    BuiltinAssistantSeed { code: "social-job-publisher", name: "Social & Job Publisher", category: "Specialized", description: "Prepares tailored job descriptions, hiring posts, and multi-channel announcements.", sort_order: 17, prompts: ["Write a Senior Rust Engineer job post", "Draft release notes for X and LinkedIn", "Create an internal engineering newsletter"] },
    BuiltinAssistantSeed { code: "moltbook", name: "Moltbook", category: "Specialized", description: "Structured notebook and knowledge synthesis assistant for long-horizon research.", sort_order: 18, prompts: ["Synthesize 5 research notes into one brief", "Compare trade-offs in a structured matrix", "Extract action items from meeting transcripts"] },
    BuiltinAssistantSeed { code: "openclaw-setup", name: "OpenClaw Setup", category: "Specialized", description: "Guides external channel bots, pairing, and automation bridge setup.", sort_order: 19, prompts: ["Connect a Telegram bot with pairing enabled", "Configure Slack webhook channel binding", "Test scheduled Cron task delivery"] },
];

pub async fn ensure_defaults(pool: &SqlitePool) -> Result<()> {
    let now = Utc::now().to_rfc3339();

    // Zero-setup local admin user so LOCAL mode starts immediately with no login wall.
    sqlx::query(
        r#"
        INSERT INTO users (id, username, display_name, is_admin, is_active, presence_status, created_at, updated_at)
        VALUES (?, 'local', 'Local Workspace', 1, 1, 'online', ?, ?)
        ON CONFLICT(username) DO NOTHING
        "#,
    )
    .bind(new_uuid_v7())
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await?;

    // Seed all 24 built-in VCORE Cowork assistants idempotently.
    for item in BUILTIN_ASSISTANTS {
        let avatar_path = format!("/assets/avatars/{}.jpg", item.code);
        let prompts_json = serde_json::to_string(&item.prompts)?;
        sqlx::query(
            r#"
            INSERT INTO cowork_assistants (
                id, code, name, type, category, avatar, description, system_prompt,
                prompts_json, is_official, is_shared, sort_order, created_at, updated_at
            )
            VALUES (?, ?, ?, 'BUILTIN', ?, ?, ?, '', ?, 1, 1, ?, ?, ?)
            ON CONFLICT(code) DO NOTHING
            "#,
        )
        .bind(new_uuid_v7())
        .bind(item.code)
        .bind(item.name)
        .bind(item.category)
        .bind(&avatar_path)
        .bind(item.description)
        .bind(&prompts_json)
        .bind(item.sort_order)
        .bind(&now)
        .bind(&now)
        .execute(pool)
        .await?;
    }

    for p in vcore_core::thinking_profiles() {
        sqlx::query(
            r#"
            INSERT INTO ai_thinking_profiles (code, name, api_style, levels_json, default_level, budget_map_json, options_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(code) DO UPDATE SET name=excluded.name, api_style=excluded.api_style,
                levels_json=excluded.levels_json, default_level=excluded.default_level,
                budget_map_json=excluded.budget_map_json, options_json=excluded.options_json
            "#,
        )
        .bind(&p.code)
        .bind(&p.name)
        .bind(&p.api_style)
        .bind(serde_json::to_string(&p.levels)?)
        .bind(&p.default_level)
        .bind(p.budget_map.to_string())
        .bind(p.options.to_string())
        .bind(&now)
        .execute(pool)
        .await?;
    }
    // Zero-setup default: seed OpenCode Free (managed local OpenCode CLI) backends with ordered fallback if no AI backend exists.
    let (backend_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM ai_backend_configs")
        .fetch_one(pool)
        .await?;
    if backend_count == 0 {
        sqlx::query(
            r#"
            INSERT OR IGNORE INTO ai_provider_groups (
                id, name, provider_type, api_type, base_url, use_full_url,
                auth_mode, is_active, created_at, updated_at
            )
            VALUES (
                'grp-opencode-free', 'OpenCode Free',
                'opencode_local', 'chat-completions', NULL, 0,
                'api_key', 1, ?, ?
            )
            "#,
        )
        .bind(&now)
        .bind(&now)
        .execute(pool)
        .await?;

        sqlx::query(
            r#"
            INSERT INTO ai_backend_configs (
                id, code, name, provider_type, api_type, base_url, use_full_url, model_id, group_id,
                is_vision, supports_pdf, supports_audio, supports_video, supports_image_gen,
                max_tokens, context_window, temperature, retry_count, timeout_ms,
                fallback_backend_ids_json, comments, is_active, is_default, created_at, updated_at
            )
            VALUES
            (
                'zen-deepseek-free', 'opencode-free-deepseek', 'OpenCode Free · DeepSeek V4.1 Flash 1214 (Free)',
                'opencode_local', 'chat-completions', NULL, 0, 'deepseek-v4.1-flash-free', 'grp-opencode-free',
                1, 0, 0, 0, 0, 8192, 200000, 0.2, 1, 120000,
                '["zen-muse-ember-free","zen-mimo-free","zen-big-pickle-free"]',
                'Default free model powered by the local OpenCode CLI server (no API key required).',
                1, 1, ?, ?
            ),
            (
                'zen-muse-ember-free', 'opencode-free-muse-ember', 'OpenCode Free · Muse Ember 1.1 (Free)',
                'opencode_local', 'chat-completions', NULL, 0, 'muse-ember-1.1-free', 'grp-opencode-free',
                1, 1, 1, 1, 0, 8192, 1048576, 0.2, 1, 120000,
                NULL,
                'Free long-context multimodal model via local OpenCode CLI.',
                1, 0, ?, ?
            ),
            (
                'zen-subq-savant-free', 'opencode-free-subq-savant', 'OpenCode Free · SubQ Savant 1.4 (Free)',
                'opencode_local', 'chat-completions', NULL, 0, 'subq-savant-1.4-free', 'grp-opencode-free',
                1, 1, 0, 0, 0, 8192, 4194304, 0.2, 1, 120000,
                NULL,
                'Free 4M-context multimodal model via local OpenCode CLI.',
                1, 0, ?, ?
            ),
            (
                'zen-flint-free', 'opencode-free-flint', 'OpenCode Free · Flint 1.1 (Free)',
                'opencode_local', 'chat-completions', NULL, 0, 'flint-v1.1-free', 'grp-opencode-free',
                0, 0, 0, 0, 0, 8192, 262144, 0.2, 1, 120000,
                NULL,
                'Free text model via local OpenCode CLI.',
                1, 0, ?, ?
            ),
            (
                'zen-hy4-flash-free', 'opencode-free-hy4-flash', 'OpenCode Free · Hy4.1 Flash (Free)',
                'opencode_local', 'chat-completions', NULL, 0, 'hy4-flash-free', 'grp-opencode-free',
                1, 0, 0, 0, 0, 8192, 1048576, 0.2, 1, 120000,
                NULL,
                'Free 1M-context vision model via local OpenCode CLI.',
                1, 0, ?, ?
            ),
            (
                'zen-iceman-free', 'opencode-free-iceman', 'OpenCode Free · Iceman (Free)',
                'opencode_local', 'chat-completions', NULL, 0, 'iceman-free', 'grp-opencode-free',
                0, 0, 0, 0, 0, 8192, 262144, 0.2, 1, 120000,
                NULL,
                'Free text model via local OpenCode CLI.',
                1, 0, ?, ?
            ),
            (
                'zen-nemotron-super-vl-free', 'opencode-free-nemotron-super-vl', 'OpenCode Free · Nemotron 3.5 Super VL (Free)',
                'opencode_local', 'chat-completions', NULL, 0, 'nemotron-3.5-super-vl-free', 'grp-opencode-free',
                1, 0, 0, 0, 0, 8192, 1048576, 0.2, 1, 120000,
                NULL,
                'Free Nemotron vision-language model via local OpenCode CLI.',
                1, 0, ?, ?
            ),
            (
                'zen-mimo-free', 'opencode-free-mimo', 'OpenCode Free · MiMo-V2.6-Flash (Free)',
                'opencode_local', 'chat-completions', NULL, 0, 'mimo-v2.6-flash-free', 'grp-opencode-free',
                1, 0, 1, 1, 0, 8192, 200000, 0.2, 1, 120000,
                NULL,
                'Free multimodal (text, image, audio, video) model via local OpenCode CLI.',
                1, 0, ?, ?
            ),
            (
                'zen-nemotron-lightning-free', 'opencode-free-nemotron-lightning', 'OpenCode Free · Nemotron 3.5 Lightning (Free)',
                'opencode_local', 'chat-completions', NULL, 0, 'nemotron-3.5-lightning-free', 'grp-opencode-free',
                0, 0, 0, 0, 0, 8192, 262144, 0.2, 1, 120000,
                NULL,
                'Free fast text model via local OpenCode CLI.',
                1, 0, ?, ?
            ),
            (
                'zen-big-pickle-free', 'opencode-free-big-pickle', 'OpenCode Free · Big Pickle (Free)',
                'opencode_local', 'chat-completions', NULL, 0, 'big-pickle', 'grp-opencode-free',
                0, 0, 0, 0, 0, 8192, 200000, 0.2, 1, 120000,
                '["zen-mimo-free","zen-deepseek-free"]',
                'Free reasoning model via local OpenCode CLI (no API key required).',
                1, 0, ?, ?
            )
            "#,
        )
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .bind(&now)
        .execute(pool)
        .await?;
    } else {
        // Upgrade legacy keyless `grp-opencode-zen-free` rows to the managed local OpenCode CLI
        // runtime ("OpenCode Free") so existing installs can run OpenCode free models reliably.
        // Groups/backends where the user configured an API key or OAuth token are left untouched.
        let legacy_keyless: Option<(String,)> = sqlx::query_as(
            "SELECT id FROM ai_provider_groups \
             WHERE id = 'grp-opencode-zen-free' AND provider_type = 'opencode_zen' \
               AND (api_key_encrypted IS NULL OR api_key_encrypted = '') \
               AND (oauth_json_encrypted IS NULL OR oauth_json_encrypted = '')",
        )
        .fetch_optional(pool)
        .await?;
        if legacy_keyless.is_some() {
            sqlx::query(
                "UPDATE ai_provider_groups \
                 SET name = 'OpenCode Free', provider_type = 'opencode_local', base_url = NULL, updated_at = ? \
                 WHERE id = 'grp-opencode-zen-free'",
            )
            .bind(&now)
            .execute(pool)
            .await?;
        }
        // Keep all seeded free children of `grp-opencode-zen-free` aligned with `opencode_local`
        // once that group is on `opencode_local` (including rows where a user previously tried
        // pasting a key into a free model to work around 429 errors).
        sqlx::query(
            "UPDATE ai_backend_configs \
             SET provider_type = 'opencode_local', base_url = NULL, \
                 name = REPLACE(name, 'OpenCode Zen · ', 'OpenCode Free · '), updated_at = ? \
             WHERE group_id IN (SELECT id FROM ai_provider_groups WHERE provider_type = 'opencode_local') \
               AND provider_type = 'opencode_zen'",
        )
        .bind(&now)
        .execute(pool)
        .await?;
    }

    Ok(())
}

/// Reset a built-in/official assistant back to its seeded defaults.
/// Returns `Ok(true)` if the code matched a built-in assistant and was reset.
pub async fn reset_builtin_assistant(pool: &SqlitePool, code: &str) -> Result<bool> {
    let Some(item) = BUILTIN_ASSISTANTS.iter().find(|a| a.code == code) else {
        return Ok(false);
    };
    let avatar_path = format!("/assets/avatars/{}.jpg", item.code);
    let prompts_json = serde_json::to_string(&item.prompts)?;
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        r#"
        UPDATE cowork_assistants SET
            name = ?, category = ?, avatar = ?, agent_avatar_id = NULL,
            description = ?, system_prompt = '',
            prompts_json = ?, default_skills_json = '[]', default_disabled_skills_json = '[]',
            default_mcp_ids_json = '[]', tool_policy_json = NULL, default_model_id = NULL,
            is_active = 1, sort_order = ?, updated_at = ?
        WHERE code = ? AND is_official = 1
        "#,
    )
    .bind(item.name)
    .bind(item.category)
    .bind(&avatar_path)
    .bind(item.description)
    .bind(&prompts_json)
    .bind(item.sort_order)
    .bind(&now)
    .bind(item.code)
    .execute(pool)
    .await?;
    Ok(true)
}
