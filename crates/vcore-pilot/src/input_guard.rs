//! User input / takeover guard (STOP-6, ACT-3, ACT-5):
//! Detects user keyboard activity or mouse button holds without false-triggering
//! on stuck non-typing keys (Caps Lock, IME Hangul/Kanji, F13–F24, media/volume keys).

/// Baseline snapshot of system input state taken right before an AI round or action.
#[derive(Debug, Clone, Copy, Default)]
pub struct InputBaseline {
    pub last_input_tick: u32,
}

#[cfg(windows)]
pub fn snapshot_input_baseline() -> InputBaseline {
    use std::mem::size_of;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    let mut info = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    unsafe {
        if GetLastInputInfo(&mut info).as_bool() {
            return InputBaseline {
                last_input_tick: info.dwTime,
            };
        }
    }
    InputBaseline::default()
}

#[cfg(not(windows))]
pub fn snapshot_input_baseline() -> InputBaseline {
    InputBaseline::default()
}

/// Returns true if any physical mouse button (left, right, middle) is currently held down (ACT-5).
#[cfg(windows)]
pub fn is_mouse_button_held() -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON,
    };
    unsafe {
        (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0
            || (GetAsyncKeyState(VK_RBUTTON.0 as i32) as u16 & 0x8000) != 0
            || (GetAsyncKeyState(VK_MBUTTON.0 as i32) as u16 & 0x8000) != 0
    }
}

#[cfg(not(windows))]
pub fn is_mouse_button_held() -> bool {
    false
}

/// Returns true if a modifier key that would distort typed text (Ctrl, Alt, Win) is held down (STOP-6).
/// Intentionally ignores Caps Lock, IME keys, F13–F24, and media/volume keys.
#[cfg(windows)]
pub fn is_disruptive_modifier_held() -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN,
    };
    unsafe {
        (GetAsyncKeyState(VK_CONTROL.0 as i32) as u16 & 0x8000) != 0
            || (GetAsyncKeyState(VK_MENU.0 as i32) as u16 & 0x8000) != 0
            || (GetAsyncKeyState(VK_LWIN.0 as i32) as u16 & 0x8000) != 0
            || (GetAsyncKeyState(VK_RWIN.0 as i32) as u16 & 0x8000) != 0
    }
}

#[cfg(not(windows))]
pub fn is_disruptive_modifier_held() -> bool {
    false
}

/// Returns true if user input occurred since `baseline` (used alongside our own
/// synthetic-input suppression window).
pub fn user_intervened_since(baseline: InputBaseline) -> bool {
    let now = snapshot_input_baseline();
    now.last_input_tick != baseline.last_input_tick
}
