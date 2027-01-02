import type { ProviderDto, RemoteWorkspaceDto, UserDto } from './api';
import type { SettingsSection } from '../components/SettingsView';
import { DARK_THEME_PRESETS, LIGHT_THEME_PRESETS } from './preferences';
import { SHORTCUT_DEFINITIONS } from './shortcuts';

export interface SettingSearchEntry {
  id: string;
  section: SettingsSection;
  group: string;
  title: string;
  description: string;
  keywords: string[];
  /** Text snippet located inside the rendered section DOM to scroll & flash. */
  matchText?: string;
  /** Optional badge shown on dynamic items (e.g. model id or username). */
  badge?: string;
}

export const STATIC_SETTINGS_INDEX: SettingSearchEntry[] = [
  // ── Profile ────────────────────────────────────────────────────────────────
  {
    id: 'profile-identity',
    section: 'profile',
    group: 'Account',
    title: 'Profile photo, display name & bio',
    description: 'Update your avatar photo, display name, nickname, email, phone, and bio.',
    keywords: ['avatar', 'photo', 'picture', 'name', 'nickname', 'email', 'phone', 'bio', 'account', 'profil', 'foto'],
    matchText: 'Display Name',
  },
  {
    id: 'profile-scene-avatar',
    section: 'profile',
    group: 'Account',
    title: 'Office pixel avatar',
    description: 'Choose which pixel character represents you inside Rooms & Office.',
    keywords: ['pixel', 'character', 'rooms', 'office', 'scene', 'sprite'],
    matchText: 'Avatar',
  },
  {
    id: 'profile-password',
    section: 'profile',
    group: 'Security',
    title: 'Change password',
    description: 'Update your account login password.',
    keywords: ['password', 'security', 'login', 'auth', 'sandi'],
    matchText: 'Password',
  },

  // ── Preferences ────────────────────────────────────────────────────────────
  {
    id: 'pref-start-windows',
    section: 'preferences',
    group: 'Desktop & System',
    title: 'Start with Windows',
    description: 'Launch VCORE Cowork Desktop automatically when you sign in to Windows.',
    keywords: ['autostart', 'startup', 'boot', 'login', 'launch', 'windows'],
    matchText: 'Start with Windows',
  },
  {
    id: 'pref-tray',
    section: 'preferences',
    group: 'Desktop & System',
    title: 'Minimize to system tray on close',
    description: 'Keep VCORE Cowork running in the background when you click Close.',
    keywords: ['tray', 'background', 'minimize', 'close', 'quit', 'exit'],
    matchText: 'Minimize to system tray on close',
  },
  {
    id: 'pref-keep-awake',
    section: 'preferences',
    group: 'Desktop & System',
    title: 'Keep screen active',
    description: "Prevent this computer's display from sleeping while VCORE Cowork Desktop is running.",
    keywords: ['sleep', 'awake', 'display', 'screen', 'power', 'caffeine', 'idle'],
    matchText: 'Keep screen active',
  },
  {
    id: 'pref-theme',
    section: 'appearance',
    group: 'Appearance',
    title: 'Theme mode (System / Light / Dark)',
    description: 'Switch between System, Light, and Dark appearance.',
    keywords: ['dark', 'light', 'mode', 'appearance', 'theme', 'tema', 'gelap', 'terang', 'system'],
    matchText: 'Theme',
  },
  {
    id: 'pref-contrast',
    section: 'appearance',
    group: 'Appearance',
    title: 'Contrast (Default / Strong)',
    description: 'Increase border and text separation for sharper readability.',
    keywords: ['contrast', 'strong', 'high contrast', 'border', 'readability', 'kontras'],
    matchText: 'Contrast',
  },
  {
    id: 'pref-fonts',
    section: 'appearance',
    group: 'Appearance',
    title: 'Interface font & Code font',
    description: 'Choose Inter, System Sans, Segoe UI, JetBrains Mono, Cascadia Mono, Fira Code, or Consolas.',
    keywords: ['font', 'typeface', 'inter', 'segoe', 'jetbrains', 'cascadia', 'fira', 'consolas', 'monospace', 'huruf'],
    matchText: 'Code font',
  },
  {
    id: 'pref-font-size',
    section: 'appearance',
    group: 'Appearance',
    title: 'Font size (12px - 16px)',
    description: 'Adjust reading scale for chat messages and code blocks.',
    keywords: ['font', 'text', 'size', '12px', '13px', '14px', '15px', '16px', 'compact', 'large', 'typography', 'ukuran'],
    matchText: 'Font size',
  },
  {
    id: 'pref-dark-presets',
    section: 'appearance',
    group: 'Dark Theme',
    title: 'Dark Theme presets & custom colors',
    description: `Choose from ${DARK_THEME_PRESETS.map((p) => p.label).join(', ')} or customize Background, Foreground, and Accent.`,
    keywords: [
      'dark theme',
      'preset',
      'background',
      'foreground',
      'accent',
      'color',
      'custom',
      'code preview',
      ...DARK_THEME_PRESETS.map((p) => p.label.toLowerCase()),
    ],
    matchText: 'Dark Theme',
  },
  {
    id: 'pref-light-presets',
    section: 'appearance',
    group: 'Light Theme',
    title: 'Light Theme presets & custom colors',
    description: `Choose from ${LIGHT_THEME_PRESETS.map((p) => p.label).join(', ')} or customize Background, Foreground, and Accent.`,
    keywords: [
      'light theme',
      'preset',
      'background',
      'foreground',
      'accent',
      'color',
      'custom',
      'code preview',
      ...LIGHT_THEME_PRESETS.map((p) => p.label.toLowerCase()),
    ],
    matchText: 'Light Theme',
  },
  {
    id: 'pref-chat-width',
    section: 'appearance',
    group: 'Chat Layout',
    title: 'Chat width',
    description: 'Control the maximum reading width of messages and composer on wide screens.',
    keywords: ['wide', 'wider', 'full', 'column', 'layout', 'max-width', 'lebar'],
    matchText: 'Chat width',
  },
  {
    id: 'pref-time-format',
    section: 'appearance',
    group: 'Chat Layout',
    title: 'Time format (12h / 24h)',
    description: 'Display message timestamps in 12-hour, 24-hour, or system locale format.',
    keywords: ['time', 'clock', '12h', '24h', 'timestamp', 'am', 'pm', 'jam'],
    matchText: 'Time format',
  },
  {
    id: 'pref-reduce-motion',
    section: 'appearance',
    group: 'Chat Layout',
    title: 'Reduce motion',
    description: 'Minimize UI transitions and animated effects across panels and chat.',
    keywords: ['animation', 'motion', 'transition', 'accessibility', 'a11y', 'animasi'],
    matchText: 'Reduce motion',
  },
  {
    id: 'pref-conversation-steps',
    section: 'preferences',
    group: 'Chat & Composer',
    title: 'Conversation steps (Default / Verbose)',
    description: 'Choose how much tool and thinking detail is shown during a conversation.',
    keywords: ['conversation steps', 'verbose', 'detail', 'tools', 'thinking', 'steps'],
    matchText: 'Conversation steps',
  },
  {
    id: 'pref-send-shortcut',
    section: 'preferences',
    group: 'Chat & Composer',
    title: 'Send message with (Enter / Ctrl+Enter)',
    description: 'Choose whether Enter sends immediately or Ctrl+Enter sends while Enter adds a newline.',
    keywords: ['send', 'enter', 'ctrl+enter', 'newline', 'submit', 'composer', 'kirim'],
    matchText: 'Send message with',
  },
  {
    id: 'pref-exec-mode',
    section: 'agent',
    group: 'Chat & Composer',
    title: 'Default execution mode',
    description: 'Mode applied when starting a new conversation (Agent, Plan, or Ask).',
    keywords: ['agent', 'plan', 'ask', 'mode', 'composer', 'default'],
    matchText: 'Default execution mode',
  },
  {
    id: 'agent-defaults',
    section: 'agent',
    group: 'Agent',
    title: 'Agent defaults',
    description: 'Manage new chat execution, budgets, permissions and model rates.',
    keywords: ['agent','limits','verification','subagents','automation','cost','permissions','recovery'],
    matchText: 'Agent defaults',
  },
  {
    id: 'pref-perm-mode',
    section: 'agent',
    group: 'Agent',
    title: 'Default permission mode',
    description: 'Tool approval policy for newly created conversations (Allow all, Ask, Read-only).',
    keywords: ['permission', 'approval', 'allow', 'ask', 'read-only', 'readonly', 'tools', 'izin'],
    matchText: 'Default permission mode',
  },
  {
    id: 'pref-followup',
    section: 'preferences',
    group: 'Chat & Composer',
    title: 'Follow-up while assistant is working',
    description: 'Queue waits for the current reply to finish; Steer interrupts and sends immediately.',
    keywords: ['queue', 'steer', 'interrupt', 'follow-up', 'streaming', 'antri'],
    matchText: 'Follow-up while assistant is working',
  },
  {
    id: 'pref-thinking-blocks',
    section: 'preferences',
    group: 'Chat & Composer',
    title: 'Show thinking blocks',
    description: 'Display model reasoning traces above assistant replies when available.',
    keywords: ['thinking', 'reasoning', 'chain of thought', 'cot', 'trace'],
    matchText: 'Show thinking blocks',
  },
  {
    id: 'pref-expand-thinking',
    section: 'preferences',
    group: 'Chat & Composer',
    title: 'Auto-expand thinking while streaming',
    description: 'Automatically open the thinking block while the assistant is actively reasoning.',
    keywords: ['thinking', 'expand', 'collapse', 'streaming', 'reasoning'],
    matchText: 'Auto-expand thinking while streaming',
  },
  {
    id: 'pref-code-wrap',
    section: 'preferences',
    group: 'Chat & Composer',
    title: 'Wrap long lines in code blocks',
    description: 'Soft-wrap code blocks in chat messages instead of horizontal scrolling.',
    keywords: ['code', 'wrap', 'word wrap', 'horizontal scroll', 'markdown'],
    matchText: 'Wrap long lines in code blocks',
  },
  {
    id: 'pref-spellcheck',
    section: 'preferences',
    group: 'Chat & Composer',
    title: 'Spellcheck in composer',
    description: 'Underline spelling mistakes while typing in the chat input.',
    keywords: ['spell', 'spelling', 'grammar', 'composer', 'typo', 'underline'],
    matchText: 'Spellcheck in composer',
  },
  {
    id: 'pref-hidden-files',
    section: 'preferences',
    group: 'Workspace & Files',
    title: 'Show hidden files (dotfiles)',
    description: 'Display hidden files and folders such as .env and .github by default in the Explorer.',
    keywords: ['hidden', 'dotfiles', 'env', 'git', 'explorer', 'files'],
    matchText: 'Show hidden files (dotfiles)',
  },
  {
    id: 'pref-diff-layout',
    section: 'preferences',
    group: 'Workspace & Files',
    title: 'Diff view layout',
    description: 'Choose how file diffs open in change cards and the diff viewer (Auto, Inline, Side-by-side).',
    keywords: ['diff', 'inline', 'side-by-side', 'split', 'git', 'changes'],
    matchText: 'Diff view layout',
  },
  {
    id: 'pref-shared-panel',
    section: 'preferences',
    group: 'Workspace & Files',
    title: 'Keep right panel state across chats',
    description: 'Share the right context panel open state and active tab when switching conversations.',
    keywords: ['right panel', 'sidebar', 'tabs', 'explorer', 'browser', 'terminal', 'layout'],
    matchText: 'Keep right panel state across chats',
  },
  {
    id: 'pref-reset',
    section: 'preferences',
    group: 'Preferences',
    title: 'Reset defaults',
    description: 'Reset appearance, chat, and workspace preferences back to default values.',
    keywords: ['reset', 'default', 'restore', 'clear'],
    matchText: 'Reset defaults',
  },

  // ── Notifications ──────────────────────────────────────────────────────────
  {
    id: 'notif-desktop',
    section: 'notifications',
    group: 'Desktop Alerts',
    title: 'Enable desktop notifications',
    description: 'Show system notifications for finished replies, questions, errors, and team messages.',
    keywords: ['notification', 'alert', 'toast', 'banner', 'desktop', 'notifikasi', 'popup'],
    matchText: 'Enable desktop notifications',
  },
  {
    id: 'notif-sounds',
    section: 'notifications',
    group: 'Sound Effects',
    title: 'Play notification sounds',
    description: 'Choose custom sound effects for assistant finished, questions, errors, and team mentions.',
    keywords: ['sound', 'audio', 'chime', 'beep', 'ding', 'ringtone', 'suara', 'bunyi'],
    matchText: 'Play notification sounds',
  },
  {
    id: 'notif-triggers',
    section: 'notifications',
    group: 'Desktop Alerts',
    title: 'Notification triggers & message previews',
    description: 'Toggle alerts for Team messages, mentions, tasks, questions, errors, focused window, and previews.',
    keywords: ['teams', 'mentions', 'tasks', 'questions', 'errors', 'focused', 'preview', 'privacy'],
    matchText: 'Include message previews',
  },
  {
    id: 'notif-email-smtp',
    section: 'notifications',
    group: 'Email / SMTP',
    title: 'Email notifications (SMTP)',
    description: 'Configure SMTP host, port, TLS/STARTTLS, credentials, and recipient for email alerts.',
    keywords: ['email', 'mail', 'smtp', 'tls', 'starttls', 'port', 'gmail', 'inbox'],
    matchText: 'SMTP',
  },

  // ── Voice & Audio ──────────────────────────────────────────────────────────
  {
    id: 'audio-speaker',
    section: 'audio',
    group: 'Audio Devices',
    title: 'Speaker / Audio output',
    description: 'Select speaker output device and test audio playback.',
    keywords: ['speaker', 'output', 'headphone', 'headset', 'sound', 'playback', 'test speaker'],
    matchText: 'Speaker / Audio output',
  },
  {
    id: 'audio-mic',
    section: 'audio',
    group: 'Audio Devices',
    title: 'Microphone / Audio input',
    description: 'Select microphone input device and allow browser/system microphone access.',
    keywords: ['microphone', 'mic', 'input', 'recording', 'mikrofon', 'rekam', 'allow mic'],
    matchText: 'Microphone / Audio input',
  },
  {
    id: 'audio-stt',
    section: 'audio',
    group: 'Record Audio & Voice Mode',
    title: 'Speech-to-Text engine, Local Whisper & Native Live Voice Mode',
    description: 'Use offline Local Whisper (~260ms), AI Backend STT, or Native Live Speech-to-Speech (Gemini Live / OpenAI Realtime).',
    keywords: ['stt', 'speech to text', 'transcribe', 'transcription', 'whisper', 'local whisper', 'offline', 'native live', 'gemini live', 'openai realtime', 'dictation', 'record audio', 'suara'],
    matchText: 'Speech-to-Text engine',
  },
  {
    id: 'audio-language',
    section: 'audio',
    group: 'Record Audio & Voice Mode',
    title: 'Spoken language',
    description: 'Set preferred dictation and voice mode language (Auto-detect, English, Indonesian, etc.).',
    keywords: ['language', 'bahasa', 'indonesian', 'english', 'auto-detect', 'locale', 'id-ID', 'en-US'],
    matchText: 'Spoken language',
  },
  {
    id: 'audio-voice-mode-input',
    section: 'audio',
    group: 'Record Audio & Voice Mode',
    title: 'Voice Mode input & auto-send silence pause',
    description: 'Switch between Hands-free (VAD auto-send) and Push-to-talk (Hold Space), and tune pause timing.',
    keywords: ['voice mode', 'hands-free', 'push-to-talk', 'ptt', 'vad', 'silence', 'spacebar', 'auto-send'],
    matchText: 'Voice Mode input',
  },
  {
    id: 'audio-tts',
    section: 'audio',
    group: 'Record Audio & Voice Mode',
    title: 'Voice output (TTS), speaker voice & speed',
    description: 'Pick System Neural Voices or AI Voice (OpenAI TTS), voice preset, playback speed, and preview.',
    keywords: ['tts', 'text to speech', 'voice', 'neural', 'nova', 'alloy', 'speed', 'rate', 'preview voice'],
    matchText: 'Voice output (TTS) engine',
  },
  {
    id: 'audio-barge-in',
    section: 'audio',
    group: 'Record Audio & Voice Mode',
    title: 'Auto-send after Record Audio, Barge-in & sound cues',
    description: 'Configure auto-send dictation, interrupting AI while speaking, and subtle voice sound cues.',
    keywords: ['barge-in', 'interrupt', 'auto-send', 'sound cues', 'chime', 'record'],
    matchText: 'Auto-send after Record Audio',
  },

  // ── Downloads ──────────────────────────────────────────────────────────────
  {
    id: 'downloads-ask',
    section: 'downloads',
    group: 'Downloads',
    title: 'Ask where to save each download',
    description: 'Prompt with the native Save As dialog on every download or save directly without asking.',
    keywords: ['download', 'save as', 'dialog', 'prompt', 'unduh', 'simpan'],
    matchText: 'Ask where to save each download',
  },
  {
    id: 'downloads-folder',
    section: 'downloads',
    group: 'Downloads',
    title: 'Download folder',
    description: 'Set the default folder where downloaded files are saved.',
    keywords: ['download', 'folder', 'directory', 'path', 'browse', 'unduhan'],
    matchText: 'Download folder',
  },

  // ── Avatars ────────────────────────────────────────────────────────────────
  {
    id: 'avatars-studio',
    section: 'avatars',
    group: 'Avatar Studio',
    title: 'Pixel Avatar Studio & AI Palette',
    description: 'Design custom human or robot pixel avatars, customize hair/outfits/colors, or generate styles with AI.',
    keywords: ['avatar', 'pixel', 'character', 'robot', 'human', 'palette', 'ai', 'hair', 'outfit', 'studio'],
    matchText: 'Avatar',
  },

  // ── Working Areas ──────────────────────────────────────────────────────────
  {
    id: 'areas-editor',
    section: 'areas',
    group: 'Working Areas',
    title: 'Office floor layouts & Working Areas',
    description: 'Design custom office rooms, desks, furniture, and multi-floor blueprints.',
    keywords: ['office', 'room', 'floor', 'desk', 'layout', 'working area', 'blueprint', 'furniture'],
    matchText: 'Working Areas',
  },

  // ── AI Backends ────────────────────────────────────────────────────────────
  {
    id: 'backends-providers',
    section: 'backends',
    group: 'AI Backends',
    title: 'AI Providers, API Keys & OAuth',
    description: 'Add and manage OpenAI, Anthropic, Google Gemini, Groq, OpenRouter, Ollama, and Codex backends.',
    keywords: ['provider', 'model', 'api key', 'oauth', 'openai', 'gemini', 'anthropic', 'claude', 'groq', 'ollama', 'openrouter', 'codex', 'antigravity', 'mcp', 'hybrid', 'manage group', 'llm', 'ai'],
    matchText: 'AI Backends',
  },
  {
    id: 'backends-capabilities',
    section: 'backends',
    group: 'AI Backends',
    title: 'Media capabilities, proxies & thinking profiles',
    description: 'Configure vision, PDF, audio, video, image generation proxies, fallback models, and thinking levels.',
    keywords: ['vision', 'pdf', 'audio', 'video', 'image gen', 'proxy', 'fallback', 'thinking', 'context window', 'temperature'],
    matchText: 'AI Backends',
  },

  // ── VCORE Pilot ────────────────────────────────────────────────────────────
  {
    id: 'pilot-overview',
    section: 'pilot',
    group: 'VCORE Pilot',
    title: 'VCORE Pilot - Desktop Control, On-Device Qwen3-VL & Floating Bar',
    description: 'Always-on-top screen copilot (Ctrl+Shift+Space) with optional downloadable Qwen3-VL 2B offline vision model (~1.9 GB).',
    keywords: ['pilot', 'skydive', 'opensky', 'screen', 'desktop control', 'floating bar', 'ctrl+shift+space', 'overlay', 'vision', 'local model', 'on-device', 'qwen3-vl', 'llama-server', 'offline', 'live conversation', 'gemini live', 'openai realtime'],
    matchText: 'VCORE Pilot',
  },
  {
    id: 'pilot-whisper',
    section: 'pilot',
    group: 'VCORE Pilot',
    title: 'Local Whisper (Offline Voice Engine)',
    description: 'Download and run local whisper-server (~60 MB) on 127.0.0.1 for instant private voice commands.',
    keywords: ['whisper', 'local whisper', 'offline', 'voice', 'stt', 'speech', 'microphone', 'transcribe', 'pilot', 'ggml'],
    matchText: 'Local Whisper Engine',
  },
  {
    id: 'pilot-safety',
    section: 'pilot',
    group: 'VCORE Pilot',
    title: 'Ask before acting, One window only & UIA button names',
    description: 'Control confirmation approvals, monitor selection, slower mouse pointer, and custom instructions.',
    keywords: ['ask before', 'approval', 'safety', 'one window', 'uia', 'button names', 'slower mouse', 'display', 'monitor', 'custom instructions', 'pilot'],
    matchText: 'Ask before acting',
  },
  {
    id: 'pilot-workflows',
    section: 'pilot',
    group: 'VCORE Pilot',
    title: 'Local Workflows & Offline Commands (show numbers)',
    description: 'Create and run saved local workflows with {{param}} placeholders and zero-LLM instant commands.',
    keywords: ['workflow', 'show numbers', 'point to', 'open downloads', 'learn workflow', 'macros', 'automation', 'pilot'],
    matchText: 'Local Workflows',
  },
  {
    id: 'pilot-diagnostics',
    section: 'pilot',
    group: 'VCORE Pilot',
    title: 'Computer Check Diagnostics',
    description: 'Run 5 local probes for Display/DPI, Screen Capture, UI Automation, Pointer, and Voice/Whisper.',
    keywords: ['computer check', 'diagnostics', 'probe', 'permissions', 'capture', 'dpi', 'pilot'],
    matchText: 'Computer Check',
  },

  // ── Mode & Network ─────────────────────────────────────────────────────────
  {
    id: 'mode-deployment',
    section: 'mode',
    group: 'Networking',
    title: 'LOCAL / HOST / JOIN deployment mode',
    description: 'Switch between single-user LOCAL mode, multi-user HOST mode over TLS, or JOIN a host.',
    keywords: ['local', 'host', 'join', 'network', 'lan', 'team', 'multi-user', 'server'],
    matchText: 'Deployment Mode',
  },
  {
    id: 'mode-ports',
    section: 'mode',
    group: 'Networking',
    title: 'Team port & Host IP address',
    description: 'Configure the Team channel listening port and remote host IP address.',
    keywords: ['port', 'ip', 'address', '8790', 'bind', 'lan'],
    matchText: 'Team port',
  },

  // ── Pairing ────────────────────────────────────────────────────────────────
  {
    id: 'pairing-pair-device',
    section: 'pairing',
    group: 'Remote Devices',
    title: 'Pair a device (6-digit code & QR)',
    description: 'Generate a one-time 6-digit pairing code and QR link for a phone, tablet, or browser.',
    keywords: ['pair', 'qr', 'code', 'phone', 'mobile', 'tablet', 'remote', 'hp', 'scan'],
    matchText: 'Pair a device',
  },
  {
    id: 'pairing-remote-access',
    section: 'pairing',
    group: 'Remote Devices',
    title: 'Remote access toggle',
    description: 'Enable or stop the Pairing gateway and tunnel immediately.',
    keywords: ['remote access', 'gateway', 'enable', 'disable', 'pairing'],
    matchText: 'Remote access',
  },
  {
    id: 'pairing-https',
    section: 'pairing',
    group: 'Security & TLS',
    title: 'Local HTTPS (Self-signed certificate)',
    description: 'Serve LAN Pairing over HTTPS with a long-lived self-signed cert (valid until 9999-12-31) for mic/Voice Mode.',
    keywords: ['https', 'ssl', 'tls', 'self-signed', 'certificate', 'crt', '9999', 'mic', 'voice', 'secure context', 'download crt', 'regenerate'],
    matchText: 'Local HTTPS (Self-signed)',
  },
  {
    id: 'pairing-tunnel',
    section: 'pairing',
    group: 'Connection & Tunnel',
    title: 'Access mode, Gateway port & Tunnel providers',
    description: 'Choose Local LAN, Cloudflare (Quick, Browser Login, or Token), Microsoft Dev Tunnels, Tailscale Funnel/Serve, ngrok, or Custom URL.',
    keywords: ['cloudflare', 'cloudflared', 'devtunnel', 'microsoft', 'github', 'tunnel', 'lan', 'port', '8792', 'tailscale', 'funnel', 'serve', 'ngrok', 'custom url', 'domain', 'static url', 'login'],
    matchText: 'Connection & Tunnel',
  },
  {
    id: 'pairing-devices',
    section: 'pairing',
    group: 'Remote Devices',
    title: 'Paired devices management',
    description: 'Inspect connected devices and revoke access tokens.',
    keywords: ['devices', 'revoke', 'disconnect', 'token', 'paired'],
    matchText: 'Paired devices',
  },

  // ── Users & Access ─────────────────────────────────────────────────────────
  {
    id: 'users-manage',
    section: 'users',
    group: 'Accounts',
    title: 'Create, edit & manage workspace users',
    description: 'Add multi-user accounts, grant admin access, reset passwords, or disable users.',
    keywords: ['user', 'account', 'admin', 'administrator', 'password', 'disable', 'delete', 'add user'],
    matchText: 'Workspace Users',
  },

  // ── Remote Workspaces ──────────────────────────────────────────────────────
  {
    id: 'remotes-agents',
    section: 'remotes',
    group: 'Remote Workspaces',
    title: 'Remote Workspaces & Linux Agents',
    description: 'Connect to remote SSH (SSH key or username & password) and Windows agent workspaces.',
    keywords: ['remote', 'workspace', 'agent', 'linux', 'ssh', 'ssh key', 'password', 'username', 'server', 'cloud', 'docker', 'tunnel'],
    matchText: 'Remote',
  },

  // ── Storage & Updates ──────────────────────────────────────────────────────
  {
    id: 'maint-sqlite',
    section: 'maintenance',
    group: 'Database',
    title: 'Embedded SQLite WAL Database & Sweep',
    description: 'Inspect database size, room/avatar counts, and run a WAL checkpoint sweep.',
    keywords: ['sqlite', 'database', 'db', 'wal', 'sweep', 'checkpoint', 'storage', 'vacuum', 'size'],
    matchText: 'Embedded SQLite WAL Database',
  },
  {
    id: 'maint-updates',
    section: 'maintenance',
    group: 'Updates',
    title: 'Desktop Auto-Updater & Check Updates',
    description: 'Check current version and Tauri update manifest for new releases.',
    keywords: ['update', 'version', 'upgrade', 'release', 'auto-updater', 'check updates'],
    matchText: 'Desktop Auto-Updater',
  },
];

