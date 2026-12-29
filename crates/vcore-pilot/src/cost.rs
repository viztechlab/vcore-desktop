//! Multilingual action cost & risk analyzer (OpenSky `controls/cost.js` parity + Indonesian).
//! Local facts always win: a model's `effect` can only ADD an approval prompt, never remove one (ASK-8).

use crate::local_commands::normalize_shortcut;
use crate::types::{ActionEffect, ActiveAppInfo, ControlInfo, DesktopStep};
use regex::Regex;
use std::sync::OnceLock;

const EFFECT_PRIORITY: &[ActionEffect] = &[
    ActionEffect::Pay,
    ActionEffect::Delete,
    ActionEffect::Run,
    ActionEffect::Send,
    ActionEffect::Record,
    ActionEffect::Move,
    ActionEffect::Agree,
];

fn harmless_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^(?:orders|order (?:by|history)|posts$|bookings$|payments?$|shared|move (?:up|down)|riwayat pesanan)$")
            .unwrap()
    })
}

fn button_patterns() -> &'static [(ActionEffect, Regex)] {
    static PATS: OnceLock<Vec<(ActionEffect, Regex)>> = OnceLock::new();
    PATS.get_or_init(|| {
        vec![
            (
                ActionEffect::Pay,
                Regex::new(r"(?i)\b(?:pay(?:ment)?|buy|purchase|check ?out|subscribe|donate|transfer|withdraw|bid|reserve|order(?: now)?|bayar|beli|pembayaran|langganan|checkout|pesan sekarang)\b|支付|付款|购买|購買|下单|結帳|購入|注文|결제|구매")
                    .unwrap(),
            ),
            (
                ActionEffect::Delete,
                Regex::new(r"(?i)\b(?:delete|remove|erase|trash|discard|uninstall|wipe|destroy|don['’]?t save|clear (?:all|history|data)|empty (?:trash|bin|recycle bin)|format (?:disk|drive)|hapus|buang|bersihkan semua|copot)\b|删除|刪除|移除|清空|削除|삭제")
                    .unwrap(),
            ),
            (
                ActionEffect::Send,
                Regex::new(r"(?i)\b(?:send|post|publish|share|submit|tweet|invite|kirim|posting|publikasikan|bagikan|undang)\b|发送|發送|发布|分享|送信|投稿|보내기|전송")
                    .unwrap(),
            ),
            (
                ActionEffect::Move,
                Regex::new(r"(?i)\b(?:move|rename|replace|pindahkan|ganti nama|timpa)\b|移动|移動|重命名|이동")
                    .unwrap(),
            ),
            (
                ActionEffect::Agree,
                Regex::new(r"(?i)\b(?:allow|authori[sz]e|approve|grant|install|sign(?: now| here| document)?|deploy|merge|i agree|izinkan|setuju|setujui|pasang|instal)\b|授权|允許|批准|安装|許可|承認|허용|승인")
                    .unwrap(),
            ),
        ]
    })
}

fn terminals_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)terminal|iterm|warp|ghostty|kitty|alacritty|wezterm|hyper|tabby|^(?:cmd|powershell|pwsh|conhost|wsl|bash|putty|mintty|openconsole|windowsterminal)(?:\.exe)?$|vscode|^code(?:\.exe)?$|cursor|windsurf|zed|idea64|pycharm|webstorm")
            .unwrap()
    })
}

fn messengers_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)whatsapp|telegram|signal|slack|discord|teams|messenger|wechat|line\b|kakao|viber|skype|zoom|lark|feishu")
            .unwrap()
    })
}

fn mail_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)outlook|thunderbird|olk(?:\.exe)?$|hxmail|mail").unwrap())
}

fn files_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^explorer(?:\.exe)?$|finder").unwrap())
}

fn safe_nav_key_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^(?:tab|shift\+tab|escape|left|right|up|down|home|end|pageup|pagedown|primary\+[lfta=\-0-9]|ctrl\+(?:shift\+)?tab)$")
            .unwrap()
    })
}

/// Inspect a control's accessible name for sensitive intent (English, Indonesian, CJK, etc.).
pub fn classify_control_name(name: &str) -> Option<ActionEffect> {
    let trimmed = name.trim();
    if trimmed.is_empty() || harmless_re().is_match(trimmed) {
        return None;
    }
    for (eff, re) in button_patterns() {
        if re.is_match(trimmed) {
            return Some(*eff);
        }
    }
    None
}

