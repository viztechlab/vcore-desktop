//! Built-in zero-latency local commands, canonical key-chord normalization,
//! allowlisted app/folder mapping, standalone voice stop detection, and AI batch validation
//! (RUN-1, RUN-2, CMD-1..8, VOICE-12).

use crate::types::{ActionEffect, DesktopStep};
use anyhow::{anyhow, Result};
use regex::Regex;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

pub const MAX_BATCH_STEPS: usize = 8;
pub const MAX_ROUNDS: u32 = 50;

pub const ALLOWED_FOLDERS: &[&str] = &["desktop", "downloads", "documents", "pictures", "videos"];
pub const ALLOWED_APPS: &[&str] = &[
    "calendar",
    "mail",
    "calculator",
    "notes",
    "files",
    "browser",
    "settings",
    "music",
    "camera",
    "spotify",
    "chrome",
    "youtube",
    "edge",
    "slack",
    "discord",
    "textedit",
    "notepad",
    "vscode",
    "word",
    "excel",
    "teams",
    "terminal",
];

pub const DESKTOP_ACTIONS: &[&str] = &[
    "open",
    "move",
    "click",
    "double_click",
    "right_click",
    "drag",
    "scroll",
    "press",
    "type",
    "label",
    "box",
    "line",
    "copy_region",
    "record",
    "wait",
];

/// Local intent recognized directly on-device without calling any LLM.
#[derive(Debug, Clone, PartialEq)]
pub enum LocalIntent {
    Step(DesktopStep),
    Screenshot,
    ShowNumbers,
    HideNumbers,
    ClickNumber(usize),
    PointTo(String),
    UseThisWindow,
    ClearWindowPin,
    WorkflowCommand(String),
    StopSession,
}

pub fn canonical_app_name(raw: &str) -> String {
    let cleaned = raw
        .trim()
        .to_ascii_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let cleaned = cleaned.strip_suffix(".app").unwrap_or(&cleaned);
    match cleaned {
        "safari" | "web browser" | "default browser" | "peramban" => "browser".into(),
        "google chrome" => "chrome".into(),
        "you tube" | "youtube di chrome" | "youtube in chrome" => "youtube".into(),
        "microsoft edge" => "edge".into(),
        "microsoft word" => "word".into(),
        "microsoft excel" => "excel".into(),
        "microsoft teams" => "teams".into(),
        "visual studio code" | "vs code" => "vscode".into(),
        "finder" | "file explorer" | "berkas" => "files".into(),
        "system settings" | "system preferences" | "pengaturan" => "settings".into(),
        "photo booth" | "kamera" => "camera".into(),
        "apple music" | "musik" => "music".into(),
        "kalkulator" => "calculator".into(),
        "catatan" => "notepad".into(),
        "unduhan" => "downloads".into(),
        "dokumen" => "documents".into(),
        "gambar" => "pictures".into(),
        "video" => "videos".into(),
        other => other.to_string(),
    }
}

pub fn is_allowed_open_target(name: &str) -> bool {
    let c = canonical_app_name(name);
    ALLOWED_FOLDERS.contains(&c.as_str()) || ALLOWED_APPS.contains(&c.as_str())
}

fn chord_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)^(?:(?:primary|ctrl|alt|shift|meta)\+){0,4}(?:[a-z0-9,./=\[\]-]|space|enter|tab|escape|backspace|delete|home|end|left|right|up|down|pageup|pagedown)$",
        )
        .expect("valid chord regex")
    })
}

pub fn normalize_shortcut(raw: &str) -> String {
    let cleaned = raw
        .trim()
        .to_ascii_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let joined = cleaned
        .split('+')
        .map(|part| map_key_alias(part.trim()))
        .collect::<Vec<_>>()
        .join("+");
    joined
}

