use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Ask-before approval policy (OpenSky parity).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AskBeforePolicy {
    /// Ask before pay, delete, run, send, move, record, agree, or unknown targets.
    Matters,
    /// Ask before nearly every click, type, and non-navigation keystroke.
    All,
    /// Skip routine approvals (numbered clicks & sensitive workflow steps still ask).
    Never,
}

impl Default for AskBeforePolicy {
    fn default() -> Self {
        Self::Matters
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ConversationEngine {
    #[default]
    Auto,
    Continuous,
    Native,
}

/// Persistent VCORE Pilot preferences stored under `cowork_settings` key `pilot_settings`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PilotSettings {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub allow_vcore_system: bool,
    /// Global shortcut string, e.g. `Ctrl+Shift+Space`.
    #[serde(default = "default_shortcut")]
    pub shortcut: String,
    /// Selected VCORE AI backend/provider ID for vision/action tasks (None = default vision backend).
    #[serde(default)]
    pub provider_id: Option<String>,
    /// Enable live WebSocket voice + screen streaming (Gemini Live / OpenAI Realtime).
    #[serde(default)]
    pub live_conversation: bool,
    #[serde(default)]
    pub conversation_engine: ConversationEngine,
    #[serde(default)]
    pub live_provider_id: Option<String>,
    /// Voice transcription mode: `local-whisper` | `vcore-stt` | `live` | `off`.
    #[serde(default = "default_voice_mode")]
    pub voice_mode: String,
    /// Automatically start listening when the Pilot bar opens (non-live modes).
    #[serde(default)]
    pub listen_on_open: bool,
    /// Spoken language hint (`auto`, `en`, `id`, `zh`, `ja`, `ko`, etc.).
    #[serde(default = "default_lang")]
    pub voice_language: String,
    /// Approval policy (`matters` | `all` | `never`).
    #[serde(default)]
    pub ask_before: AskBeforePolicy,
    /// Allow confirming/continuing/sending/denying Pilot prompts by voice without clicking.
    #[serde(default = "default_true")]
    pub voice_confirmations: bool,
    /// Pinned display ID (`None` = follow active window / pointer display).
    #[serde(default)]
    pub pinned_display_id: Option<String>,
    /// Restrict typed requests to a single native window (`use this window`).
    #[serde(default)]
    pub one_window_only: bool,
    /// Share UIA button names with the vision model (disabled by default for privacy, SEE-7).
    #[serde(default)]
    pub share_button_names: bool,
    /// Slower virtual pointer glide for easy visual following.
    #[serde(default)]
    pub slower_mouse: bool,
    /// Maximum agent rounds before pausing for Carry on (`0` = no limit, default 50).
    #[serde(default = "default_max_steps")]
    pub max_steps: u32,
    /// Optional reasoning/thinking effort for Pilot AI backend (`""` = model default, `"off"`, `"low"`, `"medium"`, `"high"`).
    #[serde(default)]
    pub thinking_level: String,
    /// Optional custom instructions appended to Pilot system prompt (max 3000 chars).
    #[serde(default)]
    pub custom_instructions: String,
}

fn default_true() -> bool {
    true
}
fn default_shortcut() -> String {
    "Ctrl+Shift+Space".to_string()
}
fn default_voice_mode() -> String {
    "vcore-stt".to_string()
}
fn default_lang() -> String {
    "auto".to_string()
}
fn default_max_steps() -> u32 {
    50
}

impl Default for PilotSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            allow_vcore_system: true,
            shortcut: default_shortcut(),
            provider_id: None,
            live_conversation: false,
            conversation_engine: ConversationEngine::Auto,
            live_provider_id: None,
            voice_mode: default_voice_mode(),
            listen_on_open: false,
            voice_language: default_lang(),
            ask_before: AskBeforePolicy::Matters,
            voice_confirmations: true,
            pinned_display_id: None,
            one_window_only: false,
            share_button_names: false,
            slower_mouse: false,
            max_steps: default_max_steps(),
            thinking_level: String::new(),
            custom_instructions: String::new(),
        }
    }
}