export interface SettingSearchResult {
  entry: SettingSearchEntry;
  sectionLabel: string;
  score: number;
}

export function buildDynamicSettingsIndex(params: {
  providers: ProviderDto[];
  users: UserDto[];
  remoteWorkspaces: RemoteWorkspaceDto[];
}): SettingSearchEntry[] {
  const dynamic: SettingSearchEntry[] = [];

  for (const p of params.providers) {
    const caps = [
      p.isVision ? 'vision' : '',
      p.supportsAudio ? 'audio' : '',
      p.supportsPdf ? 'pdf' : '',
      p.supportsVideo ? 'video' : '',
      p.supportsImageGen ? 'image-gen' : '',
      p.thinking ? 'thinking' : '',
    ].filter(Boolean);
    dynamic.push({
      id: `dyn-provider:${p.id}`,
      section: 'backends',
      group: p.groupName ? `Backend · ${p.groupName}` : 'Configured AI Backend',
      title: p.name,
      description: `${p.providerType} · ${p.modelId}${caps.length ? ` · ${caps.join(', ')}` : ''}`,
      keywords: [p.providerType, p.modelId, p.groupName || '', p.code || '', ...caps, 'backend', 'model', 'provider'],
      matchText: p.name,
      badge: p.modelId,
    });
  }

  for (const u of params.users) {
    dynamic.push({
      id: `dyn-user:${u.id}`,
      section: 'users',
      group: 'Workspace User',
      title: u.displayName || u.username,
      description: `@${u.username}${u.isAdmin ? ' · Administrator' : ''}${u.email ? ` · ${u.email}` : ''}`,
      keywords: [u.username, u.displayName || '', u.email || '', u.isAdmin ? 'admin' : 'user'],
      matchText: u.displayName || u.username,
      badge: `@${u.username}`,
    });
  }

  for (const rw of params.remoteWorkspaces) {
    const target = rw.baseUrl || rw.sshHost || rw.transport || 'Remote workspace';
    dynamic.push({
      id: `dyn-remote:${rw.id}`,
      section: 'remotes',
      group: 'Remote Workspace',
      title: rw.name,
      description: `${rw.transport}${target !== rw.transport ? ` · ${target}` : ''}`,
      keywords: [rw.name, rw.baseUrl || '', rw.sshHost || '', rw.sshUsername || '', rw.transport, 'remote', 'workspace'],
      matchText: rw.name,
      badge: rw.transport,
    });
  }

  for (const s of SHORTCUT_DEFINITIONS) {
    dynamic.push({
      id: `dyn-shortcut:${s.id}`,
      section: 'shortcuts',
      group: `Shortcuts · ${s.group}`,
      title: s.label,
      description: s.description,
      keywords: ['shortcut', 'keybind', 'hotkey', 'keyboard', s.group.toLowerCase(), s.defaultBinding.toLowerCase()],
      matchText: s.label,
      badge: s.defaultBinding,
    });
  }

  return [...STATIC_SETTINGS_INDEX, ...dynamic];
}