fn map_key_alias(part: &str) -> &str {
    match part {
        "control" | "ctl" => "ctrl",
        "cmd" | "command" => "primary",
        "win" | "windows" | "super" | "os" | "gui" => "meta",
        "option" | "opt" => "alt",
        "return" | "cr" => "enter",
        "esc" => "escape",
        "del" => "delete",
        "bs" => "backspace",
        "spacebar" | "space bar" => "space",
        "arrowup" | "arrow_up" | "arrow up" => "up",
        "arrowdown" | "arrow_down" | "arrow down" => "down",
        "arrowleft" | "arrow_left" | "arrow left" => "left",
        "arrowright" | "arrow_right" | "arrow right" => "right",
        "pgup" | "page_up" | "page up" | "prior" => "pageup",
        "pgdn" | "page_down" | "page down" | "next" => "pagedown",
        "equal" | "equals" => "=",
        "minus" | "dash" | "hyphen" => "-",
        "comma" => ",",
        "period" | "dot" => ".",
        "slash" | "forwardslash" => "/",
        "bracketleft" | "leftbracket" => "[",
        "bracketright" | "rightbracket" => "]",
        other => other,
    }
}

pub fn is_valid_chord(chord: &str) -> bool {
    chord_regex().is_match(chord)
}

/// Strip wake/polite prefixes (`Hey Pilot`, `Hey Opensky`, `please`, `tolong`, `can you`).
pub fn strip_polite_prefix(input: &str) -> String {
    static PREF_RE: OnceLock<Regex> = OnceLock::new();
    let re = PREF_RE.get_or_init(|| {
        Regex::new(
            r"(?i)^(?:(?:hey|hai|halo),?\s+)?(?:vcore\s+)?(?:pilot|open\s*sky)[,.!]?\s+|^(?:please|tolong),?\s+|^(?:(?:please|tolong),?\s+)?(?:can|could)\s+you\s+",
        )
        .unwrap()
    });
    let mut s = input.trim().to_string();
    for _ in 0..3 {
        let next = re.replace(&s, "").trim().to_string();
        if next == s {
            break;
        }
        s = next;
    }
    s
}

fn normalize_spoken(input: &str) -> String {
    let stripped = strip_polite_prefix(input);
    let cleaned = stripped
        .trim()
        .trim_end_matches(['.', '!', '?', '。', '！', '？'])
        .trim()
        .to_ascii_lowercase();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed
        .strip_suffix(" please")
        .or_else(|| collapsed.strip_suffix(", please"))
        .or_else(|| collapsed.strip_suffix(" ya"))
        .or_else(|| collapsed.strip_suffix(" dong"))
        .unwrap_or(&collapsed)
        .trim()
        .to_string()
}

/// Standalone local voice stop phrases across English, Indonesian, and major languages (VOICE-12).
pub fn is_standalone_stop_command(input: &str) -> bool {
    let s = normalize_spoken(input);
    matches!(
        s.as_str(),
        "stop"
            | "stop listening"
            | "stop pilot"
            | "berhenti"
            | "stop dong"
            | "cukup"
            | "batal"
            | "cancel"
            | "para"
            | "detente"
            | "arrête"
            | "halt"
            | "stopp"
            | "停止"
            | "停下"
            | "止めて"
            | "멈춰"
            | "توقف"
            | "रुको"
    )
}

/// Stateful local matcher remembering the last local scroll for 15s (`"a little more"`, CMD-5).
#[derive(Debug, Default)]
pub struct LocalCommandMatcher {
    last_scroll: Option<(Instant, i32)>,
}

impl LocalCommandMatcher {
    pub fn reset(&mut self) {
        self.last_scroll = None;
    }

    pub fn record_completed_scroll(&mut self, dy: i32) {
        if dy != 0 {
            self.last_scroll = Some((Instant::now(), dy.signum()));
        }
    }

