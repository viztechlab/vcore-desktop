(function () {
  'use strict';

  const svg = (paths, cls = 'svg-icon') =>
    `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;

  const ICONS = {
    plus: svg('<path d="M12 5v14M5 12h14"/>'),
    search: svg('<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>'),
    sidebar: svg('<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>'),
    panelRight: svg('<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/>'),
    columns: svg('<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M12 3v18"/>'),
    sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>'),
    moon: svg('<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>'),
    palette: svg('<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2Z"/>'),
    chat: svg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>'),
    bot: svg('<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2M20 14h2M15 13v2M9 13v2"/>'),
    sparkles: svg('<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z"/>'),
    plug: svg('<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>'),
    server: svg('<rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6 6h.01M6 18h.01"/>'),
    workflow: svg('<rect width="6" height="6" x="3" y="3" rx="1"/><rect width="6" height="6" x="15" y="15" rx="1"/><path d="M6 9v3a2 2 0 0 0 2 2h4"/><path d="M18 15v-3a2 2 0 0 0-2-2h-4"/>'),
    box: svg('<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>'),
    users: svg('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>'),
    clock: svg('<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>'),
    settings: svg('<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>'),
    globe: svg('<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>'),
    folder: svg('<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>'),
    git: svg('<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>'),
    terminal: svg('<polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/>'),
    chart: svg('<path d="M21.21 15.89A10 10 0 1 1 8 2.83"/><path d="M22 12A10 10 0 0 0 12 2v10Z"/>'),
    book: svg('<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/>'),
    brain: svg('<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/>'),
    film: svg('<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 3v18M17 3v18M3 7.5h4M3 12h18M3 16.5h4M17 7.5h4M17 16.5h4"/>'),
    play: svg('<polygon points="6 3 20 12 6 21 6 3"/>', 'svg-icon sm'),
    squareStop: svg('<rect width="14" height="14" x="5" y="5" rx="2"/>', 'svg-icon sm'),
    layers: svg('<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>', 'svg-icon sm'),
    pin: svg('<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>', 'svg-icon sm'),
    scan: svg('<path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/>', 'svg-icon sm'),
    chevronDown: svg('<path d="m6 9 6 6 6-6"/>', 'svg-icon sm'),
    close: svg('<path d="M18 6 6 18M6 6l12 12"/>', 'svg-icon sm'),
    minus: svg('<path d="M5 12h14"/>', 'svg-icon sm'),
    square: svg('<rect width="14" height="14" x="5" y="5" rx="1.5"/>', 'svg-icon sm'),
    check: svg('<polyline points="20 6 9 17 4 12"/>', 'svg-icon sm'),
    copy: svg('<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>', 'svg-icon sm'),
    mic: svg('<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/>', 'svg-icon sm'),
    monitor: svg('<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>', 'svg-icon sm'),
    key: svg('<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>', 'svg-icon sm'),
    arrowLeft: svg('<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>', 'svg-icon sm'),
    reply: svg('<polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>', 'svg-icon xs'),
    forward: svg('<polyline points="15 17 20 12 15 7"/><path d="M4 18v-2a4 4 0 0 1 4-4h12"/>', 'svg-icon xs'),
    edit: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4Z"/>', 'svg-icon xs'),
    fork: svg('<circle cx="12" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9"/><path d="M12 12v3"/>', 'svg-icon xs'),
    music: svg('<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>', 'svg-icon sm'),
    pause: svg('<rect width="4" height="14" x="6" y="5"/><rect width="4" height="14" x="14" y="5"/>', 'svg-icon sm'),
    kanban: svg('<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M8 7v7M12 7v4M16 7v9"/>', 'svg-icon sm'),
    file: svg('<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>', 'svg-icon sm'),
    calendarClock: svg('<path d="M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5"/><path d="M16 2v4M8 2v4M3 10h5"/><circle cx="16" cy="16" r="6"/><path d="M16 14v2l1.5 1"/>'),
    archive: svg('<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>'),
    folderPlus: svg('<path d="M12 10v6M9 13h6"/><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>'),
    userPlus: svg('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" x2="19" y1="8" y2="14"/><line x1="22" x2="16" y1="11" y2="11"/>')
  };

  // All 24 Built-in Assistants from VCORE (with real ./assets/avatars/<code>.jpg)
  const ASSISTANTS = [
    { code: 'vcore-ai', name: 'VCORE AI', category: 'Core', desc: 'Default general Cowork assistant for files, research, web, and daily collaboration.', prompts: ['Summarize the architecture of this workspace', 'Draft a sprint plan and save it to Knowledge', 'Search recent docs and compare options'] },
    { code: 'coder', name: 'Coder', category: 'Engineering', desc: 'Software engineering persona with repo-wide search, editing, PTY, Git, and LSP tools.', prompts: ['Inspect auth.rs and review refresh token security', 'Run cargo test and fix any failing assertions', 'Explain the WebRTC FramePacer pipeline'] },
    { code: 'vcore-butler', name: 'VCORE Butler', category: 'Core', desc: 'Meta-assistant for authoring skills, MCP bridges, templates, and custom assistants.', prompts: ['Create a custom skill with /skill commands', 'Configure a new MCP REST bridge server', 'Duplicate and tune an assistant tool policy'] },
    { code: 'cowork', name: 'Cowork', category: 'Core', desc: 'Collaborative workspace generalist for shared rooms, teams, and multi-user threads.', prompts: ['Break down tasks across the team board', 'Prepare a shared summary for the room', 'Organize workspace attachments and notes'] },
    { code: 'planning-with-files', name: 'Planning with Files', category: 'Core', desc: 'Structured multi-step planning anchored in workspace documents and Knowledge plans.', prompts: ['Draft a phased migration plan in Knowledge', 'Audit dependencies across Cargo crates', 'Create a checklist of acceptance criteria'] },
    { code: 'word-creator', name: 'Word Creator', category: 'Office', desc: 'Creates polished .docx proposals, SOPs, and memos using OfficeCLI.', prompts: ['Draft an executive proposal .docx', 'Format a technical SOP with numbered sections', 'Convert markdown notes into a clean Word doc'] },
    { code: 'word-form-creator', name: 'Word Form Creator', category: 'Office', desc: 'Builds structured fillable .docx forms, checklists, and sign-off sheets.', prompts: ['Build an onboarding checklist .docx form', 'Create a vendor assessment form with tables', 'Generate a QA sign-off sheet'] },
    { code: 'excel-creator', name: 'Excel Creator', category: 'Office', desc: 'Generates multi-sheet .xlsx workbooks with formulas, styling, and charts.', prompts: ['Build a monthly budget .xlsx with SUMIFS', 'Generate an engineering capacity tracker', 'Convert CSV metrics into formatted Excel tabs'] },
    { code: 'ppt-creator', name: 'PPT Creator', category: 'Office', desc: 'Creates clean presentations via OfficeCLI, Codex-PPT, or HTML presenter decks.', prompts: ['Create a 10-slide product launch deck', 'Turn our architecture doc into an HTML deck', 'Refine slide hierarchy and speaker notes'] },
    { code: 'morph-ppt', name: 'Morph PPT', category: 'Office', desc: 'Builds PowerPoint decks featuring smooth Morph transitions and visual continuity.', prompts: ['Design a 6-slide Morph transition story', 'Animate an architecture diagram across slides', 'Build a visual roadmap deck with Morph'] },
    { code: 'morph-ppt-3d', name: 'Morph PPT 3D', category: 'Office', desc: 'Creates 3D-camera and perspective Morph slide decks for high-impact keynotes.', prompts: ['Create a 3D perspective product showcase', 'Build an isometric system flow deck', 'Design a keynote opener with 3D Morph'] },
    { code: 'pitch-deck-creator', name: 'Pitch Deck Creator', category: 'Office', desc: 'Structures investor-ready pitch decks with problem, market, traction, and financials.', prompts: ['Draft a 12-slide Seed pitch deck', 'Structure our GTM and unit economics slides', 'Review and tighten narrative flow'] },
    { code: 'dashboard-creator', name: 'Dashboard Creator', category: 'Office', desc: 'Builds interactive data dashboards and KPI workbooks from raw datasets.', prompts: ['Build a KPI workbook from Q4 sales CSV', 'Create an interactive HTML telemetry view', 'Summarize weekly metrics with variance charts'] },
    { code: 'financial-model-creator', name: 'Financial Model', category: 'Office', desc: 'Builds 3-statement financial models, unit economics, and sensitivity tables in Excel.', prompts: ['Create a 3-year SaaS P&L and cashflow model', 'Add scenario toggles (Base / Bull / Bear)', 'Verify balance sheet formulas and checks'] },
    { code: 'academic-paper', name: 'Academic Paper', category: 'Office', desc: 'Drafts structured research papers, literature reviews, and citations.', prompts: ['Outline an IEEE-style systems paper', 'Format methodology and benchmark tables', 'Proofread abstract and bibliography'] },
    { code: 'motion-designer', name: 'Motion Designer', category: 'Media & UI', desc: 'Produces deterministic HTML/GSAP/CSS motion graphics exported to MP4/WebM.', prompts: ['Create a 10s product teaser in HyperFrames', 'Animate code diff highlights to 1080p MP4', 'Lint current motion composition timeline'] },
    { code: 'ui-ux-pro-max', name: 'UI/UX Pro Max', category: 'Media & UI', desc: 'Designs refined interfaces, design tokens, and interactive vcore_render prototypes.', prompts: ['Audit this UI for contrast and spacing', 'Render an interactive settings prototype', 'Define an accessible dark/light token set'] },
    { code: 'beautiful-mermaid', name: 'Beautiful Mermaid', category: 'Media & UI', desc: 'Crafts clean sequence, architecture, and ER diagrams with high-contrast Mermaid themes.', prompts: ['Diagram the HOST/JOIN/LOCAL data flow', 'Draw an ERD for the 44 Cowork SQLite tables', 'Visualize the WebRTC SFU signaling sequence'] },
    { code: 'game-3d', name: 'Game 3D', category: 'Media & UI', desc: 'Prototypes interactive WebGL / Three.js 3D scenes and playable mini-games.', prompts: ['Prototype a Three.js isometric office scene', 'Build a physics sandbox HTML artifact', 'Optimize shader draw calls to 60fps'] },
    { code: 'human-3-coach', name: 'Human 3.0 Coach', category: 'Specialized', desc: 'Reflective coaching and structured goal setting for personal and team growth.', prompts: ['Run a weekly engineering retrospective', 'Clarify quarterly focus and trade-offs', 'Break a large goal into daily habits'] },
    { code: 'story-roleplay', name: 'Story Roleplay', category: 'Specialized', desc: 'Interactive narrative writing, worldbuilding, and scenario simulation.', prompts: ['Simulate a production incident tabletop drill', 'Draft a branching onboarding story', 'Brainstorm user persona scenarios'] },
    { code: 'social-job-publisher', name: 'Social & Job Publisher', category: 'Specialized', desc: 'Prepares tailored job descriptions, hiring posts, and multi-channel announcements.', prompts: ['Write a Senior Rust Engineer job post', 'Draft release notes for X and LinkedIn', 'Create an internal engineering newsletter'] },
    { code: 'moltbook', name: 'Moltbook', category: 'Specialized', desc: 'Structured notebook and knowledge synthesis assistant for long-horizon research.', prompts: ['Synthesize 5 research notes into one brief', 'Compare trade-offs in a structured matrix', 'Extract action items from meeting transcripts'] },
    { code: 'openclaw-setup', name: 'OpenClaw Setup', category: 'Specialized', desc: 'Guides external channel bots, pairing, and automation bridge setup.', prompts: ['Connect a Telegram bot with pairing enabled', 'Configure Slack webhook channel binding', 'Test scheduled Cron task delivery'] }
  ];

  const WORKSPACE_TASKS = [
    { label: 'cargo check --workspace', source: '.vcore/tasks.json', cmd: 'cargo check --workspace --all-targets', group: 'build', cwd: 'C:\\Projects\\VCORE DESKTOP' },
    { label: 'cargo test -p vcore-server', source: '.vcore/tasks.json', cmd: 'cargo test -p vcore-server', group: 'test', cwd: 'C:\\Projects\\VCORE DESKTOP' },
    { label: 'ui: dev server (vite)', source: '.vscode/tasks.json', cmd: 'npm run dev --prefix ui', group: 'serve', cwd: 'C:\\Projects\\VCORE DESKTOP\\ui' },
    { label: 'tauri: build installer', source: '.vcore/tasks.json', cmd: 'cargo tauri build --target x86_64-pc-windows-gnu', group: 'package', cwd: 'C:\\Projects\\VCORE DESKTOP' },
    { label: 'deploy: ${input:env} agent', source: '.vscode/tasks.json', cmd: 'node scripts/deploy-agent.js --env ${input:env}', group: 'deploy', cwd: 'C:\\Projects\\VCORE DESKTOP', inputPrompt: { id: 'env', label: 'Target Environment', default: 'staging' } }
  ];

  const state = {
    theme: 'dark',
    accent: 'antigravity', // antigravity | cobalt | amber
    screen: 'app', // welcome | host-setup | login | app
    mode: 'local', // local | host | join
    welcomeSelection: 'local',
    page: 'chat',
    chatMode: 'stream', // hero | stream | team-board
    selectedAssistant: 'coder',
    assistantFilter: '',
    settingsTab: 'providers',
    rightTab: 'terminal',
    rightExpanded: false,
    browserLane: 'native',
    previewTab: 'auth.rs',
    sidebarOpen: true,
    sidebarSearchOpen: false,
    sidebarArchived: false,
    previewOpen: false,
    rightOpen: true,
    workspace: 'Local · C:\\Projects\\VCORE DESKTOP',
    activeThread: 'Rust Server & SQLite WAL Port',
    audioPlaying: true,
    invitePending: true,
    user: { username: 'local', displayName: 'Local Workspace', nickname: 'dev', bio: 'Building VCORE Cowork Desktop in Rust.', phone: '', presence: 'online', statusMsg: 'Designing desktop harness', statusExpiry: '4h', role: 'Owner' },
    roomsTab: 'rooms', // rooms | working-areas | avatar-studio
    avatarDraft: { name: 'My Studio Avatar', skin: '#f1c29b', hair: '#2a2420', outfit: '#3b4252', accent: '#e3e3e6', accessory: 'headphones', facing: 'front' },
    savedAvatars: [
      { name: 'My Studio Avatar', skin: '#f1c29b', hair: '#2a2420', outfit: '#3b4252', accessory: 'headphones' },
      { name: 'Coder Sprite', skin: '#e8b48a', hair: '#1d222b', outfit: '#28303d', accessory: 'glasses' },
      { name: 'Designer Sprite', skin: '#f4ccb0', hair: '#5a3825', outfit: '#3e3633', accessory: 'cap' }
    ],
    areaDraft: {
      name: 'Engineering Loft',
      code: 'eng-loft',
      type: 'PRIVATE',
      theme: 'Dark Graphite Loft',
      tool: 'desk',
      cells: [
        'desk', '', 'desk', '', '', 'whiteboard', '', 'plant',
        '', '', '', '', 'meeting', 'meeting', '', '',
        'desk', '', 'desk', '', 'meeting', 'meeting', '', 'cinema',
        'plant', '', '', 'sofa', 'sofa', '', '', 'arcade'
      ]
    },
    termTabs: [
      { id: 't1', title: 'PowerShell', shell: 'powershell.exe', status: 'idle', exitCode: 0, elapsed: '', sessionId: 'pty-91a', persist: true, lines: ['PS C:\\Projects\\VCORE DESKTOP> git status -s', 'M  crates/vcore-server/src/auth.rs', '?? design/mockup.html', 'PS C:\\Projects\\VCORE DESKTOP> _'] },
      { id: 't2', title: 'cargo test', shell: 'task', status: 'running', exitCode: null, elapsed: '14s', sessionId: 'pty-92b', persist: false, lines: ['> Executing task: cargo test -p vcore-server', '   Compiling vcore-db v0.1.0', '   Compiling vcore-server v0.1.0', '   Running unittests src/lib.rs (18 tests)...'] },
      { id: 't3', title: 'Git Bash', shell: 'bash.exe', status: 'warn', exitCode: 1, elapsed: '', sessionId: 'pty-93c', persist: false, lines: ['$ ./scripts/check-ports.sh', 'error: port 41000 already bound by mediasoup-worker', '[exited with code 1]'] }
    ],
    activeTermId: 't2',
    termSearchOpen: false,
    pendingTaskInput: null,
    providers: [
      { id: 'p1', name: 'Anthropic Primary', type: 'anthropic', model: 'claude-sonnet-4-6', profile: 'anthropic-thinking', caps: ['Vision', 'PDF', 'Cache'], status: 'active', isDefault: true },
      { id: 'p2', name: 'OpenAI Codex OAuth', type: 'openai_codex', model: 'gpt-5.3-codex', profile: 'responses-reasoning', caps: ['Responses', 'Quota'], status: 'active', isDefault: false },
      { id: 'p3', name: 'Google Gemini', type: 'gemini', model: 'gemini-3.1-pro', profile: 'gemini', caps: ['Vision', 'Audio', 'Video'], status: 'active', isDefault: false },
      { id: 'p4', name: 'Local Ollama', type: 'custom', model: 'qwen3-coder:32b', profile: 'enable-thinking', caps: ['Local'], status: 'idle', isDefault: false }
    ],
    users: [
      { id: 'u1', username: 'admin', displayName: 'Host Admin', role: 'Admin', status: 'Online', lastSeen: 'Now' },
      { id: 'u2', username: 'dito', displayName: 'Dito Pratama', role: 'Member', status: 'Online', lastSeen: 'Now' },
      { id: 'u3', username: 'raka', displayName: 'Raka Wijaya', role: 'Member', status: 'Idle', lastSeen: '12m ago' }
    ],
    invites: [
      { id: 'inv1', target: 'Engineering Team', kind: 'TEAM', createdBy: 'admin', expires: 'in 6 days', link: 'https://192.168.1.42:8788/invite/ot_9f3a8c21' }
    ],
    credentials: [
      { id: 'c1', code: 'github_pat', hosts: 'api.github.com, github.com', fields: 'token', updated: 'Today' },
      { id: 'c2', code: 'staging_api', hosts: 'staging.internal.local', fields: 'api_key, secret', updated: '2d ago' }
    ],
    agents: [
      { id: 'a1', name: 'prod-api-01', kind: 'Linux SSH', target: 'ubuntu@10.10.4.21:22', version: 'v1.9.95', browser: 'Playwright + Xvfb :99', status: 'Connected' },
      { id: 'a2', name: 'studio-win11', kind: 'Desktop EXE', target: 'https://192.168.1.88:8787', version: 'v1.9.95', browser: 'Stealth Chrome + Audio', status: 'Connected' }
    ],
    switches: {
      mdns: true,
      openReg: false,
      localAgentInJoin: true,
      cdpBridge: true,
      autoUpdate: true,
      desktopNotify: true,
      allSessionsMemory: false
    }
  };

  function icon(name) { return ICONS[name] || ''; }
  function esc(str) {
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function avatarUrl(code) { return `./assets/avatars/${code}.jpg`; }

  function applyThemeAttrs() {
    document.documentElement.setAttribute('data-theme', state.theme === 'light' ? 'light' : '');
    document.documentElement.setAttribute('data-accent', state.accent === 'antigravity' ? '' : state.accent);
  }

  function showToast(msg) {
    const el = document.getElementById('toast');
    el.innerHTML = `${icon('check')}<span>${esc(msg)}</span>`;
    el.classList.add('show');
    clearTimeout(window._toastTimer);
    window._toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function toggleTheme() {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    applyThemeAttrs();
    renderHeader();
    if (state.page === 'settings') renderSettingsPage();
  }

  function setAccent(preset) {
    state.accent = preset;
    applyThemeAttrs();
    renderHeader();
    if (state.page === 'settings') renderSettingsPage();
    const names = { antigravity: 'Antigravity', cobalt: 'Cobalt Blue', amber: 'OpenChamber Amber' };
    showToast('Color scheme: ' + (names[preset] || preset));
  }

  function toggleAccent() {
    const order = ['antigravity', 'cobalt', 'amber'];
    const next = order[(order.indexOf(state.accent) + 1) % order.length];
    setAccent(next);
  }

  function goScreen(scr) {
    state.screen = scr;
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    document.getElementById('screen-' + scr).classList.add('active');
    document.querySelectorAll('.mockup-flow-btn').forEach(b => b.classList.toggle('active', b.dataset.scr === scr && (!b.dataset.chatmode || state.chatMode === b.dataset.chatmode)));
    if (scr === 'app') renderAllApp();
  }

  function openNewSessionFlow() {
    state.page = 'chat';
    state.chatMode = 'hero';
    goScreen('app');
  }

  function selectWelcomeMode(m) {
    state.welcomeSelection = m;
    document.querySelectorAll('.mode-option').forEach(el => el.classList.toggle('selected', el.dataset.mode === m));
    const labels = { local: 'Launch Local Workspace', host: 'Continue to Host Admin Setup', join: 'Continue to Server Login' };
    document.getElementById('welcomeContinueBtn').textContent = labels[m];
  }

  function continueFromWelcome() {
    if (state.welcomeSelection === 'local') {
      state.mode = 'local';
      state.user = { username: 'local', displayName: 'Local Workspace', role: 'Owner' };
      goScreen('app');
      showToast('Started in LOCAL mode (zero-setup SQLite WAL)');
    } else if (state.welcomeSelection === 'host') {
      goScreen('host-setup');
    } else {
      goScreen('login');
    }
  }

  function submitHostSetup(e) {
    e.preventDefault();
    const u = document.getElementById('hsUsername').value.trim() || 'admin';
    const d = document.getElementById('hsDisplay').value.trim() || 'Host Admin';
    const port = document.getElementById('hsPort').value.trim() || '8788';
    state.mode = 'host';
    state.user = { username: u, displayName: d, role: 'Admin' };
    state.users[0] = { id: 'u1', username: u, displayName: d, role: 'Admin', status: 'Online', lastSeen: 'Now' };
    goScreen('app');
    showToast(`HOST initialized on 0.0.0.0:${port} as ${u}`);
  }

  function submitJoinLogin(e) {
    e.preventDefault();
    const hostUrl = document.getElementById('loginHostUrl').value.trim() || 'https://192.168.1.42:8788';
    const u = document.getElementById('loginUsername').value.trim() || 'dito';
    state.mode = 'join';
    state.user = { username: u, displayName: u, role: 'Member', hostUrl };
    goScreen('app');
    showToast(`Connected to ${hostUrl} as ${u}`);
  }

  function renderHeader() {
    const modeLabel = state.mode === 'local' ? 'LOCAL' : state.mode === 'host' ? 'HOST · :8788' : 'JOIN · Remote';
    const dotCls = state.mode === 'local' ? 'ok' : state.mode === 'host' ? 'warn' : 'accent';
    const header = document.getElementById('appTitlebar');
    if (!header) return;
    header.innerHTML = `
      <div class="tb-group">
        <button class="icon-btn" title="Toggle Sidebar" onclick="VCORE.toggleSidebar()">${icon('sidebar')}</button>
        <div class="brand-lockup" style="padding:0 4px;">
          <img class="vcore-logo-img vcore-logo-dark" src="./assets/brand/logo-dark.png" alt="VCORE" />
          <img class="vcore-logo-img vcore-logo-light" src="./assets/brand/logo-light.png" alt="VCORE" />
        </div>
        <button class="tb-trigger bordered" onclick="VCORE.openSettings('network')">
          <span class="status-dot ${dotCls}"></span>
          <span>${modeLabel}</span>
          ${icon('chevronDown')}
        </button>
        <button class="tb-trigger" onclick="VCORE.openModal('workspaceModal')">
          ${icon('folder')}
          <span style="max-width:205px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(state.workspace)}</span>
          ${icon('chevronDown')}
        </button>
      </div>
      <button class="cmd-trigger" onclick="VCORE.openModal('cmdModal')">
        <span style="display:inline-flex;align-items:center;gap:6px;">${icon('search')} Search or command…</span>
        <span class="kbd">Ctrl K</span>
      </button>
      <div class="tb-group">
        <button class="tb-trigger ${state.previewOpen ? 'bordered' : ''}" onclick="VCORE.togglePreview()">${icon('columns')} Preview</button>
        <button class="tb-trigger" title="Cycle Color Scheme (Antigravity / Cobalt / Amber)" onclick="VCORE.toggleAccent()">${icon('palette')} ${state.accent === 'antigravity' ? 'Antigravity' : state.accent === 'cobalt' ? 'Cobalt' : 'Amber'}</button>
        <button class="icon-btn" title="Toggle Dark/Light Theme" onclick="VCORE.toggleTheme()">${icon(state.theme === 'dark' ? 'sun' : 'moon')}</button>
        <button class="icon-btn ${state.rightOpen ? 'active' : ''}" title="Toggle Context Rail" onclick="VCORE.toggleRightPanel()">${icon('panelRight')}</button>
        <div class="win-controls">
          <button class="win-btn" title="Minimize">${icon('minus')}</button>
          <button class="win-btn" title="Maximize">${icon('square')}</button>
          <button class="win-btn close" title="Close">${icon('close')}</button>
        </div>
      </div>
    `;
  }

  function renderSidebar() {
    const sb = document.getElementById('appSidebar');
    if (!sb) return;
    sb.classList.toggle('collapsed', !state.sidebarOpen);
    document.getElementById('split-sidebar')?.classList.toggle('hidden', !state.sidebarOpen);
    const navItems = [
      ['assistants', 'bot', 'Assistants'],
      ['teams', 'users', 'Teams'],
      ['skills', 'sparkles', 'Skills'],
      ['mcp', 'plug', 'MCP & Vault'],
      ['agents', 'server', 'Remote Agents'],
      ['files', 'folder', 'Files'],
      ['workflows', 'workflow', 'Workflows'],
      ['artifacts', 'box', 'Artifacts'],
      ['rooms', 'monitor', 'Office Rooms'],
      ['automation', 'clock', 'Channels']
    ];
    sb.innerHTML = `
      <div class="sb-header">
        <div class="sb-header-group">
          <button class="icon-btn ${state.page === 'automation' ? 'active' : ''}" title="Scheduled Tasks &amp; Channels" onclick="VCORE.openPage('automation')">${icon('calendarClock')}</button>
          <button class="icon-btn ${state.sidebarArchived ? 'active' : ''}" title="Archived Sessions" onclick="VCORE.toggleSidebarArchive()">${icon('archive')}</button>
        </div>
        <div class="sb-header-group">
          <button class="icon-btn ${state.sidebarSearchOpen ? 'active' : ''}" title="Search Sessions" onclick="VCORE.toggleSidebarSearch()">${icon('search')}</button>
          <button class="icon-btn" title="New Project Folder" onclick="VCORE.showToast('Created new project folder')">${icon('folderPlus')}</button>
          <button class="icon-btn" title="New Team / Direct Message" onclick="VCORE.openPage('teams')">${icon('userPlus')}</button>
          <button class="icon-btn" title="New Session" onclick="VCORE.newThread()">${icon('plus')}</button>
        </div>
      </div>
      <div class="sb-search-bar ${state.sidebarSearchOpen ? 'open' : ''}">
        <input class="input sm" id="sbSearchInput" style="width:100%;" placeholder="Filter sessions, teams, DMs…" oninput="VCORE.filterThreads(this.value)" />
      </div>
      ${state.invitePending ? `
        <div class="sb-invite">
          <div style="display:flex;justify-content:space-between;align-items:center;"><strong>Invite · Design Sync</strong><span class="badge warn">HOST</span></div>
          <span class="field-hint">Raka invited you to join via LAN</span>
          <div style="display:flex;gap:6px;">
            <button class="btn btn-primary xs" onclick="VCORE.resolveInvite(true)">Accept</button>
            <button class="btn btn-ghost xs" onclick="VCORE.resolveInvite(false)">Decline</button>
          </div>
        </div>
      ` : ''}
      <div class="sb-scroll" id="sbThreads">
        <div>
          <div class="sb-group-label"><span>Pinned</span></div>
          ${threadRow('Rust Server & SQLite WAL Port', 'ok')}
          ${threadRow('Dual Browser FramePacer Spec', 'accent')}
        </div>
        <div>
          <div class="sb-group-label"><span>Projects</span><span class="sb-row-meta">2</span></div>
          ${threadRow('vcore-agent / Tool Search', 'muted')}
          ${threadRow('Linux SSH / prod-api-01', 'muted')}
        </div>
        <div>
          <div class="sb-group-label"><span>Teams & Rooms</span></div>
          ${threadRow('# Engineering Team', 'ok', '4 AI')}
          ${threadRow('Office Lounge', 'warn', '3')}
        </div>
        <div>
          <div class="sb-group-label"><span>Direct Messages</span></div>
          ${threadRow('Dito Pratama', 'ok')}
        </div>
      </div>
      <div class="sb-nav">
        ${navItems.map(([id, ic, lbl]) => `
          <button class="sb-row ${state.page === id ? 'active' : ''}" onclick="VCORE.openPage('${id}')">
            ${icon(ic)}<span class="sb-row-text">${lbl}</span>
          </button>
        `).join('')}
      </div>
      <div class="room-audio-mini">
        <div style="display:flex;align-items:center;gap:7px;min-width:0;">
          ${icon('music')}
          <div style="min-width:0;">
            <div style="font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Room Audio · Lo-Fi</div>
            <div style="font-size:10.5px;color:var(--text-dim);">Synced · 01:42 / 03:18</div>
          </div>
        </div>
        <button class="icon-btn sm" onclick="VCORE.toggleRoomAudio()" title="Play/Pause Room Audio">${icon(state.audioPlaying ? 'pause' : 'play')}</button>
      </div>
      <div class="sb-footer">
        <button class="user-pill" onclick="VCORE.openSettings('profile')">
          <div class="avatar-circle">${esc(state.user.displayName.slice(0, 1).toUpperCase())}</div>
          <div style="min-width:0;flex:1;">
            <div style="font-size:12px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(state.user.displayName)}</div>
            <div style="font-size:11px;color:var(--text-dim);">${esc(state.mode.toUpperCase())} · ${esc(state.user.role)}</div>
          </div>
        </button>
        <button class="icon-btn ${state.page === 'settings' ? 'active' : ''}" title="Settings" onclick="VCORE.openSettings('providers')">${icon('settings')}</button>
      </div>
    `;
  }

  function threadRow(title, dot, meta = '') {
    const active = state.page === 'chat' && state.chatMode !== 'hero' && state.activeThread === title ? 'active' : '';
    return `<button class="sb-row ${active}" onclick="VCORE.selectThread('${esc(title)}')">
      <span class="status-dot ${dot}"></span>
      <span class="sb-row-text">${esc(title)}</span>
      ${meta ? `<span class="sb-row-meta">${esc(meta)}</span>` : ''}
    </button>`;
  }

  function renderMainPages() {
    document.querySelectorAll('.page-view').forEach(el => el.classList.remove('active'));
    const target = document.getElementById('page-' + state.page);
    if (target) target.classList.add('active');

    if (state.page === 'chat') renderChatSurface();
    if (state.page === 'settings') renderSettingsPage();
    if (state.page === 'assistants') renderAssistantsPage();
    if (state.page === 'teams') renderTeamsPage();
    if (state.page === 'files') renderFilesPage();
    if (state.page === 'skills') renderSkillsPage();
    if (state.page === 'mcp') renderMcpPage();
    if (state.page === 'agents') renderAgentsPage();
    if (state.page === 'workflows') renderWorkflowsPage();
    if (state.page === 'artifacts') renderArtifactsPage();
    if (state.page === 'rooms') renderRoomsPage();
    if (state.page === 'automation') renderAutomationPage();
  }

  function renderChatSurface() {
    const isHero = state.chatMode === 'hero';
    const isBoard = state.chatMode === 'team-board';
    const isTeam = state.activeThread.startsWith('#');
    document.getElementById('heroLauncher').classList.toggle('active', isHero);
    document.getElementById('chatBodyWrap').style.display = (!isHero && !isBoard) ? 'flex' : 'none';
    document.getElementById('teamBoard').classList.toggle('active', !isHero && isBoard);
    document.getElementById('planStrip').style.display = (!isHero && !isBoard) ? 'flex' : 'none';

    const topBtn = document.getElementById('teamBoardToggleBtn');
    if (topBtn) {
      topBtn.style.display = (!isHero && isTeam) ? 'inline-flex' : 'none';
      topBtn.classList.toggle('bordered', isBoard);
    }

    const a = ASSISTANTS.find(x => x.code === state.selectedAssistant) || ASSISTANTS[0];
    document.getElementById('chatTitle').textContent = isHero ? `New Session · ${a.name}` : state.activeThread;

    const topAv = document.getElementById('chatTopAvatar');
    if (topAv) {
      topAv.src = avatarUrl(a.code);
      topAv.alt = a.name;
    }

    if (isHero) renderHeroLauncher(a);
  }

  function renderHeroLauncher(a) {
    const q = state.assistantFilter.toLowerCase();
    const list = ASSISTANTS.filter(x => !q || x.name.toLowerCase().includes(q) || x.code.includes(q) || x.category.toLowerCase().includes(q));
    document.getElementById('heroSelectedArea').innerHTML = `
      <img class="assistant-avatar-img lg" src="${avatarUrl(a.code)}" alt="${esc(a.name)}" />
      <div style="flex:1;min-width:0;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="hero-title">${esc(a.name)}</span>
          <span class="badge accent">${esc(a.category)}</span>
          <span class="badge mono">@${esc(a.code)}</span>
        </div>
        <div class="hero-desc">${esc(a.desc)}</div>
      </div>
    `;
    document.getElementById('heroPrompts').innerHTML = a.prompts.map(p => `
      <button class="hero-prompt-btn" onclick="VCORE.launchHeroPrompt('${esc(p)}')">${esc(p)}</button>
    `).join('');
    document.getElementById('heroAssistantStrip').innerHTML = list.map(item => `
      <button class="assistant-chip ${item.code === a.code ? 'selected' : ''}" onclick="VCORE.pickAssistant('${item.code}')">
        <img class="assistant-avatar-img sm" src="${avatarUrl(item.code)}" alt="${esc(item.name)}" />
        <div style="min-width:0;flex:1;">
          <div class="assistant-chip-name">${esc(item.name)}</div>
          <div style="font-size:10.5px;color:var(--text-dim);">${esc(item.category)}</div>
        </div>
      </button>
    `).join('');
  }

  function renderSettingsPage() {
    const nav = [
      ['profile', 'My Profile & Presence'],
      ['general', 'General & Appearance'],
      ['providers', 'AI Providers & Backends'],
      ['users', 'Users, Groups & Invites'],
      ['network', 'Mode, Network & Hosting'],
      ['tools', 'Managed Tools & Runtimes'],
      ['maintenance', 'Storage & Maintenance']
    ];
    let body = '';
    if (state.settingsTab === 'profile') {
      body = `
        <div class="settings-page-head">
          <div><div class="settings-h1">My Profile &amp; Presence</div><div class="settings-sub">Personal identity, Discord-style status, office pixel avatar, and personal API tokens.</div></div>
          <button class="btn btn-primary" onclick="VCORE.saveProfile()">Save Profile</button>
        </div>
        <div class="settings-section">
          <div class="settings-h2">Identity &amp; Office Sprite</div>
          <div class="row-list">
            <div class="setting-row">
              <div style="display:flex;align-items:center;gap:14px;">
                <div class="pixel-preview-stage" style="width:72px;height:72px;">
                  <canvas id="profilePixelCanvas" width="16" height="16" style="width:56px;height:56px;image-rendering:pixelated;"></canvas>
                </div>
                <div class="setting-row-info">
                  <div class="setting-row-title">${esc(state.user.displayName)} <span class="badge mono">@${esc(state.user.username)}</span></div>
                  <div class="setting-row-desc">Office pixel sprite: ${esc(state.avatarDraft.name)} · Equipped for Virtual Office Rooms</div>
                </div>
              </div>
              <div class="setting-row-actions">
                <button class="btn btn-secondary sm" onclick="VCORE.openRoomsTab('avatar-studio')">Avatar Generator</button>
                <button class="btn btn-ghost sm" onclick="VCORE.showToast('Uploaded profile photo')">Upload Photo</button>
              </div>
            </div>
            <div class="setting-row" style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
              <div class="field"><label class="field-label">Display Name</label><input class="input" id="profDisplay" value="${esc(state.user.displayName)}" /></div>
              <div class="field"><label class="field-label">Nickname</label><input class="input" id="profNick" value="${esc(state.user.nickname || '')}" placeholder="Short handle in rooms" /></div>
              <div class="field" style="grid-column:1/-1;"><label class="field-label">Bio</label><input class="input" id="profBio" value="${esc(state.user.bio || '')}" placeholder="Role or current focus…" /></div>
            </div>
          </div>
        </div>
        <div class="settings-section">
          <div class="settings-h2">Presence &amp; Custom Status</div>
          <div class="row-list">
            <div class="setting-row">
              <div class="setting-row-info"><div class="setting-row-title">Presence Status</div><div class="setting-row-desc">Visible to teammates in HOST / JOIN rooms and direct messages.</div></div>
              <div class="segmented">
                ${['online', 'idle', 'dnd', 'invisible'].map(p => `<button class="seg-item ${state.user.presence === p ? 'active' : ''}" onclick="VCORE.setPresence('${p}')">${p.toUpperCase()}</button>`).join('')}
              </div>
            </div>
            <div class="setting-row">
              <div class="field" style="flex:1;"><label class="field-label">Custom Status Message</label><input class="input" id="profStatusMsg" value="${esc(state.user.statusMsg || '')}" placeholder="What are you working on?" /></div>
              <select class="select sm" style="margin-top:18px;" onchange="VCORE.state.user.statusExpiry=this.value"><option>Clear in 1h</option><option selected>Clear in 4h</option><option>Clear today</option><option>Don't clear</option></select>
            </div>
          </div>
        </div>
        <div class="settings-section">
          <div class="settings-h2">Git Credentials &amp; Personal API Tokens</div>
          <div class="row-list">
            <div class="setting-row"><div class="setting-row-info"><div class="setting-row-title">Git HTTPS PAT / GitHub OAuth</div><div class="setting-row-desc">Encrypted in OS Keyring for Source Control push/pull &amp; remote agent git binding.</div></div><button class="btn btn-secondary sm" onclick="VCORE.showToast('GitHub OAuth device flow ready')">Connect GitHub</button></div>
            <div class="setting-row"><div class="setting-row-info"><div class="setting-row-title">Personal API Tokens (api_tokens)</div><div class="setting-row-desc">Bearer tokens for CLI scripts and local automation hooks.</div></div><button class="btn btn-secondary sm" onclick="VCORE.showToast('Generated token vc_live_8a9f…')">New Token</button></div>
          </div>
        </div>
      `;
    } else if (state.settingsTab === 'general') {
      body = `
        <div class="settings-page-head">
          <div><div class="settings-h1">General & Appearance</div><div class="settings-sub">Desktop shell preferences, accent comparison, and signed updates.</div></div>
        </div>
        <div class="settings-section">
          <div class="settings-h2">Appearance</div>
          <div class="row-list">
            <div class="setting-row">
              <div class="setting-row-info"><div class="setting-row-title">Color Scheme</div><div class="setting-row-desc">Switch live between Antigravity (default), Cobalt Blue, and OpenChamber Amber.</div></div>
              <div class="segmented">
                <button class="seg-item ${state.accent === 'antigravity' ? 'active' : ''}" onclick="VCORE.setAccent('antigravity')">Antigravity</button>
                <button class="seg-item ${state.accent === 'cobalt' ? 'active' : ''}" onclick="VCORE.setAccent('cobalt')">Cobalt</button>
                <button class="seg-item ${state.accent === 'amber' ? 'active' : ''}" onclick="VCORE.setAccent('amber')">Amber</button>
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-row-info"><div class="setting-row-title">Theme Variant</div><div class="setting-row-desc">Dark canvas or light paper surface.</div></div>
              <div class="segmented">
                <button class="seg-item ${state.theme === 'dark' ? 'active' : ''}" onclick="if(VCORE.state.theme!=='dark')VCORE.toggleTheme()">Dark</button>
                <button class="seg-item ${state.theme === 'light' ? 'active' : ''}" onclick="if(VCORE.state.theme!=='light')VCORE.toggleTheme()">Light</button>
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-row-info"><div class="setting-row-title">Native Desktop Notifications</div><div class="setting-row-desc">Notify on mentions, invites, and finished runs.</div></div>
              <button class="switch ${state.switches.desktopNotify ? 'on' : ''}" onclick="VCORE.toggleSwitch('desktopNotify')"></button>
            </div>
            <div class="setting-row">
              <div class="setting-row-info"><div class="setting-row-title">Automatic Signed Updates</div><div class="setting-row-desc">Ed25519 verified releases (+ LAN Host mirror for JOIN clients).</div></div>
              <div class="setting-row-actions">
                <span class="badge ok">v0.1.0 · Latest</span>
                <button class="btn btn-secondary sm" onclick="VCORE.showToast('Checked release feed: up to date')">Check Now</button>
              </div>
            </div>
          </div>
        </div>
      `;
    } else if (state.settingsTab === 'providers') {
      body = `
        <div class="settings-page-head">
          <div><div class="settings-h1">AI Providers & Backends</div><div class="settings-sub">Configure LLM endpoints, thinking profiles, fallback chains, and orchestrator roles.</div></div>
          <button class="btn btn-primary" onclick="VCORE.openModal('addProviderModal')">${icon('plus')} Add Provider</button>
        </div>
        <div class="settings-section">
          <div class="settings-h2">Configured Backends (${state.providers.length})</div>
          <div class="row-list">
            ${state.providers.map(p => `
              <div class="setting-row">
                <div class="setting-row-info">
                  <div class="setting-row-title">
                    <span class="status-dot ${p.status === 'active' ? 'ok' : 'muted'}"></span>
                    <span>${esc(p.name)}</span>
                    ${p.isDefault ? '<span class="badge accent">Default</span>' : ''}
                    <span class="badge">${esc(p.type)}</span>
                  </div>
                  <div class="setting-row-desc mono">${esc(p.model)} · profile: ${esc(p.profile)} · ${p.caps.join(', ')}</div>
                </div>
                <div class="setting-row-actions">
                  <button class="btn btn-secondary sm" onclick="VCORE.showToast('Connection verified: ${esc(p.name)} (142ms)')">Test</button>
                  <button class="btn btn-ghost sm" onclick="VCORE.setDefaultProvider('${p.id}')">${p.isDefault ? 'Default' : 'Set Default'}</button>
                </div>
              </div>
            `).join('')}
          </div>
        </div>
        <div class="settings-section">
          <div class="settings-h2">Multi-Model Orchestrator</div>
          <div class="row-list">
            <div class="setting-row">
              <div class="setting-row-info"><div class="setting-row-title">Role Mapping (Coordinator / Research / Coder / Browser / Verifier)</div><div class="setting-row-desc">Route subagent roles to specialized backends with maxParallelSubagents = 4.</div></div>
              <button class="btn btn-secondary sm" onclick="VCORE.showToast('Orchestrator config saved')">Configure</button>
            </div>
          </div>
        </div>
      `;
    } else if (state.settingsTab === 'users') {
      body = `
        <div class="settings-page-head">
          <div><div class="settings-h1">Users, Groups & Invitations</div><div class="settings-sub">Manage HOST multi-user accounts, copyable 7-day invite links, and active sessions.</div></div>
          <div style="display:flex;gap:8px;">
            <button class="btn btn-secondary" onclick="VCORE.openModal('createInviteModal')">${icon('copy')} Invite Link</button>
            <button class="btn btn-primary" onclick="VCORE.openModal('addUserModal')">${icon('plus')} Add User</button>
          </div>
        </div>
        ${state.mode === 'local' ? `<div class="surface-card"><div class="surface-card-head"><span>LOCAL Mode Active</span><span class="badge">Single User</span></div><div class="field-hint">Switch to HOST mode under Mode & Network to let teammates sign in via LAN, hostname, public IP, or domain.</div></div>` : ''}
        <div class="settings-section">
          <div class="settings-h2">Accounts (${state.users.length})</div>
          <table class="data-table">
            <thead><tr><th>User</th><th>Role</th><th>Presence</th><th>Actions</th></tr></thead>
            <tbody>
              ${state.users.map(u => `
                <tr>
                  <td><div style="font-weight:500;">${esc(u.displayName)}</div><div class="field-hint mono">@${esc(u.username)}</div></td>
                  <td><span class="badge ${u.role === 'Admin' ? 'accent' : ''}">${esc(u.role)}</span></td>
                  <td><span class="status-dot ${u.status === 'Online' ? 'ok' : 'muted'}"></span> ${esc(u.lastSeen)}</td>
                  <td>
                    <button class="btn btn-ghost sm" onclick="VCORE.showToast('Password reset token copied for @${esc(u.username)}')">Reset Password</button>
                    ${u.role !== 'Admin' ? `<button class="btn btn-ghost sm" style="color:var(--error);" onclick="VCORE.revokeUser('${u.id}')">Revoke</button>` : ''}
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
        <div class="settings-section">
          <div class="settings-h2">Active 7-Day Invite Links (${state.invites.length})</div>
          <div class="row-list">
            ${state.invites.map(inv => `
              <div class="setting-row">
                <div class="setting-row-info">
                  <div class="setting-row-title">${esc(inv.target)} <span class="badge">${esc(inv.kind)}</span></div>
                  <div class="setting-row-desc mono">${esc(inv.link)} · expires ${esc(inv.expires)}</div>
                </div>
                <button class="btn btn-secondary sm" onclick="VCORE.showToast('Copied invite URL to clipboard')">${icon('copy')} Copy</button>
              </div>
            `).join('')}
          </div>
        </div>
      `;
    } else if (state.settingsTab === 'network') {
      body = `
        <div class="settings-page-head">
          <div><div class="settings-h1">Mode, Network & Hosting</div><div class="settings-sub">Switch between LOCAL solo use, HOST multi-user server, or JOIN client.</div></div>
        </div>
        <div class="mode-grid">
          ${modeCard('local', 'LOCAL', 'Single-user zero-setup', 'Binds 127.0.0.1. No login screen, full local PTY & native WebView2.')}
          ${modeCard('host', 'HOST', 'Multi-user server + UI', 'Binds 0.0.0.0:8788. LAN, hostname, public IP or domain with guest sandboxing.')}
          ${modeCard('join', 'JOIN', 'Connect to remote Host', 'Sign in to an external HOST and optionally expose your local folder as an agent.')}
        </div>
        <div class="settings-section">
          <div class="settings-h2">HOST Listener & TLS</div>
          <div class="row-list">
            <div class="setting-row"><div class="setting-row-info"><div class="setting-row-title">Bind Address & Port</div><div class="setting-row-desc mono">LAN: https://192.168.1.42:8788 · Hostname: workstation.local:8788</div></div><input class="input sm mono" style="width:90px;" value="8788" /></div>
            <div class="setting-row"><div class="setting-row-info"><div class="setting-row-title">mDNS LAN Discovery</div><div class="setting-row-desc">Broadcast _vcore-cowork._tcp.local automatically on LAN.</div></div><button class="switch ${state.switches.mdns ? 'on' : ''}" onclick="VCORE.toggleSwitch('mdns')"></button></div>
            <div class="setting-row"><div class="setting-row-info"><div class="setting-row-title">TLS Mode</div><div class="setting-row-desc">Auto self-signed, custom PEM, or Reverse Proxy headers.</div></div><select class="select sm"><option>Auto Self-Signed (LAN)</option><option>Custom PEM Certificate</option><option>Reverse Proxy (Caddy / Cloudflare)</option></select></div>
            <div class="setting-row"><div class="setting-row-info"><div class="setting-row-title">WebRTC SFU Media Range</div><div class="setting-row-desc mono">UDP 41000–41200 · Voice Chat, Screen Share & Remote Browser RTC</div></div><span class="badge ok">Ports Open</span></div>
          </div>
        </div>
      `;
    } else if (state.settingsTab === 'tools') {
      body = `
        <div class="settings-page-head">
          <div><div class="settings-h1">Managed Tools & Runtimes</div><div class="settings-sub">Core binary runs zero-setup; optional binaries auto-detect or download in one click.</div></div>
        </div>
        <div class="row-list">
          ${toolStatusRow('Embedded SQLite (WAL) & Ripgrep', 'Built into Rust binary — zero external database or search install.', 'Built-in', true)}
          ${toolStatusRow('Git CLI', 'Detected at C:\\Program Files\\Git\\cmd\\git.exe (2.56.1)', 'Ready', true)}
          ${toolStatusRow('FFmpeg & FFprobe', 'Required for Voice/Browser WebRTC VP8 relay and Motion rendering.', 'Install (28 MB)', false)}
          ${toolStatusRow('OfficeCLI', 'Granular .docx / .pptx / .xlsx automation (falls back to built-in JS engine).', 'Install (14 MB)', false)}
          ${toolStatusRow('Headless Chromium / Patchright', 'Only needed for headless/stealth agent automation or Motion export.', 'Install (126 MB)', false)}
          ${toolStatusRow('ACP Agent Runtime (agy)', 'Detected %LOCALAPPDATA%\\agy\\bin\\agy.exe (ACP v1 sandbox).', 'Ready', true)}
        </div>
      `;
    } else {
      body = `
        <div class="settings-page-head">
          <div><div class="settings-h1">Storage & Maintenance</div><div class="settings-sub">Inspect embedded SQLite database size, workspace footprints, and run cleanup sweeps.</div></div>
          <button class="btn btn-secondary" onclick="VCORE.showToast('Scanned 0 orphan workspaces, 0 zombie sessions')">Run Scan</button>
        </div>
        <div class="row-list">
          <div class="setting-row"><div class="setting-row-info"><div class="setting-row-title">SQLite Database (cowork.db)</div><div class="setting-row-desc">WAL mode · 53 tables · 14.2 MB on disk</div></div><button class="btn btn-secondary sm" onclick="VCORE.showToast('VACUUM completed')">Optimize</button></div>
          <div class="setting-row"><div class="setting-row-info"><div class="setting-row-title">Encrypted Browser States</div><div class="setting-row-desc">Per-thread AES-256-GCM cookie jars (30d retention)</div></div><button class="btn btn-ghost sm" onclick="VCORE.showToast('Purged expired cookie jars')">Prune</button></div>
          <div class="setting-row"><div class="setting-row-info"><div class="setting-row-title">ACP & Temp Caches</div><div class="setting-row-desc">cowork-acp-* directories older than 24h</div></div><button class="btn btn-ghost sm" onclick="VCORE.showToast('Cleaned 0 stale ACP directories')">Clean</button></div>
        </div>
      `;
    }

    document.getElementById('page-settings').innerHTML = `
      <div class="settings-layout">
        <aside class="settings-nav">
          <div class="settings-nav-title">Application Setup</div>
          ${nav.map(([id, label]) => `
            <button class="sb-row ${state.settingsTab === id ? 'active' : ''}" onclick="VCORE.openSettings('${id}')">${esc(label)}</button>
          `).join('')}
          <div style="flex:1"></div>
          <button class="sb-row" onclick="VCORE.openPage('chat')">${icon('arrowLeft')} Back to Workspace</button>
        </aside>
        <div class="settings-scroll"><div class="settings-col">${body}</div></div>
      </div>
    `;
    if (state.settingsTab === 'profile') drawPixelAvatar('profilePixelCanvas', state.avatarDraft);
  }

  function modeCard(id, title, sub, desc) {
    const sel = state.mode === id ? 'selected' : '';
    return `<button class="mode-option ${sel}" onclick="VCORE.setMode('${id}')">
      <div class="mode-option-title"><span>${title}</span><span class="status-dot ${id === 'local' ? 'ok' : id === 'host' ? 'warn' : 'accent'}"></span></div>
      <div style="font-size:12px;font-weight:500;">${sub}</div>
      <div class="mode-option-desc">${desc}</div>
    </button>`;
  }

  function toolStatusRow(name, desc, actionLabel, ready) {
    return `<div class="setting-row">
      <div class="setting-row-info"><div class="setting-row-title">${esc(name)}</div><div class="setting-row-desc">${esc(desc)}</div></div>
      <div class="setting-row-actions">
        ${ready ? `<span class="badge ok">${esc(actionLabel)}</span>` : `<button class="btn btn-secondary sm" onclick="VCORE.showToast('Downloading ${esc(name)} into app bin/…')">${esc(actionLabel)}</button>`}
      </div>
    </div>`;
  }

  function renderAssistantsPage() {
    document.getElementById('page-assistants').innerHTML = `
      <div class="subpage-scroll"><div class="subpage-col">
        <div class="settings-page-head">
          <div><div class="settings-h1">Assistants (${ASSISTANTS.length} Built-in)</div><div class="settings-sub">All official VCORE Cowork personas with real avatars, tool policies, and default skills.</div></div>
          <button class="btn btn-primary" onclick="VCORE.showToast('Opened Custom Assistant Editor')">${icon('plus')} New Assistant</button>
        </div>
        <div class="assistant-grid-cards">
          ${ASSISTANTS.map(a => `
            <div class="assistant-card">
              <div style="display:flex;align-items:center;gap:10px;">
                <img class="assistant-avatar-img md" src="${avatarUrl(a.code)}" alt="${esc(a.name)}" />
                <div style="min-width:0;flex:1;">
                  <div style="font-weight:600;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(a.name)}</div>
                  <div class="field-hint mono">@${esc(a.code)} · ${esc(a.category)}</div>
                </div>
              </div>
              <div class="field-hint" style="flex:1;">${esc(a.desc)}</div>
              <div style="display:flex;gap:6px;justify-content:flex-end;">
                <button class="btn btn-ghost sm" onclick="VCORE.showToast('Duplicated ${esc(a.code)}')">Duplicate</button>
                <button class="btn btn-secondary sm" onclick="VCORE.startSessionWith('${a.code}')">New Session</button>
              </div>
            </div>
          `).join('')}
        </div>
      </div></div>
    `;
  }

  function renderTeamsPage() {
    document.getElementById('page-teams').innerHTML = `
      <div class="subpage-scroll"><div class="subpage-col">
        <div class="settings-page-head">
          <div><div class="settings-h1">Teams</div><div class="settings-sub">Multi-human + multi-assistant channels with Team Leader delegation, shared workspaces, and synced TEAM rooms.</div></div>
          <button class="btn btn-primary" onclick="VCORE.showToast('Opened Create Team Modal')">${icon('plus')} New Team</button>
        </div>
        <div class="row-list">
          <div class="setting-row">
            <div class="setting-row-info">
              <div class="setting-row-title"># Engineering Team <span class="badge accent">Leader: @coder</span></div>
              <div class="setting-row-desc">3 humans (admin, dito, raka) · 4 AI members (@coder, @vcore-ai, @beautiful-mermaid, @planning-with-files)</div>
            </div>
            <div class="setting-row-actions">
              <button class="btn btn-secondary sm" onclick="VCORE.openTeamBoard()">Activity Board</button>
              <button class="btn btn-primary sm" onclick="VCORE.selectThread('# Engineering Team')">Open Channel</button>
            </div>
          </div>
        </div>
      </div></div>
    `;
  }

  function renderFilesPage() {
    document.getElementById('page-files').innerHTML = `
      <div class="subpage-scroll"><div class="subpage-col">
        <div class="settings-page-head">
          <div><div class="settings-h1">Workspace Files</div><div class="settings-sub">Cross-thread workspace directory inventory across Local, Team, and Remote Agent folders.</div></div>
        </div>
        <table class="data-table">
          <thead><tr><th>Workspace</th><th>Kind</th><th>Threads</th><th>Status</th></tr></thead>
          <tbody>
            <tr><td class="mono">C:\\Projects\\VCORE DESKTOP</td><td><span class="badge ok">Local</span></td><td>3 threads</td><td>Mounted (PTY + Watcher)</td></tr>
            <tr><td class="mono">remote://prod-api-01/srv/app</td><td><span class="badge info">Linux SSH</span></td><td>1 thread</td><td>Tunnel Active</td></tr>
            <tr><td class="mono">remote://studio-win11/D:/Work</td><td><span class="badge">Desktop EXE</span></td><td>1 thread</td><td>LAN HTTPS Ready</td></tr>
          </tbody>
        </table>
      </div></div>
    `;
  }

  function renderSkillsPage() {
    const skills = [
      ['python-sandbox', 'Auto-Injected', 'AppContainer isolated Python execution'],
      ['skill-creator', 'Auto-Injected', 'Authoring SKILL.md instruction packs & /skill commands'],
      ['officecli-docx / pptx / xlsx', 'Built-in', 'Structured Office documents via OfficeCLI'],
      ['hyperframes', 'Built-in', 'HTML composition to MP4/WebM motion render'],
      ['playwright', 'Built-in', 'Browser automation & screenshot verification']
    ];
    document.getElementById('page-skills').innerHTML = `
      <div class="subpage-scroll"><div class="subpage-col">
        <div class="settings-page-head">
          <div><div class="settings-h1">Skills</div><div class="settings-sub">39 built-in skills (ERP report skills omitted) + custom SKILL.md packs mounted to .skills/.</div></div>
          <button class="btn btn-primary" onclick="VCORE.showToast('Created new skill pack')">${icon('plus')} New Skill</button>
        </div>
        <div class="row-list">
          ${skills.map(([n, k, d]) => `
            <div class="setting-row">
              <div class="setting-row-info"><div class="setting-row-title mono">${esc(n)} <span class="badge ${k === 'Auto-Injected' ? 'accent' : ''}">${k}</span></div><div class="setting-row-desc">${esc(d)}</div></div>
              <button class="switch on" onclick="this.classList.toggle('on')"></button>
            </div>
          `).join('')}
        </div>
      </div></div>
    `;
  }

  function renderMcpPage() {
    const mcps = [
      ['GitHub Official MCP', './assets/mcp-icons/github.svg', 'Streamable HTTP · OAuth2', 'https://api.githubcopilot.com/mcp/'],
      ['Linear', './assets/mcp-icons/linear.svg', 'HTTP · RFC 9728', 'https://mcp.linear.app/mcp'],
      ['Notion', './assets/mcp-icons/notion.svg', 'HTTP · OAuth2 PKCE', 'https://mcp.notion.com/mcp'],
      ['Figma', './assets/mcp-icons/figma.svg', 'HTTP · Code Connect', 'https://mcp.figma.com/mcp'],
      ['Supabase', './assets/mcp-icons/supabase.svg', 'HTTP · Postgres & Auth', 'https://mcp.supabase.com/mcp'],
      ['Cloudflare', './assets/mcp-icons/cloudflare.svg', 'HTTP · Workers & KV', 'https://mcp.cloudflare.com/mcp']
    ];
    document.getElementById('page-mcp').innerHTML = `
      <div class="subpage-scroll"><div class="subpage-col">
        <div class="settings-page-head">
          <div><div class="settings-h1">MCP Servers & Credentials Vault</div><div class="settings-sub">150+ official MCP templates (OAuth2/PKCE, HTTP, SSE, stdio) and encrypted {cred.*} secrets.</div></div>
          <div style="display:flex;gap:8px;">
            <button class="btn btn-secondary" onclick="VCORE.openModal('addCredModal')">${icon('key')} Add Credential</button>
            <button class="btn btn-primary" onclick="VCORE.showToast('Browse 150+ official MCP templates')">${icon('plus')} Add MCP Server</button>
          </div>
        </div>
        <div class="settings-section">
          <div class="settings-h2">MCP Catalog & Connections</div>
          <div class="row-list">
            ${mcps.map(([name, img, meta, url]) => `
              <div class="setting-row">
                <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;">
                  <img class="mcp-icon-img" src="${img}" alt="${esc(name)}" />
                  <div class="setting-row-info">
                    <div class="setting-row-title">${esc(name)} <span class="badge">${esc(meta)}</span></div>
                    <div class="setting-row-desc mono">${esc(url)}</div>
                  </div>
                </div>
                <button class="switch on" onclick="this.classList.toggle('on')"></button>
              </div>
            `).join('')}
          </div>
        </div>
        <div class="settings-section">
          <div class="settings-h2">Per-User Credentials Vault ({cred.&lt;code&gt;.&lt;field&gt;})</div>
          <div class="row-list">
            ${state.credentials.map(c => `
              <div class="setting-row">
                <div class="setting-row-info"><div class="setting-row-title mono">{cred.${esc(c.code)}.*}</div><div class="setting-row-desc">Pinned hosts: ${esc(c.hosts)} · Fields: ${esc(c.fields)}</div></div>
                <span class="badge ok">AES-256-GCM</span>
              </div>
            `).join('')}
          </div>
        </div>
      </div></div>
    `;
  }

  function renderAgentsPage() {
    document.getElementById('page-agents').innerHTML = `
      <div class="subpage-scroll"><div class="subpage-col">
        <div class="settings-page-head">
          <div><div class="settings-h1">Remote Agents (Desktop EXE & Linux SSH)</div><div class="settings-sub">100% wire compatibility with vcore-workspace.exe and vcore-agent Linux SSH bundles, including their remote browsers.</div></div>
          <button class="btn btn-primary" onclick="VCORE.openModal('addAgentModal')">${icon('plus')} Pair Agent</button>
        </div>
        <div class="row-list">
          ${state.agents.map(a => `
            <div class="setting-row">
              <div class="setting-row-info">
                <div class="setting-row-title"><span class="status-dot ok"></span> ${esc(a.name)} <span class="badge">${esc(a.kind)}</span> <span class="badge">${esc(a.version)}</span></div>
                <div class="setting-row-desc mono">${esc(a.target)} · Browser: ${esc(a.browser)}</div>
              </div>
              <div class="setting-row-actions">
                <button class="btn btn-secondary sm" onclick="VCORE.openPage('chat');VCORE.switchRightTab('browser');VCORE.setBrowserLane('agent')">Open Browser</button>
                <button class="btn btn-ghost sm" onclick="VCORE.showToast('Health OK (12ms)')">Probe</button>
              </div>
            </div>
          `).join('')}
        </div>
      </div></div>
    `;
  }

  function renderWorkflowsPage() {
    document.getElementById('page-workflows').innerHTML = `
      <div class="subpage-scroll"><div class="subpage-col">
        <div class="settings-page-head">
          <div><div class="settings-h1">Visual Workflows</div><div class="settings-sub">DAG automation with versioning, dry-run allowlists, durable KV state, and live run traces.</div></div>
          <button class="btn btn-primary" onclick="VCORE.showToast('Dry-run completed (3 nodes OK)')">Dry-Run Graph</button>
        </div>
        <div class="dag-stage">
          <div class="dag-node"><span class="badge">Cron · 08:00</span><strong style="font-size:13px;">Daily Trigger</strong><span class="field-hint">Mon–Fri</span></div>
          <div class="dag-edge">→</div>
          <div class="dag-node"><span class="badge info">Playwright</span><strong style="font-size:13px;">Check Staging</strong><span class="field-hint">Linux Agent Browser</span></div>
          <div class="dag-edge">→</div>
          <div class="dag-node"><span class="badge accent">AI Summarize</span><strong style="font-size:13px;">Post Digest</strong><span class="field-hint">Channel: #eng</span></div>
        </div>
      </div></div>
    `;
  }

  function renderArtifactsPage() {
    document.getElementById('page-artifacts').innerHTML = `
      <div class="subpage-scroll"><div class="subpage-col">
        <div class="settings-page-head">
          <div><div class="settings-h1">Artifacts</div><div class="settings-sub">Workspace HTML & Node mini-apps with dev/live runtime slots, SQLite data_entry, and /a/ aliases.</div></div>
          <button class="btn btn-primary" onclick="VCORE.showToast('Created artifact slot')">${icon('plus')} New Artifact</button>
        </div>
        <div class="row-list">
          <div class="setting-row"><div class="setting-row-info"><div class="setting-row-title">Invoice Tracker <span class="badge ok">LIVE · /a/invoices</span></div><div class="setting-row-desc mono">kind: node · port 44120 · SQLite RW enabled</div></div><button class="btn btn-secondary sm" onclick="VCORE.showToast('Opened /a/invoices in Native Browser')">Open</button></div>
          <div class="setting-row"><div class="setting-row-info"><div class="setting-row-title">Release Notes Builder <span class="badge">DEV · Running</span></div><div class="setting-row-desc mono">kind: html · autoreload active</div></div><button class="btn btn-secondary sm" onclick="VCORE.showToast('Promoted dev -> live release')">Release</button></div>
        </div>
      </div></div>
    `;
  }

  function drawPixelAvatar(canvasId, d) {
    const cv = document.getElementById(canvasId);
    if (!cv) return;
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, 16, 16);
    const px = (x, y, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(x, y, w, h); };
    // Shadow
    px(4, 14, 8, 1, 'rgba(0,0,0,0.35)');
    // Legs
    px(5, 11, 2, 3, '#1e2026');
    px(9, 11, 2, 3, '#1e2026');
    // Body / Outfit
    px(4, 7, 8, 4, d.outfit);
    px(3, 8, 1, 3, d.outfit);
    px(12, 8, 1, 3, d.outfit);
    // Head / Skin
    px(5, 3, 6, 4, d.skin);
    // Hair
    px(4, 2, 8, 2, d.hair);
    px(4, 3, 1, 2, d.hair);
    px(11, 3, 1, 2, d.hair);
    // Eyes
    if (d.facing !== 'back') {
      const shift = d.facing === 'left' ? -1 : d.facing === 'right' ? 1 : 0;
      px(6 + shift, 5, 1, 1, '#111');
      px(9 + shift, 5, 1, 1, '#111');
    }
    // Accessories
    if (d.accessory === 'glasses') {
      px(5, 5, 6, 1, 'rgba(235,235,240,0.75)');
    } else if (d.accessory === 'headphones') {
      px(4, 2, 8, 1, '#d0d3da');
      px(3, 4, 1, 2, '#d0d3da');
      px(12, 4, 1, 2, '#d0d3da');
    } else if (d.accessory === 'cap') {
      px(4, 1, 8, 2, '#4a4e57');
      px(4, 3, 9, 1, '#686d78');
    }
  }

  function renderRoomsPage() {
    const tab = state.roomsTab;
    let content = '';
    if (tab === 'rooms') {
      content = `
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button class="btn btn-secondary sm" onclick="VCORE.showToast('Connected to Voice SFU')">${icon('mic')} Join Voice</button>
          <button class="btn btn-secondary sm" onclick="VCORE.showToast('Started VP8 Simulcast Screen Share')">${icon('monitor')} Share Screen</button>
          <button class="btn btn-primary sm" onclick="VCORE.showToast('Entered 24-seat Cinema mode')">Cinema</button>
        </div>
        <div class="office-stage">
          <div class="office-seat" style="left:28px;top:30px;"><span class="status-dot ok"></span><div><strong>Dito</strong><div class="field-hint">Speaking</div></div></div>
          <div class="office-seat" style="left:195px;top:46px;"><img class="assistant-avatar-img sm" src="${avatarUrl('coder')}" alt="Coder" /><div><strong>@coder</strong><div class="field-hint">Desk 2 · Active</div></div></div>
          <div class="office-seat" style="left:365px;top:30px;"><span class="status-dot warn"></span><div><strong>Raka</strong><div class="field-hint">Idle</div></div></div>
          <div class="office-seat" style="right:28px;bottom:24px;"><span class="status-dot accent"></span><div><strong>Retro Arcade</strong><div class="field-hint">EmulatorJS · 60fps WebRTC · 2/8 ports</div></div></div>
        </div>
        <div class="row-list">
          <div class="setting-row"><div class="setting-row-info"><div class="setting-row-title">Engineering Team Room <span class="badge">TEAM · 4 seated</span></div><div class="setting-row-desc">Private @assistant echoes stay visible only to the caller.</div></div><button class="btn btn-secondary sm" onclick="VCORE.openPage('chat')">Open Chat</button></div>
          <div class="setting-row"><div class="setting-row-info"><div class="setting-row-title">Office Lounge <span class="badge">Room Audio · Lo-Fi</span></div><div class="setting-row-desc">Owner DJs synced playlist or broadcasts PC system audio.</div></div><button class="btn btn-secondary sm" onclick="VCORE.showToast('Tuned into Room Audio')">Listen</button></div>
        </div>
      `;
    } else if (tab === 'working-areas') {
      const a = state.areaDraft;
      const tools = [
        ['desk', 'Desk Slot'],
        ['meeting', 'Meeting Table'],
        ['sofa', 'Sofa'],
        ['plant', 'Plant'],
        ['whiteboard', 'Whiteboard'],
        ['cinema', 'Cinema'],
        ['arcade', 'Arcade'],
        ['', 'Eraser']
      ];
      let slotCounter = 0;
      content = `
        <div class="area-editor-wrap">
          <div style="display:flex;flex-direction:column;gap:12px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <div style="display:flex;gap:4px;flex-wrap:wrap;">
                ${tools.map(([id, lbl]) => `<button class="btn ${a.tool === id ? 'btn-primary' : 'btn-secondary'} xs" onclick="VCORE.setAreaTool('${id}')">${lbl}</button>`).join('')}
              </div>
              <button class="btn btn-primary sm" onclick="VCORE.showToast('Saved working area template: ${esc(a.name)}')">Save Area</button>
            </div>
            <div class="area-grid">
              ${a.cells.map((cell, idx) => {
                const isDesk = cell === 'desk';
                const num = isDesk ? ++slotCounter : '';
                const label = cell ? (isDesk ? `Slot #${num}` : cell) : '·';
                return `<button class="area-cell ${cell ? 'filled' : ''} ${isDesk ? 'slot' : ''}" onclick="VCORE.paintAreaCell(${idx})"><span>${label}</span></button>`;
              }).join('')}
            </div>
            <div class="field-hint">Click any tile on the 8×4 office grid to place or erase props. Desk tiles automatically register numbered seats in <code>agent_working_area_slots</code>.</div>
          </div>
          <div class="surface-card">
            <div class="surface-card-head"><span>Area Properties</span><span class="badge">${slotCounter} seats</span></div>
            <div class="field"><label class="field-label">Area Name</label><input class="input sm" style="width:100%;" value="${esc(a.name)}" oninput="VCORE.state.areaDraft.name=this.value" /></div>
            <div class="field"><label class="field-label">Template Type</label>
              <select class="select sm" style="width:100%;" onchange="VCORE.state.areaDraft.type=this.value"><option value="PRIVATE" ${a.type === 'PRIVATE' ? 'selected' : ''}>PRIVATE Room</option><option value="GENERAL" ${a.type === 'GENERAL' ? 'selected' : ''}>GENERAL Office</option></select>
            </div>
            <div class="field"><label class="field-label">Scene Theme</label>
              <select class="select sm" style="width:100%;" onchange="VCORE.state.areaDraft.theme=this.value"><option>Dark Graphite Loft</option><option>Minimal Studio</option><option>Warm Wood Office</option><option>Midnight Arcade</option></select>
            </div>
            <button class="btn btn-secondary sm" style="width:100%;" onclick="VCORE.showToast('Created new room from ${esc(a.name)}')">Create Room from Area</button>
          </div>
        </div>
      `;
    } else {
      const d = state.avatarDraft;
      const skins = ['#f8d9c0', '#f1c29b', '#d99b6c', '#a97048', '#6f462c'];
      const hairs = ['#18181b', '#3f2e21', '#7c4d2b', '#c29b48', '#d4d4d8'];
      const outfits = ['#27272a', '#3b4252', '#2f3e34', '#4a3030', '#403b4a'];
      content = `
        <div class="surface-card" style="flex-direction:row;gap:18px;align-items:flex-start;flex-wrap:wrap;">
          <div style="display:flex;flex-direction:column;align-items:center;gap:8px;">
            <div class="pixel-preview-stage">
              <canvas id="studioPixelCanvas" class="pixel-canvas-el" width="16" height="16"></canvas>
            </div>
            <div style="display:flex;gap:6px;">
              <button class="btn btn-secondary xs" onclick="VCORE.randomizeAvatar()">Randomize</button>
              <button class="btn btn-primary xs" onclick="VCORE.saveAvatar()">Save &amp; Equip</button>
            </div>
          </div>
          <div style="flex:1;min-width:260px;display:flex;flex-direction:column;gap:12px;">
            <div class="form-grid-2">
              <div class="field"><label class="field-label">Sprite Name</label><input class="input sm" style="width:100%;" value="${esc(d.name)}" oninput="VCORE.state.avatarDraft.name=this.value" /></div>
              <div class="field"><label class="field-label">Facing</label>
                <div class="segmented">${['front', 'left', 'right', 'back'].map(f => `<button class="seg-item ${d.facing === f ? 'active' : ''}" onclick="VCORE.setAvatarProp('facing','${f}')">${f}</button>`).join('')}</div>
              </div>
            </div>
            <div class="field"><label class="field-label">Skin Tone</label><div class="swatch-row">${skins.map(c => `<button class="swatch-btn ${d.skin === c ? 'active' : ''}" style="background:${c}" onclick="VCORE.setAvatarProp('skin','${c}')"></button>`).join('')}</div></div>
            <div class="field"><label class="field-label">Hair Color</label><div class="swatch-row">${hairs.map(c => `<button class="swatch-btn ${d.hair === c ? 'active' : ''}" style="background:${c}" onclick="VCORE.setAvatarProp('hair','${c}')"></button>`).join('')}</div></div>
            <div class="field"><label class="field-label">Outfit Color</label><div class="swatch-row">${outfits.map(c => `<button class="swatch-btn ${d.outfit === c ? 'active' : ''}" style="background:${c}" onclick="VCORE.setAvatarProp('outfit','${c}')"></button>`).join('')}</div></div>
            <div class="field"><label class="field-label">Accessory</label>
              <div class="segmented">${['none', 'glasses', 'headphones', 'cap'].map(acc => `<button class="seg-item ${d.accessory === acc ? 'active' : ''}" onclick="VCORE.setAvatarProp('accessory','${acc}')">${acc}</button>`).join('')}</div>
            </div>
          </div>
        </div>
        <div class="settings-section">
          <div class="settings-h2">Saved Pixel Avatars (${state.savedAvatars.length})</div>
          <div class="row-list">
            ${state.savedAvatars.map(av => `
              <div class="setting-row">
                <div class="setting-row-info"><div class="setting-row-title">${esc(av.name)} <span class="badge">${esc(av.accessory)}</span></div><div class="setting-row-desc mono">skin ${av.skin} · outfit ${av.outfit}</div></div>
                <button class="btn btn-secondary sm" onclick="VCORE.equipAvatar('${esc(av.name)}')">Equip</button>
              </div>
            `).join('')}
          </div>
        </div>
      `;
    }

    document.getElementById('page-rooms').innerHTML = `
      <div class="subpage-scroll"><div class="subpage-col">
        <div class="settings-page-head">
          <div><div class="settings-h1">Virtual Office, Working Areas &amp; Avatars</div><div class="settings-sub">Manage rooms, build custom grid working areas, and generate pixel-art office sprites.</div></div>
          <div class="segmented">
            <button class="seg-item ${tab === 'rooms' ? 'active' : ''}" onclick="VCORE.openRoomsTab('rooms')">Rooms</button>
            <button class="seg-item ${tab === 'working-areas' ? 'active' : ''}" onclick="VCORE.openRoomsTab('working-areas')">Working Area Creator</button>
            <button class="seg-item ${tab === 'avatar-studio' ? 'active' : ''}" onclick="VCORE.openRoomsTab('avatar-studio')">Avatar Generator</button>
          </div>
        </div>
        ${content}
      </div></div>
    `;
    if (tab === 'avatar-studio') drawPixelAvatar('studioPixelCanvas', state.avatarDraft);
  }

  function renderAutomationPage() {
    document.getElementById('page-automation').innerHTML = `
      <div class="subpage-scroll"><div class="subpage-col">
        <div class="settings-page-head">
          <div><div class="settings-h1">External Channels & Scheduled Tasks</div><div class="settings-sub">Connect Telegram, Slack, WhatsApp, or Discord bots and recurring Cron prompts.</div></div>
          <button class="btn btn-primary" onclick="VCORE.showToast('Created scheduled task')">${icon('plus')} New Schedule</button>
        </div>
        <div class="row-list">
          <div class="setting-row"><div class="setting-row-info"><div class="setting-row-title"><span class="status-dot ok"></span> Telegram · @vcore_bot <span class="badge">Pairing ON</span></div><div class="setting-row-desc">Routes external chats to Cowork threads via external_key.</div></div><button class="switch on" onclick="this.classList.toggle('on')"></button></div>
          <div class="setting-row"><div class="setting-row-info"><div class="setting-row-title"><span class="status-dot ok"></span> Morning Codebase Digest <span class="badge mono">0 8 * * 1-5</span></div><div class="setting-row-desc">Spawns new conversation with @coder every weekday.</div></div><button class="btn btn-secondary sm" onclick="VCORE.showToast('Triggered run now')">Run Now</button></div>
        </div>
      </div></div>
    `;
  }

  function renderTerminalPanel() {
    const activeTab = state.termTabs.find(t => t.id === state.activeTermId) || state.termTabs[0];
    const dotClass = (t) => t.status === 'running' ? 'pulsing' : t.status === 'warn' ? 'warn' : t.status === 'exited' ? 'muted' : 'ok';
    const box = document.getElementById('rp-terminal');
    if (!box) return;
    box.innerHTML = `
      <div class="term-shell-flush">
        <div class="term-toolbar">
          <div style="position:relative;display:inline-flex;align-items:center;gap:6px;">
            <div class="split-btn-group">
              <button title="New Terminal (Default Shell)" onclick="VCORE.newTermTab('PowerShell', 'powershell.exe')">${icon('plus')} <span>Shell</span></button>
              <button title="Choose Shell Profile" onclick="VCORE.toggleTermMenu('shellProfileMenu')">${icon('chevronDown')}</button>
            </div>
            <button class="btn btn-secondary xs" title="Run Workspace Task (.vscode/tasks.json & .vcore/tasks.json)" onclick="VCORE.toggleTermMenu('runTaskMenu')">
              ${icon('play')} Run Task
            </button>

            <div class="popover-menu top-down" id="shellProfileMenu" style="width:210px;">
              <button class="popover-item" onclick="VCORE.newTermTab('PowerShell', 'powershell.exe')"><span>PowerShell</span><span class="field-hint">Default</span></button>
              <button class="popover-item" onclick="VCORE.newTermTab('Git Bash', 'bash.exe')"><span>Git Bash</span><span class="field-hint">MINGW64</span></button>
              <button class="popover-item" onclick="VCORE.newTermTab('Command Prompt', 'cmd.exe')"><span>cmd.exe</span><span class="field-hint">Win32</span></button>
              <button class="popover-item" onclick="VCORE.newTermTab('WSL Ubuntu', 'wsl.exe')"><span>WSL / bash</span><span class="field-hint">Linux</span></button>
            </div>

            <div class="popover-menu top-down" id="runTaskMenu" style="width:310px;">
              <div style="padding:4px 8px;font-size:11px;color:var(--text-dim);">Workspace Tasks (.vcore &amp; .vscode/tasks.json)</div>
              ${WORKSPACE_TASKS.map((tk, i) => `
                <button class="popover-item" onclick="VCORE.runWorkspaceTask(${i})">
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:500;">${esc(tk.label)}</div>
                    <div class="field-hint mono" style="font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(tk.cmd)}</div>
                  </div>
                  <span class="badge">${esc(tk.group)}</span>
                </button>
              `).join('')}
            </div>
          </div>

          <div style="position:relative;display:inline-flex;align-items:center;gap:2px;">
            <button class="icon-btn sm" title="Shared PTY Sessions" onclick="VCORE.toggleTermMenu('sessionsMenu')">${icon('layers')}</button>
            <button class="icon-btn sm ${state.termSearchOpen ? 'active' : ''}" title="Search Scrollback" onclick="VCORE.toggleTermSearch()">${icon('search')}</button>
            <button class="icon-btn sm" title="${state.rightExpanded ? 'Restore Width' : 'Expand Panel'}" onclick="VCORE.toggleRightExpand()">${icon('scan')}</button>

            <div class="popover-menu top-down right-aligned" id="sessionsMenu" style="width:270px;">
              <div style="padding:4px 8px;font-size:11px;color:var(--text-dim);">Live PTY Sessions (AI + User Shared)</div>
              ${state.termTabs.map(t => `
                <div class="popover-item">
                  <div style="min-width:0;flex:1;">
                    <div class="mono" style="font-size:11.5px;">${esc(t.sessionId)} · ${esc(t.title)}</div>
                    <div class="field-hint">${t.status} · 2 attached</div>
                  </div>
                  <button class="icon-btn sm ${t.persist ? 'active' : ''}" title="Pin / Keep Alive" onclick="VCORE.toggleTermPersist('${t.id}')">${icon('pin')}</button>
                </div>
              `).join('')}
            </div>
          </div>
        </div>

        <div class="term-tabstrip">
          ${state.termTabs.map(t => `
            <button class="term-tab-pill ${t.id === activeTab.id ? 'active' : ''}" onclick="VCORE.selectTermTab('${t.id}')">
              <span class="status-dot ${dotClass(t)}"></span>
              <span>${esc(t.title)}</span>
              ${t.elapsed ? `<span class="badge accent" style="height:16px;font-size:10px;">${t.elapsed}</span>` : ''}
              ${t.exitCode && t.exitCode !== 0 ? `<span class="badge warn" style="height:16px;font-size:10px;">exit ${t.exitCode}</span>` : ''}
              <span onclick="event.stopPropagation();VCORE.closeTermTab('${t.id}')" style="opacity:0.55;margin-left:2px;">×</span>
            </button>
          `).join('')}
        </div>

        <div class="term-searchbar ${state.termSearchOpen ? 'open' : ''}">
          <input class="input sm" style="flex:1;" placeholder="Find in terminal scrollback…" oninput="VCORE.showToast('Searching scrollback: ' + this.value)" />
          <button class="icon-btn sm" onclick="VCORE.toggleTermSearch()">${icon('close')}</button>
        </div>

        <div class="term-viewport" id="termViewport">
          ${activeTab.lines.map(l => `<div>${esc(l)}</div>`).join('')}
        </div>

        <div class="term-inputbar">
          <span class="mono" style="font-size:11px;color:var(--text-dim);white-space:nowrap;flex-shrink:0;">OSC 133</span>
          <input class="input sm mono" style="flex:1;min-width:0;" placeholder="Run command…" onkeydown="if(event.key==='Enter'){VCORE.sendTermCommand(this.value);this.value='';}" />
          ${activeTab.status === 'running' ? `<button class="btn btn-danger xs" style="flex-shrink:0;" onclick="VCORE.stopTermTask('${activeTab.id}')">${icon('squareStop')} Stop</button>` : ''}
        </div>
      </div>
    `;
  }

  function renderRightPanel() {
    const host = document.getElementById('rightPanel');
    const rail = document.getElementById('rightRail');
    if (!host || !rail) return;
    const showRail = state.page === 'chat';
    host.classList.toggle('hidden', !showRail || !state.rightOpen);
    host.classList.toggle('expanded', state.rightExpanded);
    rail.classList.toggle('hidden', !showRail);
    document.getElementById('split-right')?.classList.toggle('hidden', !showRail || !state.rightOpen);

    // Full 10 OpenChamber + VCORE Cowork Right Rail Surfaces
    const tabs = [
      ['context', 'chart', 'Context & Tokens'],
      ['explorer', 'folder', 'Explorer'],
      ['search', 'search', 'Workspace Search'],
      ['git', 'git', 'Source Control'],
      ['knowledge', 'book', 'Knowledge (Plans/Todos/Notes)'],
      ['memory', 'brain', 'Memory & Instructions'],
      ['browser', 'globe', 'Dual Browser'],
      ['workflows', 'workflow', 'Workflows'],
      ['terminal', 'terminal', 'Terminal & Run Task'],
      ['studio', 'film', 'Motion Studio']
    ];
    rail.innerHTML = tabs.map(([id, ic, title]) => `
      <button class="icon-btn ${state.rightOpen && state.rightTab === id ? 'active' : ''}" title="${title}" onclick="VCORE.switchRightTab('${id}')">${icon(ic)}</button>
    `).join('');
    document.querySelectorAll('.rp-body').forEach(el => el.classList.toggle('active', el.id === 'rp-' + state.rightTab));
    const current = tabs.find(t => t[0] === state.rightTab);
    document.getElementById('rpTitle').textContent = current ? current[2] : '';

    if (state.rightTab === 'terminal') renderTerminalPanel();

    const nativeBtn = document.getElementById('laneNativeBtn');
    const agentBtn = document.getElementById('laneAgentBtn');
    if (nativeBtn && agentBtn) {
      nativeBtn.classList.toggle('active', state.browserLane === 'native');
      agentBtn.classList.toggle('active', state.browserLane === 'agent');
      document.getElementById('browserLaneNative').style.display = state.browserLane === 'native' ? 'flex' : 'none';
      document.getElementById('browserLaneAgent').style.display = state.browserLane === 'agent' ? 'flex' : 'none';
    }
  }

  function renderPreview() {
    const col = document.getElementById('previewCol');
    if (!col) return;
    col.classList.toggle('hidden', !state.previewOpen);
    document.getElementById('split-preview')?.classList.toggle('hidden', !state.previewOpen);
    document.querySelectorAll('#previewTabs .panel-tab').forEach(t => t.classList.toggle('active', t.dataset.key === state.previewTab));
    const samples = {
      'auth.rs': `<span style="color:var(--text-dim)">// crates/vcore-server/src/auth.rs</span>\npub async fn rotate_refresh(db: &SqlitePool, hash: &str) -> Result&lt;TokenPair&gt; {\n    let row = sqlx::query!("SELECT family_id, revoked_at FROM refresh_tokens WHERE token_hash = ?", hash)\n        .fetch_optional(db).await?;\n    if let Some(r) = row {\n        if r.revoked_at.is_some() { revoke_family(db, &r.family_id).await?; }\n    }\n    issue_pair(db).await\n}`,
      'diff': `<span style="color:var(--text-dim)">--- a/crates/vcore-server/src/bind.rs</span>\n<span style="color:var(--text-dim)">+++ b/crates/vcore-server/src/bind.rs</span>\n<span class="diff-line-del">- pub fn bind_addr() -> &'static str { "127.0.0.1:8788" }</span>\n<span class="diff-line-add">+ pub fn bind_addr(mode: AppMode, port: u16) -> SocketAddr {</span>\n<span class="diff-line-add">+     match mode { AppMode::Local => (Ipv4Addr::LOCALHOST, port).into(), _ => (Ipv4Addr::UNSPECIFIED, port).into() }</span>\n<span class="diff-line-add">+ }</span>`,
      'office': `<div style="font-family:var(--font-sans);color:var(--text-muted);line-height:1.6;"><strong style="color:var(--text);">ONLYOFFICE 9.4 WASM Viewer</strong><br/>Q4-Architecture.docx rendered purely in-webview via x2t.worker.ts (zero external Office server).</div>`
    };
    document.getElementById('previewContent').innerHTML = `<pre style="white-space:pre;overflow-x:auto;">${samples[state.previewTab]}</pre>`;
  }

  function renderAllApp() {
    applyThemeAttrs();
    renderHeader();
    renderSidebar();
    renderMainPages();
    renderRightPanel();
    renderPreview();
  }

  const TRIGGERS = {
    '/': [['/compact', 'Summarize context checkpoint'], ['/approve', 'Approve pending plan'], ['/clear', 'Clear DM view'], ['/skill hyperframes', 'Load skill command']],
    '@': ASSISTANTS.slice(0, 8).map(a => [`@${a.code}`, a.name]),
    '!': [['!crates/vcore-server/src/auth.rs', 'Rust file'], ['!crates/vcore-db/migrations/001.sql', 'SQLite schema'], ['!docs/ARCHITECTURE_PLAN.md', 'Architecture doc']]
  };

  function openModal(id) { document.getElementById(id).classList.add('open'); }
  function closeModal(id) { document.getElementById(id).classList.remove('open'); }

  window.VCORE = {
    state,
    goScreen,
    openNewSessionFlow,
    selectWelcomeMode,
    continueFromWelcome,
    submitHostSetup,
    submitJoinLogin,
    toggleTheme,
    toggleAccent,
    setAccent,
    showToast,
    openModal,
    closeModal,
    toggleSidebar() { state.sidebarOpen = !state.sidebarOpen; renderSidebar(); },
    toggleSidebarSearch() {
      state.sidebarSearchOpen = !state.sidebarSearchOpen;
      renderSidebar();
      if (state.sidebarSearchOpen) setTimeout(() => document.getElementById('sbSearchInput')?.focus(), 20);
    },
    toggleSidebarArchive() {
      state.sidebarArchived = !state.sidebarArchived;
      renderSidebar();
      showToast(state.sidebarArchived ? 'Showing archived sessions' : 'Showing active sessions');
    },
    toggleThreadSearch() {
      const panel = document.getElementById('threadSearchPanel');
      const btn = document.getElementById('minimapSearchBtn');
      const open = panel.classList.toggle('open');
      btn?.classList.toggle('active', open);
      if (open) setTimeout(() => document.getElementById('threadSearchInput')?.focus(), 20);
    },
    searchInThread(q) {
      const trimmed = q.trim().toLowerCase();
      const msgs = Array.from(document.querySelectorAll('#chatColumn .msg-wrap'));
      if (!trimmed) {
        document.getElementById('threadSearchCount').textContent = '0/0';
        return;
      }
      const hits = msgs.filter(m => m.textContent.toLowerCase().includes(trimmed));
      document.getElementById('threadSearchCount').textContent = hits.length ? `1/${hits.length}` : '0/0';
      if (hits[0]) hits[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
    },
    jumpToMsg(id, tickEl) {
      document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      document.querySelectorAll('.minimap-tick').forEach(t => t.classList.remove('active'));
      tickEl?.classList.add('active');
    },
    togglePreview() {
      state.previewOpen = !state.previewOpen;
      if (state.previewOpen && window.innerWidth < 1380 && state.rightOpen) {
        state.sidebarOpen = false;
      }
      renderAllApp();
    },
    openPreview(tab) {
      state.previewOpen = true;
      state.previewTab = tab;
      if (window.innerWidth < 1380 && state.rightOpen) {
        state.sidebarOpen = false;
      }
      renderAllApp();
    },
    toggleRightPanel() { state.rightOpen = !state.rightOpen; renderHeader(); renderRightPanel(); },
    toggleRightExpand() { state.rightExpanded = !state.rightExpanded; renderRightPanel(); },
    switchRightTab(tab) { state.rightOpen = true; state.rightTab = tab; renderHeader(); renderRightPanel(); },
    setBrowserLane(lane) { state.browserLane = lane; renderRightPanel(); },
    openPage(page) { state.page = page; renderSidebar(); renderMainPages(); renderRightPanel(); },
    openSettings(tab) { state.page = 'settings'; state.settingsTab = tab; renderSidebar(); renderMainPages(); renderRightPanel(); },
    setMode(m) { state.mode = m; renderAllApp(); showToast('Switched operating mode to ' + m.toUpperCase()); },
    toggleSwitch(k) { state.switches[k] = !state.switches[k]; renderMainPages(); },
    toggleRoomAudio() { state.audioPlaying = !state.audioPlaying; renderSidebar(); showToast(state.audioPlaying ? 'Resumed Room Audio' : 'Paused Room Audio'); },
    resolveInvite(accept) { state.invitePending = false; renderSidebar(); showToast(accept ? 'Joined Design Sync room' : 'Declined invite'); },
    pickAssistant(code) { state.selectedAssistant = code; renderChatSurface(); },
    filterHeroAssistants(q) { state.assistantFilter = q; renderChatSurface(); },
    startSessionWith(code) {
      state.selectedAssistant = code;
      state.page = 'chat';
      state.chatMode = 'hero';
      renderSidebar();
      renderMainPages();
    },
    launchHeroPrompt(promptText) {
      const el = document.getElementById('composerInput');
      el.value = promptText;
      state.chatMode = 'stream';
      state.activeThread = promptText.slice(0, 34) + (promptText.length > 34 ? '…' : '');
      renderSidebar();
      renderChatSurface();
      this.sendMessage();
    },
    toggleTeamBoard() {
      state.chatMode = state.chatMode === 'team-board' ? 'stream' : 'team-board';
      renderChatSurface();
    },
    openTeamBoard() {
      state.page = 'chat';
      state.activeThread = '# Engineering Team';
      state.chatMode = 'team-board';
      renderSidebar();
      renderMainPages();
    },
    setWorkspace(label, lane) {
      state.workspace = label;
      state.browserLane = lane;
      closeModal('workspaceModal');
      renderAllApp();
      showToast('Workspace: ' + label);
    },
    selectThread(title) {
      state.page = 'chat';
      state.chatMode = 'stream';
      state.activeThread = title;
      renderSidebar();
      renderMainPages();
    },
    newThread() {
      state.page = 'chat';
      state.chatMode = 'hero';
      renderSidebar();
      renderMainPages();
    },
    filterThreads(q) {
      q = q.toLowerCase();
      document.querySelectorAll('#sbThreads .sb-row').forEach(el => {
        el.style.display = el.textContent.toLowerCase().includes(q) ? 'flex' : 'none';
      });
    },
    // Terminal & Run Task handlers
    selectTermTab(id) { state.activeTermId = id; renderTerminalPanel(); },
    closeTermTab(id) {
      if (state.termTabs.length <= 1) return showToast('Keep at least one terminal tab');
      state.termTabs = state.termTabs.filter(t => t.id !== id);
      if (state.activeTermId === id) state.activeTermId = state.termTabs[0].id;
      renderTerminalPanel();
    },
    newTermTab(title, shell) {
      const id = 't' + Date.now();
      state.termTabs.push({ id, title, shell, status: 'idle', exitCode: 0, elapsed: '', sessionId: 'pty-' + Math.random().toString(16).slice(2, 5), persist: false, lines: [`Started ${title} (${shell}) in ${state.workspace}`, '> _'] });
      state.activeTermId = id;
      renderTerminalPanel();
      showToast('Opened ' + title);
    },
    toggleTermMenu(id) {
      const el = document.getElementById(id);
      const wasOpen = el.classList.contains('open');
      document.querySelectorAll('.term-toolbar .popover-menu').forEach(m => m.classList.remove('open'));
      if (!wasOpen) el.classList.add('open');
    },
    toggleTermSearch() { state.termSearchOpen = !state.termSearchOpen; renderTerminalPanel(); },
    toggleTermPersist(id) {
      const t = state.termTabs.find(x => x.id === id);
      if (t) t.persist = !t.persist;
      renderTerminalPanel();
    },
    runWorkspaceTask(idx) {
      const tk = WORKSPACE_TASKS[idx];
      document.querySelectorAll('.term-toolbar .popover-menu').forEach(m => m.classList.remove('open'));
      if (tk.inputPrompt) {
        state.pendingTaskInput = tk;
        document.getElementById('taskInputTitle').textContent = `Task Input: ${tk.label}`;
        document.getElementById('taskInputLabel').textContent = tk.inputPrompt.label;
        document.getElementById('taskInputVal').value = tk.inputPrompt.default;
        openModal('taskInputModal');
        return;
      }
      this.spawnTaskTab(tk.label, tk.cmd, tk.cwd);
    },
    confirmTaskInput(e) {
      e.preventDefault();
      const val = document.getElementById('taskInputVal').value.trim() || 'staging';
      const tk = state.pendingTaskInput;
      closeModal('taskInputModal');
      if (!tk) return;
      this.spawnTaskTab(tk.label.replace('${input:env}', val), tk.cmd.replace('${input:env}', val), tk.cwd);
    },
    spawnTaskTab(label, cmd, cwd) {
      const id = 'tk' + Date.now();
      state.termTabs.push({
        id, title: 'Task: ' + label, shell: 'task', status: 'running', exitCode: null, elapsed: '1s',
        sessionId: 'pty-' + Math.random().toString(16).slice(2, 5), persist: false,
        lines: [`cwd: ${cwd}`, `> ${cmd}`, 'Running task via native Rust portable-pty...']
      });
      state.activeTermId = id;
      renderTerminalPanel();
      showToast('Started task: ' + label);
    },
    stopTermTask(id) {
      const t = state.termTabs.find(x => x.id === id);
      if (t) {
        t.status = 'exited';
        t.elapsed = '';
        t.lines.push('^C [terminated process tree]');
      }
      renderTerminalPanel();
      showToast('Task stopped');
    },
    sendTermCommand(cmd) {
      if (!cmd.trim()) return;
      const t = state.termTabs.find(x => x.id === state.activeTermId);
      if (t) {
        t.lines.push(`> ${cmd}`, `[ok] completed in 18ms`);
        renderTerminalPanel();
      }
    },
    setDefaultProvider(id) {
      state.providers.forEach(p => { p.isDefault = p.id === id; });
      renderSettingsPage();
      showToast('Default provider updated');
    },
    addProvider(e) {
      e.preventDefault();
      const name = document.getElementById('npName').value.trim();
      const type = document.getElementById('npType').value;
      const model = document.getElementById('npModel').value.trim();
      const profile = document.getElementById('npProfile').value;
      if (!name || !model) return;
      state.providers.push({ id: 'p' + Date.now(), name, type, model, profile, caps: ['Streaming'], status: 'active', isDefault: false });
      closeModal('addProviderModal');
      e.target.reset();
      renderSettingsPage();
      showToast('Added provider: ' + name);
    },
    addUser(e) {
      e.preventDefault();
      const username = document.getElementById('nuUsername').value.trim();
      const displayName = document.getElementById('nuDisplay').value.trim() || username;
      const role = document.getElementById('nuRole').value;
      if (!username) return;
      state.users.push({ id: 'u' + Date.now(), username, displayName, role, status: 'Offline', lastSeen: 'Invited' });
      closeModal('addUserModal');
      e.target.reset();
      renderSettingsPage();
      showToast('Created user @' + username);
    },
    revokeUser(id) {
      state.users = state.users.filter(u => u.id !== id);
      renderSettingsPage();
      showToast('User access revoked');
    },
    createInvite(e) {
      e.preventDefault();
      const target = document.getElementById('niTarget').value.trim() || 'Engineering Team';
      const kind = document.getElementById('niKind').value;
      const token = Math.random().toString(16).slice(2, 10);
      state.invites.unshift({ id: 'inv' + Date.now(), target, kind, createdBy: state.user.username, expires: 'in 7 days', link: `https://192.168.1.42:8788/invite/ot_${token}` });
      closeModal('createInviteModal');
      renderSettingsPage();
      showToast('Generated 7-day invite link');
    },
    addCredential(e) {
      e.preventDefault();
      const code = document.getElementById('ncCode').value.trim();
      const hosts = document.getElementById('ncHosts').value.trim();
      if (!code) return;
      state.credentials.push({ id: 'c' + Date.now(), code, hosts: hosts || '*', fields: 'token', updated: 'Just now' });
      closeModal('addCredModal');
      e.target.reset();
      renderMcpPage();
      showToast('Saved encrypted credential {cred.' + code + '.*}');
    },
    addAgent(e) {
      e.preventDefault();
      const name = document.getElementById('naName').value.trim();
      const kind = document.getElementById('naKind').value;
      const target = document.getElementById('naTarget').value.trim();
      if (!name || !target) return;
      state.agents.push({ id: 'a' + Date.now(), name, kind, target, version: 'v1.9.95', browser: kind === 'Linux SSH' ? 'Playwright + Xvfb' : 'Stealth Chrome', status: 'Connected' });
      closeModal('addAgentModal');
      e.target.reset();
      renderAgentsPage();
      showToast('Paired remote agent: ' + name);
    },
    toggleComposerPlus() {
      const pop = document.getElementById('composerPopover');
      if (pop.classList.contains('open') && pop.dataset.mode === 'plus') {
        pop.classList.remove('open');
        return;
      }
      pop.dataset.mode = 'plus';
      pop.innerHTML = `
        <div style="padding:4px 8px;font-size:11px;color:var(--text-dim);">Insert &amp; Context</div>
        <button class="popover-item" onclick="VCORE.showToast('Attach file dialog opened');document.getElementById('composerPopover').classList.remove('open')"><span>Attach files or images</span><span class="kbd">File</span></button>
        <button class="popover-item" onclick="VCORE.showTrigger('/')"><span>Slash commands (/compact, /skill…)</span><span class="kbd">/</span></button>
        <button class="popover-item" onclick="VCORE.showTrigger('@')"><span>Mention assistant or teammate</span><span class="kbd">@</span></button>
        <button class="popover-item" onclick="VCORE.showTrigger('!')"><span>Reference workspace file</span><span class="kbd">!</span></button>
        <div style="height:1px;background:var(--border-muted);margin:4px 0;"></div>
        <button class="popover-item" onclick="VCORE.openPage('skills');document.getElementById('composerPopover').classList.remove('open')"><span>Skills Picker</span><span class="badge ok">3 active</span></button>
        <button class="popover-item" onclick="VCORE.openPage('mcp');document.getElementById('composerPopover').classList.remove('open')"><span>MCP Servers</span><span class="badge">2 connected</span></button>
        <button class="popover-item" onclick="VCORE.showToast('Tools: 42 core + dynamic tool_search');document.getElementById('composerPopover').classList.remove('open')"><span>Tool Overrides</span><span class="badge">42 core</span></button>
      `;
      pop.classList.add('open');
    },
    showTrigger(ch) {
      const pop = document.getElementById('composerPopover');
      pop.dataset.mode = ch;
      pop.innerHTML = TRIGGERS[ch].map(([k, d]) => `<button class="popover-item" onclick="VCORE.insertTrigger('${esc(k)}')"><strong>${esc(k)}</strong><span class="field-hint">${esc(d)}</span></button>`).join('');
      pop.classList.add('open');
    },
    handleInput(val) {
      const last = val.slice(-1);
      if (TRIGGERS[last] && (val.length === 1 || /\s/.test(val.slice(-2, -1)))) this.showTrigger(last);
      else if (!val.trim()) document.getElementById('composerPopover').classList.remove('open');
    },
    insertTrigger(text) {
      const el = document.getElementById('composerInput');
      el.value = el.value.replace(/[\/@!]$/, '') + text + ' ';
      document.getElementById('composerPopover').classList.remove('open');
      el.focus();
    },
    sendMessage() {
      const el = document.getElementById('composerInput');
      const txt = el.value.trim();
      if (!txt) return;
      if (state.chatMode === 'hero') {
        state.chatMode = 'stream';
        renderChatSurface();
      }
      const col = document.getElementById('chatColumn');
      const scroll = document.getElementById('chatScroll');
      col.insertAdjacentHTML('beforeend', `<div class="msg-wrap"><div class="msg-user">${esc(txt)}</div></div>`);
      el.value = '';
      document.getElementById('composerPopover').classList.remove('open');
      scroll.scrollTop = scroll.scrollHeight;
      const a = ASSISTANTS.find(x => x.code === state.selectedAssistant) || ASSISTANTS[0];
      setTimeout(() => {
        col.insertAdjacentHTML('beforeend', `<div class="msg-wrap"><div class="msg-assistant"><div class="msg-prose"><p><strong>${esc(a.name)}</strong> (${esc(state.mode.toUpperCase())} mode): queued against <code>${esc(state.workspace)}</code>.</p></div></div></div>`);
        scroll.scrollTop = scroll.scrollHeight;
      }, 240);
    },
    answerQuestion(ans) {
      document.getElementById('questionCard').innerHTML = `<div class="surface-card-head"><span>Question answered</span><span class="badge ok">${esc(ans)}</span></div>`;
      showToast('Answered: ' + ans);
    },
    filterCommands(q) {
      q = q.toLowerCase();
      document.querySelectorAll('#cmdList .popover-item').forEach(el => {
        el.style.display = el.textContent.toLowerCase().includes(q) ? 'flex' : 'none';
      });
    },
    renderSettingsPage,
    openRoomsTab(tab) { state.page = 'rooms'; state.roomsTab = tab; renderSidebar(); renderMainPages(); renderRightPanel(); },
    setPresence(p) { state.user.presence = p; renderSettingsPage(); showToast('Presence set to ' + p.toUpperCase()); },
    saveProfile() {
      state.user.displayName = document.getElementById('profDisplay')?.value.trim() || state.user.displayName;
      state.user.nickname = document.getElementById('profNick')?.value.trim() || '';
      state.user.bio = document.getElementById('profBio')?.value.trim() || '';
      state.user.statusMsg = document.getElementById('profStatusMsg')?.value.trim() || '';
      renderSidebar();
      renderSettingsPage();
      showToast('Profile saved');
    },
    setAvatarProp(k, v) { state.avatarDraft[k] = v; renderRoomsPage(); },
    randomizeAvatar() {
      const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
      state.avatarDraft.skin = pick(['#f8d9c0', '#f1c29b', '#d99b6c', '#a97048', '#6f462c']);
      state.avatarDraft.hair = pick(['#18181b', '#3f2e21', '#7c4d2b', '#c29b48', '#d4d4d8']);
      state.avatarDraft.outfit = pick(['#27272a', '#3b4252', '#2f3e34', '#4a3030', '#403b4a']);
      state.avatarDraft.accessory = pick(['none', 'glasses', 'headphones', 'cap']);
      renderRoomsPage();
    },
    saveAvatar() {
      state.savedAvatars.unshift({ ...state.avatarDraft });
      renderRoomsPage();
      showToast('Saved & equipped pixel avatar: ' + state.avatarDraft.name);
    },
    equipAvatar(name) {
      const found = state.savedAvatars.find(a => a.name === name);
      if (found) state.avatarDraft = { ...state.avatarDraft, ...found };
      renderRoomsPage();
      showToast('Equipped ' + name);
    },
    setAreaTool(tool) { state.areaDraft.tool = tool; renderRoomsPage(); },
    paintAreaCell(idx) { state.areaDraft.cells[idx] = state.areaDraft.tool; renderRoomsPage(); }
  };

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openModal('cmdModal');
      setTimeout(() => document.getElementById('cmdInput').focus(), 20);
    }
    if (e.key === 'Escape') {
      document.querySelectorAll('.modal-overlay').forEach(m => m.classList.remove('open'));
      document.getElementById('composerPopover')?.classList.remove('open');
      document.querySelectorAll('.term-toolbar .popover-menu').forEach(m => m.classList.remove('open'));
    }
  });

  function initSplitters() {
    const configs = [
      { id: 'split-sidebar', targetId: 'appSidebar', dir: 1, min: 190, max: 420, def: 252 },
      { id: 'split-preview', targetId: 'previewCol', dir: -1, min: 240, max: 620, def: 360 },
      { id: 'split-right', targetId: 'rightPanel', dir: -1, min: 300, max: 760, def: 400 }
    ];
    configs.forEach(cfg => {
      const handle = document.getElementById(cfg.id);
      const target = document.getElementById(cfg.targetId);
      if (!handle || !target) return;
      handle.addEventListener('dblclick', () => {
        target.style.width = cfg.def + 'px';
        showToast('Reset panel width');
      });
      handle.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const startX = e.clientX;
        const startW = target.getBoundingClientRect().width;
        handle.classList.add('dragging');
        document.body.classList.add('is-resizing');
        const onMove = (ev) => {
          const next = Math.max(cfg.min, Math.min(cfg.max, startW + (ev.clientX - startX) * cfg.dir));
          target.style.width = Math.round(next) + 'px';
        };
        const onUp = () => {
          handle.classList.remove('dragging');
          document.body.classList.remove('is-resizing');
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    renderAllApp();
    initSplitters();
  });
})();