export function searchSettingsIndex(
  entries: SettingSearchEntry[],
  sectionLabels: Record<SettingsSection, string>,
  rawQuery: string,
): SettingSearchResult[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];

  const results: SettingSearchResult[] = [];
  for (const entry of entries) {
    const secLabel = (sectionLabels[entry.section] || entry.section).toLowerCase();
    const titleL = entry.title.toLowerCase();
    const descL = entry.description.toLowerCase();
    const groupL = entry.group.toLowerCase();
    const kwL = entry.keywords.join(' ').toLowerCase();
    const combined = `${titleL} ${descL} ${groupL} ${secLabel} ${kwL}`;

    if (!tokens.every((tok) => combined.includes(tok))) continue;

    let score = 0;
    if (titleL === q) score += 120;
    else if (titleL.startsWith(q)) score += 90;
    else if (titleL.includes(q)) score += 70;

    for (const tok of tokens) {
      if (titleL.includes(tok)) score += 30;
      else if (kwL.includes(tok)) score += 18;
      else if (descL.includes(tok)) score += 14;
      else if (groupL.includes(tok) || secLabel.includes(tok)) score += 10;
    }

    results.push({
      entry,
      sectionLabel: sectionLabels[entry.section] || entry.section,
      score,
    });
  }

  results.sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title));
  return results;
}