/// Physical rectangle on the virtual desktop.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
    pub fn physical_point(&self, x: f64, y: f64) -> (i32, i32) {
        let offset = |v: f64, size: i32| {
            ((v * f64::from(size) / 1000.).round() as i32).clamp(0, (size - 1).max(0))
        };
        (
            self.x + offset(x, self.width),
            self.y + offset(y, self.height),
        )
    }

    pub fn contains_point(&self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.x + self.width && py >= self.y && py < self.y + self.height
    }

    pub fn center(&self) -> (i32, i32) {
        (self.x + self.width / 2, self.y + self.height / 2)
    }

    pub fn overlap_area(&self, other: &Rect) -> i64 {
        let x1 = self.x.max(other.x);
        let y1 = self.y.max(other.y);
        let x2 = (self.x + self.width).min(other.x + other.width);
        let y2 = (self.y + self.height).min(other.y + other.height);
        if x2 <= x1 || y2 <= y1 {
            0
        } else {
            (x2 - x1) as i64 * (y2 - y1) as i64
        }
    }
}

/// Normalized rectangle (0..1000 on each axis of the shared display).
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NormRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfo {
    /// Process-local scope. Never accept handles over the wire.
    #[serde(skip)]
    pub window: Option<(isize, u32)>,
    pub id: String,
    pub name: String,
    pub is_primary: bool,
    pub bounds: Rect,
    pub work_area: Rect,
    pub scale_factor: f64,
}

/// In-memory captured frame (never saved to disk, SEE-4).
#[derive(Debug, Clone)]
pub struct ScreenFrame {
    pub display: DisplayInfo,
    /// Full-resolution RGB buffer (3 bytes/pixel) matching `orig_width x orig_height`.
    pub orig_width: u32,
    pub orig_height: u32,
    pub orig_rgb: Vec<u8>,
    /// Downscaled (<=1440px longest side) PNG bytes for LLM transport.
    pub scaled_width: u32,
    pub scaled_height: u32,
    pub png_bytes: Vec<u8>,
    pub captured_at_ms: i64,
}

impl ScreenFrame {
    pub fn norm_to_phys(&self, nx: f64, ny: f64) -> (i32, i32) {
        self.display.bounds.physical_point(nx, ny)
    }

    pub fn phys_to_norm(&self, px: i32, py: i32) -> (f64, f64) {
        let w = self.display.bounds.width.max(1) as f64;
        let h = self.display.bounds.height.max(1) as f64;
        (
            ((px - self.display.bounds.x) as f64 * 1000.0 / w).clamp(0.0, 1000.0),
            ((py - self.display.bounds.y) as f64 * 1000.0 / h).clamp(0.0, 1000.0),
        )
    }

    pub fn data_url(&self) -> String {
        use base64::Engine as _;
        let b64 = base64::engine::general_purpose::STANDARD.encode(&self.png_bytes);
        format!("data:image/png;base64,{b64}")
    }
}

/// Foreground app metadata.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveAppInfo {
    pub hwnd: isize,
    pub pid: u32,
    pub process_name: String,
    pub title: String,
    pub elevated: bool,
}

/// Interactive UI Automation control (name + opaque runtime id + physical bounds).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlInfo {
    pub id: String,
    pub window_id: String,
    pub role: String, // button | switch | link | checkbox | tab | radio | menuitem | listitem
    pub name: String,
    pub bounds: Rect,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<bool>,
    pub can_invoke: bool,
}

/// Focused window & keyboard-input field snapshot.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusInfo {
    pub window_id: String,
    pub hwnd: isize,
    pub pid: u32,
    pub process_name: String,
    pub window_title: String,
    pub frame: Option<Rect>,
    pub visible_frame: Option<Rect>,
    pub field_id: Option<String>,
    pub field_bounds: Option<Rect>,
    pub elevated: bool,
}

/// Declared or inferred effect category (OpenSky `cost.rs` parity).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ActionEffect {
    None,
    Pay,
    Delete,
    Run,
    Send,
    Record,
    Move,
    Agree,
    Unknown,
}

impl ActionEffect {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Pay => "pay",
            Self::Delete => "delete",
            Self::Run => "run",
            Self::Send => "send",
            Self::Record => "record",
            Self::Move => "move",
            Self::Agree => "agree",
            Self::Unknown => "unknown",
        }
    }

    pub fn from_declared(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "none" => Some(Self::None),
            "pay" => Some(Self::Pay),
            "delete" => Some(Self::Delete),
            "run" => Some(Self::Run),
            "send" => Some(Self::Send),
            "move" => Some(Self::Move),
            "agree" => Some(Self::Agree),
            _ => None,
        }
    }

    pub fn is_sensitive(&self) -> bool {
        !matches!(self, Self::None)
    }
}