    pub fn match_input(&mut self, raw: &str, numbers_active: bool) -> Option<LocalIntent> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return None;
        }

        // 1. Literal `type <text>` preserves exact casing & spacing (CMD-4).
        if let Some(rest) = trimmed
            .strip_prefix("type ")
            .or_else(|| trimmed.strip_prefix("Type "))
            .or_else(|| trimmed.strip_prefix("ketik "))
            .or_else(|| trimmed.strip_prefix("Ketik "))
        {
            if !rest.trim().is_empty() {
                self.reset();
                return Some(LocalIntent::Step(DesktopStep {
                    action: "type".into(),
                    x: None,
                    y: None,
                    x2: None,
                    y2: None,
                    w: None,
                    h: None,
                    text: Some(rest.to_string()),
                    dy: None,
                    seconds: None,
                    effect: Some("none".into()),
                    control_ref: None,
                }));
            }
        }

        // 2. Literal `label <text>` shows a temporary screen label immediately.
        if let Some(rest) = trimmed
            .strip_prefix("label ")
            .or_else(|| trimmed.strip_prefix("Label "))
        {
            if !rest.trim().is_empty() {
                self.reset();
                return Some(LocalIntent::Step(DesktopStep {
                    action: "label".into(),
                    x: Some(500.0),
                    y: Some(400.0),
                    x2: None,
                    y2: None,
                    w: None,
                    h: None,
                    text: Some(rest.trim().to_string()),
                    dy: None,
                    seconds: None,
                    effect: Some("none".into()),
                    control_ref: None,
                }));
            }
        }

        // 3. Workflow commands are strictly reserved & never forwarded to an AI (FLOW-1).
        let unprefixed = strip_polite_prefix(trimmed);
        let lower_unpref = unprefixed.to_ascii_lowercase();
        if lower_unpref.starts_with("save workflow")
            || lower_unpref.starts_with("run workflow")
            || lower_unpref.starts_with("delete workflow")
            || lower_unpref.starts_with("list workflows")
            || lower_unpref.starts_with("learn workflow")
            || lower_unpref.starts_with("review workflow")
            || lower_unpref.starts_with("cancel workflow")
        {
            self.reset();
            return Some(LocalIntent::WorkflowCommand(unprefixed));
        }

        let spoken = normalize_spoken(trimmed);

        // 4. Follow-up scroll within 15 seconds (CMD-5).
        if let Some((at, dir)) = self.last_scroll {
            if at.elapsed() < Duration::from_secs(15)
                && matches!(
                    spoken.as_str(),
                    "a little more"
                        | "a bit more"
                        | "scroll a little more"
                        | "lebih lagi"
                        | "sedikit lagi"
                        | "lagi"
                )
            {
                return Some(LocalIntent::Step(DesktopStep {
                    action: "scroll".into(),
                    x: None,
                    y: None,
                    x2: None,
                    y2: None,
                    w: None,
                    h: None,
                    text: None,
                    dy: Some(dir * 200),
                    seconds: None,
                    effect: Some("none".into()),
                    control_ref: None,
                }));
            }
        }

        // 5. Numbers mode (`show numbers`, `hide numbers`, `click 7`).
        if matches!(
            spoken.as_str(),
            "show numbers" | "number buttons" | "tampilkan nomor" | "lihat nomor"
        ) {
            self.reset();
            return Some(LocalIntent::ShowNumbers);
        }
        if matches!(
            spoken.as_str(),
            "hide numbers" | "clear numbers" | "sembunyikan nomor"
        ) {
            self.reset();
            return Some(LocalIntent::HideNumbers);
        }
        if numbers_active {
            if let Some(num_str) = spoken
                .strip_prefix("click ")
                .or_else(|| spoken.strip_prefix("klik "))
                .or_else(|| spoken.strip_prefix("press "))
            {
                if let Ok(n) = num_str.trim().parse::<usize>() {
                    if (1..=48).contains(&n) {
                        self.reset();
                        return Some(LocalIntent::ClickNumber(n));
                    }
                }
            }
        }

        // 6. One window only (`use this window` / `all windows`).
        if matches!(spoken.as_str(), "use this window" | "pakai jendela ini") {
            self.reset();
            return Some(LocalIntent::UseThisWindow);
        }
        if matches!(
            spoken.as_str(),
            "all windows" | "unlock window" | "semua jendela"
        ) {
            self.reset();
            return Some(LocalIntent::ClearWindowPin);
        }

        // 7. Local pointing (`point to <Button>` / `tunjuk <Tombol>`).
        for prefix in [
            "point to the ",
            "point to ",
            "show me the ",
            "where is the ",
            "tunjuk tombol ",
            "tunjuk ",
        ] {
            if let Some(rest) = spoken.strip_prefix(prefix) {
                let target = rest
                    .trim_end_matches(" button")
                    .trim_end_matches(" icon")
                    .trim_end_matches(" tab")
                    .trim();
                if !target.is_empty() && !target.contains(" and ") && !target.contains(" dan ") {
                    self.reset();
                    return Some(LocalIntent::PointTo(target.to_string()));
                }
            }
        }

        // 8. Screenshot & screen recording (`screenshot`, `record 5`).
        if matches!(
            spoken.as_str(),
            "screenshot"
                | "take a screenshot"
                | "take screenshot"
                | "tangkapan layar"
                | "ambil screenshot"
        ) {
            self.reset();
            return Some(LocalIntent::Screenshot);
        }
        static REC_RE: OnceLock<Regex> = OnceLock::new();
        let rec_re = REC_RE.get_or_init(|| {
            Regex::new(r"^(?:record|rekam)\s+(\d+)(?:\s+(?:seconds?|detik))?$").unwrap()
        });
        if let Some(cap) = rec_re.captures(&spoken) {
            if let Ok(secs) = cap[1].parse::<u32>() {
                if (1..=15).contains(&secs) {
                    self.reset();
                    return Some(LocalIntent::Step(DesktopStep {
                        action: "record".into(),
                        x: None,
                        y: None,
                        x2: None,
                        y2: None,
                        w: None,
                        h: None,
                        text: None,
                        dy: None,
                        seconds: Some(secs),
                        effect: Some("record".into()),
                        control_ref: None,
                    }));
                }
            }
        }

        // 9. Open allowlisted app or folder (`open calculator`, `open downloads`, `buka chrome`).
        static OPEN_RE: OnceLock<Regex> = OnceLock::new();
        let open_re = OPEN_RE.get_or_init(|| {
            Regex::new(
                r"^(?:open|buka)(?:\s+up)?\s+(?:(?:my|the)\s+)?([a-z ]+?)(?:\s+(app|folder))?$",
            )
            .unwrap()
        });
        if let Some(cap) = open_re.captures(&spoken) {
            let name = canonical_app_name(&cap[1]);
            let kind = cap.get(2).map(|m| m.as_str());
            let ok = (kind != Some("app") && ALLOWED_FOLDERS.contains(&name.as_str()))
                || (kind != Some("folder") && ALLOWED_APPS.contains(&name.as_str()));
            if ok {
                self.reset();
                return Some(LocalIntent::Step(DesktopStep {
                    action: "open".into(),
                    x: None,
                    y: None,
                    x2: None,
                    y2: None,
                    w: None,
                    h: None,
                    text: Some(name),
                    dy: None,
                    seconds: None,
                    effect: Some("none".into()),
                    control_ref: None,
                }));
            }
        }

        // 10. Scroll commands (English, Indonesian, Chinese, Spanish, etc.).
        static SCROLL_RE: OnceLock<Regex> = OnceLock::new();
        let scroll_re = SCROLL_RE.get_or_init(|| {
            Regex::new(
                r"^(?:scroll|gulir)(?:\s+(?:a\s+bit|a\s+little|sedikit))?\s+(down|up|ke\s+bawah|bawah|ke\s+atas|atas)(?:\s+(?:(\d+)|again|more|(?:a\s+bit|a\s+little(?:\s+bit)?|sedikit)(?:\s+more)?))?$",
            )
            .unwrap()
        });
        if let Some(cap) = scroll_re.captures(&spoken) {
            let down = matches!(&cap[1], "down" | "ke bawah" | "bawah");
            let amt = cap
                .get(2)
                .and_then(|m| m.as_str().parse::<i32>().ok())
                .unwrap_or(
                    if spoken.contains("bit")
                        || spoken.contains("little")
                        || spoken.contains("sedikit")
                    {
                        200
                    } else {
                        600
                    },
                )
                .clamp(1, 3000);
            let dy = if down { amt } else { -amt };
            return Some(LocalIntent::Step(DesktopStep {
                action: "scroll".into(),
                x: None,
                y: None,
                x2: None,
                y2: None,
                w: None,
                h: None,
                text: None,
                dy: Some(dy),
                seconds: None,
                effect: Some("none".into()),
                control_ref: None,
            }));
        }
        if matches!(
            spoken.as_str(),
            "往下滑" | "向下滚动" | "desplázate hacia abajo" | "desplazate hacia abajo"
        ) {
            return Some(LocalIntent::Step(DesktopStep {
                action: "scroll".into(),
                x: None,
                y: None,
                x2: None,
                y2: None,
                w: None,
                h: None,
                text: None,
                dy: Some(600),
                seconds: None,
                effect: Some("none".into()),
                control_ref: None,
            }));
        }
        if matches!(
            spoken.as_str(),
            "往上滑" | "向上滚动" | "desplázate hacia arriba" | "desplazate hacia arriba"
        ) {
            return Some(LocalIntent::Step(DesktopStep {
                action: "scroll".into(),
                x: None,
                y: None,
                x2: None,
                y2: None,
                w: None,
                h: None,
                text: None,
                dy: Some(-600),
                seconds: None,
                effect: Some("none".into()),
                control_ref: None,
            }));
        }

        // 11. Built-in phrase shortcuts (browser, editing, window switching).
        let phrase_chord = match spoken.as_str() {
            "scroll to top" | "scroll to the top" | "ke paling atas" => Some("primary+home"),
            "scroll to bottom" | "scroll to the bottom" | "ke paling bawah" => Some("primary+end"),
            "new tab" | "open a new tab" | "tab baru" => Some("primary+t"),
            "close tab" | "tutup tab" => Some("primary+w"),
            "next tab" | "tab berikutnya" => Some("ctrl+tab"),
            "previous tab" | "tab sebelumnya" => Some("ctrl+shift+tab"),
            "reopen tab" | "reopen closed tab" => Some("primary+shift+t"),
            "go back" | "kembali" => Some("alt+left"),
            "go forward" | "maju" => Some("alt+right"),
            "refresh" | "reload" | "reload page" | "muat ulang" => Some("primary+r"),
            "find on page" | "cari di halaman" => Some("primary+f"),
            "zoom in" | "perbesar" => Some("primary+="),
            "zoom out" | "perkecil" => Some("primary+-"),
            "reset zoom" => Some("primary+0"),
            "select all" | "pilih semua" => Some("primary+a"),
            "copy" | "copy selection" | "salin" => Some("primary+c"),
            "paste" | "tempel" => Some("primary+v"),
            "cut" | "cut selection" | "potong" => Some("primary+x"),
            "undo" => Some("primary+z"),
            "redo" => Some("primary+y"),
            "bold" | "bold the selection" => Some("primary+b"),
            "italic" | "italicize" => Some("primary+i"),
            "switch apps" | "ganti aplikasi" => Some("alt+tab"),
            _ => None,
        };
        if let Some(chord) = phrase_chord {
            self.reset();
            return Some(LocalIntent::Step(DesktopStep {
                action: "press".into(),
                x: None,
                y: None,
                x2: None,
                y2: None,
                w: None,
                h: None,
                text: Some(chord.into()),
                dy: None,
                seconds: None,
                effect: Some("none".into()),
                control_ref: None,
            }));
        }

        // 12. Direct pointer click commands.
        let click_action = match spoken.as_str() {
            "click" | "klik" => Some("click"),
            "double click" | "klik dua kali" => Some("double_click"),
            "right click" | "klik kanan" => Some("right_click"),
            _ => None,
        };
        if let Some(act) = click_action {
            self.reset();
            return Some(LocalIntent::Step(DesktopStep {
                action: act.into(),
                x: None,
                y: None,
                x2: None,
                y2: None,
                w: None,
                h: None,
                text: None,
                dy: None,
                seconds: None,
                effect: Some("none".into()),
                control_ref: None,
            }));
        }

        // 13. Explicit `press <chord>` (`press primary+a`, `press ctrl+shift+t`, `press enter`).
        if let Some(rest) = spoken
            .strip_prefix("press ")
            .or_else(|| spoken.strip_prefix("tekan "))
        {
            // "press next" means a Next button on screen, not PageDown (CMD-7).
            if matches!(rest.trim(), "next" | "prior") {
                return None;
            }
            let norm = normalize_shortcut(&rest.replace('-', "+"));
            let final_chord = if !norm.contains('+') && norm.contains(' ') {
                let mut words: Vec<&str> = norm.split_whitespace().collect();
                let mut mods = Vec::new();
                while mods.len() < 4 && words.len() > 1 {
                    let k = map_key_alias(words[0]);
                    if matches!(k, "primary" | "ctrl" | "alt" | "shift" | "meta") {
                        mods.push(k.to_string());
                        words.remove(0);
                    } else {
                        break;
                    }
                }
                mods.push(map_key_alias(&words.join(" ")).to_string());
                mods.join("+")
            } else {
                norm
            };
            if is_valid_chord(&final_chord) {
                self.reset();
                return Some(LocalIntent::Step(DesktopStep {
                    action: "press".into(),
                    x: None,
                    y: None,
                    x2: None,
                    y2: None,
                    w: None,
                    h: None,
                    text: Some(final_chord),
                    dy: None,
                    seconds: None,
                    effect: Some("none".into()),
                    control_ref: None,
                }));
            }
        }

        None
    }
}