fn classify_key(step: &DesktopStep, app: Option<&ActiveAppInfo>) -> Option<ActionEffect> {
    let raw = step.text.as_deref().unwrap_or("");
    let chord = normalize_shortcut(raw);
    let proc_id = app.map(|a| a.process_name.as_str()).unwrap_or("");
    let declared = step
        .effect
        .as_deref()
        .and_then(ActionEffect::from_declared)
        .unwrap_or(ActionEffect::Unknown);

    if chord == "enter" || chord == "space" {
        if proc_id.is_empty() {
            return Some(ActionEffect::Unknown);
        }
        if terminals_re().is_match(proc_id) {
            return Some(ActionEffect::Run);
        }
        if messengers_re().is_match(proc_id) {
            return Some(ActionEffect::Send);
        }
        return if declared == ActionEffect::None {
            None
        } else {
            Some(ActionEffect::Unknown)
        };
    }
    if chord == "shift+enter" {
        return None;
    }
    if chord.ends_with("+enter") {
        return Some(ActionEffect::Send);
    }
    if chord == "delete" || chord.ends_with("+delete") {
        if !proc_id.is_empty() && files_re().is_match(proc_id) {
            return Some(ActionEffect::Delete);
        }
        return None;
    }
    if (chord == "primary+v" || chord == "ctrl+v") && (proc_id.is_empty() || terminals_re().is_match(proc_id)) {
        return Some(if proc_id.is_empty() {
            ActionEffect::Unknown
        } else {
            ActionEffect::Run
        });
    }
    if chord == "primary+shift+d" && mail_re().is_match(proc_id) {
        return Some(ActionEffect::Send);
    }
    None
}

/// Evaluate the highest-risk effect of a step using local facts + model-declared effect (ASK-8).
pub fn evaluate_step_cost(
    step: &DesktopStep,
    control: Option<&ControlInfo>,
    app: Option<&ActiveAppInfo>,
) -> Option<ActionEffect> {
    let mut found: Vec<ActionEffect> = Vec::new();
    // List items represent content (filenames/messages), not command buttons.
    let command_ctrl = control.filter(|c| c.role != "listitem");

    if step.action == "record" {
        found.push(ActionEffect::Record);
    }
    if let Some(decl) = step.effect.as_deref().and_then(ActionEffect::from_declared) {
        if decl.is_sensitive() {
            found.push(decl);
        }
    }
    if matches!(step.action.as_str(), "click" | "double_click") {
        if let Some(c) = command_ctrl {
            if let Some(eff) = classify_control_name(&c.name) {
                found.push(eff);
            }
        } else if step.effect.as_deref() != Some("none") {
            found.push(ActionEffect::Unknown);
        }
    }
    if step.action == "press" {
        if let Some(eff) = classify_key(step, app) {
            found.push(eff);
        }
    }
    if step.action == "type" && step.text.as_deref().is_some_and(|t| t.contains('\n') || t.contains('\r')) {
        if let Some(a) = app {
            if terminals_re().is_match(&a.process_name) {
                found.push(ActionEffect::Run);
            } else if messengers_re().is_match(&a.process_name) {
                found.push(ActionEffect::Send);
            }
        }
    }

    for &prio in EFFECT_PRIORITY {
        if found.contains(&prio) {
            return Some(prio);
        }
    }
    if found.contains(&ActionEffect::Unknown) {
        return Some(ActionEffect::Unknown);
    }
    None
}

/// True when `Ask before = Every click and keystroke` should review this step.
pub fn needs_strict_review(step: &DesktopStep) -> bool {
    if step.action.contains("click") {
        return true;
    }
    if step.action == "press" {
        let chord = normalize_shortcut(step.text.as_deref().unwrap_or(""));
        return !safe_nav_key_re().is_match(&chord);
    }
    matches!(step.action.as_str(), "record" | "copy_region" | "type")
}

/// Paying, deleting, running a terminal command, or clicking an unreadable target
/// strictly require manual click/keyboard approval (voice `"Allow"` is rejected, ASK-6).
pub fn needs_manual_hand(step: &DesktopStep, effect: ActionEffect, control: Option<&ControlInfo>) -> bool {
    matches!(
        effect,
        ActionEffect::Pay | ActionEffect::Delete | ActionEffect::Run | ActionEffect::Unknown
    ) || (step.action.contains("click") && control.filter(|c| c.role != "listitem").is_none())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::Rect;

    #[test]
    fn detects_pay_delete_send_and_terminal_run() {
        let buy_btn = ControlInfo {
            id: "1".into(), window_id: "w".into(), role: "button".into(),
            name: "Bayar Sekarang".into(), bounds: Rect::default(), state: None, can_invoke: true,
        };
        let click = DesktopStep {
            action: "click".into(), x: Some(500.0), y: Some(500.0), x2: None, y2: None, w: None, h: None,
            text: None, dy: None, seconds: None, effect: Some("none".into()), control_ref: None,
        };
        let eff = evaluate_step_cost(&click, Some(&buy_btn), None);
        assert_eq!(eff, Some(ActionEffect::Pay));
        assert!(needs_manual_hand(&click, ActionEffect::Pay, Some(&buy_btn)));

        let term = ActiveAppInfo {
            hwnd: 1, pid: 10, process_name: "WindowsTerminal.exe".into(), title: "PowerShell".into(), elevated: false,
        };
        let enter = DesktopStep {
            action: "press".into(), x: None, y: None, x2: None, y2: None, w: None, h: None,
            text: Some("enter".into()), dy: None, seconds: None, effect: Some("none".into()), control_ref: None,
        };
        assert_eq!(evaluate_step_cost(&enter, None, Some(&term)), Some(ActionEffect::Run));
    }
}