/// One of OpenSky's 14 desktop actions (plus local-only helpers like `click_ref`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopStep {
    pub action: String,
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
    #[serde(default)]
    pub x2: Option<f64>,
    #[serde(default)]
    pub y2: Option<f64>,
    #[serde(default)]
    pub w: Option<f64>,
    #[serde(default)]
    pub h: Option<f64>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub dy: Option<i32>,
    #[serde(default)]
    pub seconds: Option<u32>,
    #[serde(default)]
    pub effect: Option<String>,
    #[serde(default)]
    pub control_ref: Option<usize>,
}

/// Bar lifecycle state (OpenSky `The bar` parity).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PilotStatus {
    Idle,
    Listening,
    Working,
    Asking,
    Paused,
    Recording,
    Done,
    Reply,
    Error,
}

/// Live overlay drawing command sent to `skydive-overlay` / `pilot-overlay`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum OverlayCommand {
    Clear,
    Pointer {
        x: f64,
        y: f64,
        slow: bool,
    },
    Tap,
    Label {
        x: f64,
        y: f64,
        text: String,
        ttl_ms: u64,
    },
    Box {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        text: Option<String>,
        ttl_ms: u64,
    },
    Line {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        text: Option<String>,
        ttl_ms: u64,
    },
    Numbers {
        items: Vec<NumberBadge>,
        ttl_ms: u64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NumberBadge {
    pub number: usize,
    pub x: f64,
    pub y: f64,
    pub name: String,
    pub role: String,
}

/// Isolated approval dialog payload sent to `pilot-review` window (`ASK-1..12`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PilotReviewRequest {
    pub id: String,
    pub epoch: u64,
    pub action: String,
    pub effect: ActionEffect,
    pub headline: String,
    pub app_name: String,
    pub control_name: Option<String>,
    /// Literal text or shortcut being sent (with hidden characters visible in UI).
    pub exact_text: Option<String>,
    /// Base64 PNG crop around the target point/control.
    pub preview_data_url: Option<String>,
    /// True for pay, delete, run, unknown, or unreadable click targets (disables voice "Allow", ASK-6).
    pub needs_hand: bool,
    /// Timeout in milliseconds (default 24_000 ms, ASK-2).
    pub timeout_ms: u64,
    pub allow_label: String,
    pub deny_label: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReviewDecision {
    Allow,
    Deny,
    Stop,
    Timeout,
}

/// Saved local workflow record.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PilotWorkflow {
    pub id: String,
    pub name: String,
    pub steps: Vec<String>,
    pub fields: Vec<String>,
    pub uses_states: bool,
    pub created_at: String,
    pub updated_at: String,
}

/// Computer Check diagnostic probe result (`PERM-6`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticProbe {
    pub id: String,
    pub label: String,
    pub ok: bool,
    pub detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

/// Snapshot of current Pilot state for UI sync.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PilotStateSnapshot {
    pub status: PilotStatus,
    pub epoch: u64,
    pub status_text: String,
    pub reply_text: Option<String>,
    pub last_request: Option<String>,
    pub paused_reason: Option<String>,
    pub can_carry_on: bool,
    pub live_active: bool,
    pub live_input_rate: u32,
    pub live_provider_label: Option<String>,
    pub active_display: Option<DisplayInfo>,
    pub pinned_window_title: Option<String>,
    pub recording_seconds: Option<u32>,
    pub pending_review: Option<PilotReviewRequest>,
    pub learning_workflow: Option<String>,
    pub learning_step_count: usize,
    pub round: u32,
}

/// Realtime events emitted by PilotEngine to Socket.IO & Tauri windows.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "camelCase")]
pub enum PilotEvent {
    State(PilotStateSnapshot),
    Overlay {
        display: DisplayInfo,
        command: OverlayCommand,
    },
    Review(Option<PilotReviewRequest>),
    BarAction {
        action: String, // "show" | "hide" | "focus"
        #[serde(default)]
        data: Value,
    },
}