/// Strictly validate an entire AI-generated batch of 1..=8 `desktop` steps before running step 1 (RUN-2).
pub fn validate_ai_batch(steps: &[DesktopStep]) -> Result<()> {
    if steps.is_empty() || steps.len() > MAX_BATCH_STEPS {
        return Err(anyhow!(
            "Expected 1–{MAX_BATCH_STEPS} steps per desktop call, got {}.",
            steps.len()
        ));
    }
    for (idx, step) in steps.iter().enumerate() {
        let n = idx + 1;
        if !DESKTOP_ACTIONS.contains(&step.action.as_str()) {
            return Err(anyhow!("Step {n}: unsupported action `{}`.", step.action));
        }
        let eff = step
            .effect
            .as_deref()
            .and_then(ActionEffect::from_declared)
            .ok_or_else(|| {
                anyhow!("Step {n}: missing or invalid `effect` (must be none|pay|delete|run|send|move|agree).")
            })?;
        let _ = eff;
        if step.action == "scroll" && step.x.is_some() != step.y.is_some() {
            return Err(anyhow!(
                "Step {n}: scroll requires both x and y or neither."
            ));
        }
        if step.control_ref.is_some()
            && (step.action != "click"
                || step.control_ref == Some(0)
                || step.x.is_some()
                || step.y.is_some())
        {
            return Err(anyhow!(
                "Step {n}: expected plain click by reference without coordinates."
            ));
        }

        match step.action.as_str() {
            "open" => {
                let target = step
                    .text
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| {
                        anyhow!("Step {n}: `open` requires `text` app or folder name.")
                    })?;
                if !is_allowed_open_target(target) {
                    return Err(anyhow!(
                        "Step {n}: `{target}` is not on the allowed app/folder list."
                    ));
                }
            }
            "move" | "click" | "double_click" | "right_click" => {
                if step.control_ref.is_some() {
                    if steps.len() > 1 {
                        return Err(anyhow!(
                            "Step {n}: clicking by `controlRef` must be the only step in the batch."
                        ));
                    }
                } else {
                    validate_coord(n, "x", step.x)?;
                    validate_coord(n, "y", step.y)?;
                }
            }
            "drag" => {
                validate_coord(n, "x", step.x)?;
                validate_coord(n, "y", step.y)?;
                validate_coord(n, "x2", step.x2)?;
                validate_coord(n, "y2", step.y2)?;
            }
            "scroll" => {
                let dy = step
                    .dy
                    .ok_or_else(|| anyhow!("Step {n}: `scroll` requires integer `dy`."))?;
                if !(-3000..=3000).contains(&dy) || dy == 0 {
                    return Err(anyhow!(
                        "Step {n}: `dy` must be a non-zero integer in -3000..=3000."
                    ));
                }
                if let Some(x) = step.x {
                    validate_coord(n, "x", Some(x))?;
                }
                if let Some(y) = step.y {
                    validate_coord(n, "y", Some(y))?;
                }
            }
            "press" => {
                let raw = step
                    .text
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| anyhow!("Step {n}: `press` requires shortcut `text`."))?;
                let norm = normalize_shortcut(raw);
                if !is_valid_chord(&norm) {
                    return Err(anyhow!("Step {n}: unsupported key chord `{raw}`."));
                }
            }
            "type" => {
                let t = step
                    .text
                    .as_deref()
                    .ok_or_else(|| anyhow!("Step {n}: `type` requires `text`."))?;
                if t.is_empty() || t.chars().count() > 5000 {
                    return Err(anyhow!("Step {n}: `type` text must be 1–5000 characters."));
                }
            }
            "label" => {
                validate_coord(n, "x", step.x)?;
                validate_coord(n, "y", step.y)?;
                if step.text.as_deref().map(str::trim).unwrap_or("").is_empty() {
                    return Err(anyhow!("Step {n}: `label` requires `text`."));
                }
            }
            "box" | "line" => {
                validate_coord(n, "x", step.x)?;
                validate_coord(n, "y", step.y)?;
                validate_dim(n, "w", step.w)?;
                validate_dim(n, "h", step.h)?;
            }
            "copy_region" => {
                validate_coord(n, "x", step.x)?;
                validate_coord(n, "y", step.y)?;
                validate_dim(n, "w", step.w)?;
                validate_dim(n, "h", step.h)?;
            }
            "record" => {
                let s = step.seconds.unwrap_or(0);
                if !(1..=15).contains(&s) {
                    return Err(anyhow!("Step {n}: `record` seconds must be 1..=15."));
                }
            }
            "wait" => {}
            _ => {}
        }
    }
    Ok(())
}

fn validate_coord(step_num: usize, field: &str, v: Option<f64>) -> Result<()> {
    let val = v.ok_or_else(|| anyhow!("Step {step_num}: missing `{field}` coordinate."))?;
    if !val.is_finite() || !(0.0..=1000.0).contains(&val) {
        return Err(anyhow!("Step {step_num}: `{field}` must be in 0..=1000."));
    }
    Ok(())
}

fn validate_dim(step_num: usize, field: &str, v: Option<f64>) -> Result<()> {
    let val = v.ok_or_else(|| anyhow!("Step {step_num}: missing `{field}` dimension."))?;
    if !val.is_finite() || val <= 0.0 || val > 1000.0 {
        return Err(anyhow!("Step {step_num}: `{field}` must be in (0, 1000]."));
    }
    Ok(())
}

/// Split an AI batch before any click that follows an earlier mutating step (RUN-2 / ACT-13):
/// a click needs a fresh screen capture taken after the preceding change.
pub fn split_up_to_next_look(steps: &[DesktopStep]) -> (&[DesktopStep], Option<String>) {
    let mut mutated = false;
    for (idx, s) in steps.iter().enumerate() {
        if mutated && s.action.contains("click") {
            return (
                &steps[..idx],
                Some(format!(
                    "Step {} and later were held back. A click requires a fresh screenshot after the previous change. Inspect the updated screen and decide again.",
                    idx + 1
                )),
            );
        }
        if s.action.contains("click")
            || matches!(s.action.as_str(), "type" | "press" | "scroll" | "open")
        {
            mutated = true;
        }
    }
    (steps, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_english_and_indonesian_local_commands() {
        let mut m = LocalCommandMatcher::default();
        assert!(matches!(
            m.match_input("Hey Pilot, scroll down", false),
            Some(LocalIntent::Step(DesktopStep { action, dy: Some(600), .. })) if action == "scroll"
        ));
        m.record_completed_scroll(600);
        assert!(matches!(
            m.match_input("a little more", false),
            Some(LocalIntent::Step(DesktopStep { action, dy: Some(200), .. })) if action == "scroll"
        ));
        assert!(matches!(
            m.match_input("buka chrome", false),
            Some(LocalIntent::Step(DesktopStep { action, text: Some(t), .. })) if action == "open" && t == "chrome"
        ));
        for input in [
            "buka YouTube",
            "tolong buka You Tube",
            "open YouTube in Chrome",
        ] {
            assert!(matches!(m.match_input(input, false),
                Some(LocalIntent::Step(DesktopStep { action, text: Some(t), .. })) if action == "open" && t == "youtube"));
        }
        assert!(m.match_input("open youtube and delete", false).is_none());
        assert!(matches!(
            m.match_input("show numbers", false),
            Some(LocalIntent::ShowNumbers)
        ));
        assert!(matches!(
            m.match_input("click 7", true),
            Some(LocalIntent::ClickNumber(7))
        ));
        assert!(m.match_input("click 7", false).is_none());
        assert!(is_standalone_stop_command("Berhenti!"));
        assert!(is_standalone_stop_command("Stop listening"));
        assert!(!is_standalone_stop_command("stop the video"));
    }

    #[test]
    fn scroll_targets_and_amounts() {
        let mut m = LocalCommandMatcher::default();
        for (cmd, amount) in [
            ("scroll down again", 600),
            ("scroll up a little bit more", -200),
            ("gulir ke atas", -600),
            ("scroll down 123", 123),
        ] {
            let Some(LocalIntent::Step(mut step)) = m.match_input(cmd, false) else {
                panic!("{cmd}")
            };
            assert_eq!(step.dy, Some(amount));
            step.x = Some(20.);
            assert!(validate_ai_batch(&[step.clone()]).is_err());
            step.y = Some(1000.);
            assert!(validate_ai_batch(&[step]).is_ok());
        }
        let r = crate::types::Rect {
            x: -1920,
            y: -100,
            width: 1920,
            height: 1080,
        };
        assert_eq!(r.physical_point(1000., 1000.), (-1, 979));
    }

    #[test]
    fn rejects_invalid_batches_and_splits_second_click() {
        let bad = vec![DesktopStep {
            action: "open".into(),
            x: None,
            y: None,
            x2: None, y2: None, w: None,
            h: None,
            text: Some("powershell.exe -c whoami".into()),
            dy: None,
            seconds: None,
            effect: Some("none".into()),
            control_ref: None,
        }];
        assert!(validate_ai_batch(&bad).is_err());

        let two_clicks = vec![
            DesktopStep {
                action: "click".into(),
                x: Some(100.0),
                y: Some(100.0),
                x2: None, y2: None, w: None,
                h: None,
                text: None,
                dy: None,
                seconds: None,
                effect: Some("none".into()),
                control_ref: None,
            },
            DesktopStep {
                action: "click".into(),
                x: Some(200.0),
                y: Some(200.0),
                x2: None, y2: None, w: None,
                h: None,
                text: None,
                dy: None,
                seconds: None,
                effect: Some("none".into()),
                control_ref: None,
            },
        ];
        assert!(validate_ai_batch(&two_clicks).is_ok());
        let (head, note) = split_up_to_next_look(&two_clicks);
        assert_eq!(head.len(), 1);
        assert!(note.is_some());
    }
}
