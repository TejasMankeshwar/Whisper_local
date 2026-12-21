//! Deterministic macOS global hotkey state machine using CGEventTap.
//!
//! Fixes the blind press/release toggle bug by inspecting the real
//! `kCGEventFlagMaskAlternate` flag bit from CoreGraphics.

use std::ffi::c_void;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

type CGEventTapProxy = *mut c_void;
type CGEventRef = *mut c_void;

const K_CG_EVENT_KEY_DOWN: u32 = 10;
const K_CG_EVENT_FLAGS_CHANGED: u32 = 12;
const K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFFFFFE;
const K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT: u32 = 0xFFFFFFFF;
const K_CG_KEYBOARD_EVENT_KEYCODE: u32 = 9;
const K_CG_EVENT_FLAG_MASK_ALTERNATE: u64 = 0x0008_0000;

const KEYCODE_LEFT_OPTION: i64 = 58;
const KEYCODE_RIGHT_OPTION: i64 = 61;
const KEYCODE_ESCAPE: i64 = 53;

const HOLD_THRESHOLD: Duration = Duration::from_millis(240);
const DOUBLE_TAP_WINDOW: Duration = Duration::from_millis(380);

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventTapCreate(
        tap: u32,
        place: u32,
        options: u32,
        events_of_interest: u64,
        callback: extern "C" fn(
            proxy: CGEventTapProxy,
            event_type: u32,
            event: CGEventRef,
            refcon: *mut c_void,
        ) -> CGEventRef,
        refcon: *mut c_void,
    ) -> *mut c_void;

    fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
    fn CGEventGetFlags(event: CGEventRef) -> u64;
    fn CGEventTapEnable(tap: *mut c_void, enable: u8);
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFRunLoopDefaultMode: *const c_void;
    fn CFRunLoopGetCurrent() -> *mut c_void;
    fn CFRunLoopAddSource(rl: *mut c_void, source: *mut c_void, mode: *const c_void);
    fn CFRunLoopRun();
    fn CFMachPortCreateRunLoopSource(
        allocator: *mut c_void,
        port: *mut c_void,
        order: i64,
    ) -> *mut c_void;
}

struct HotkeyState {
    app_handle: AppHandle,
    mode: String, // right_option_hybrid | double_option | option_space | disabled
    is_listening: bool,
    hands_free: bool,
    option_down: bool,
    option_down_at: Option<Instant>,
    active_keycode: Option<i64>,
    last_tap_at: Option<Instant>,
    tap_ptr: usize,
}

static HOTKEY_STATE: OnceLock<Mutex<HotkeyState>> = OnceLock::new();

pub fn sync_listening(listening: bool) {
    if let Some(mutex) = HOTKEY_STATE.get() {
        if let Ok(mut s) = mutex.lock() {
            s.is_listening = listening;
            if !listening {
                s.hands_free = false;
            }
        }
    }
}

pub fn sync_mode(mode: String) {
    if let Some(mutex) = HOTKEY_STATE.get() {
        if let Ok(mut s) = mutex.lock() {
            s.mode = mode;
            s.hands_free = false;
            s.option_down = false;
            s.option_down_at = None;
            s.active_keycode = None;
        }
    }
}

extern "C" fn event_tap_callback(
    _proxy: CGEventTapProxy,
    event_type: u32,
    event: CGEventRef,
    _refcon: *mut c_void,
) -> CGEventRef {
    let Some(mutex) = HOTKEY_STATE.get() else {
        return event;
    };

    // Re-enable automatically if macOS disabled the tap after a timeout
    if event_type == K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT
        || event_type == K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT
    {
        if let Ok(s) = mutex.lock() {
            if s.tap_ptr != 0 {
                unsafe { CGEventTapEnable(s.tap_ptr as *mut c_void, 1) };
            }
        }
        return event;
    }

    let keycode = unsafe { CGEventGetIntegerValueField(event, K_CG_KEYBOARD_EVENT_KEYCODE) };

    if event_type == K_CG_EVENT_KEY_DOWN {
        if keycode == KEYCODE_ESCAPE {
            let emit_app = mutex.lock().ok().and_then(|s| {
                if s.is_listening {
                    Some(s.app_handle.clone())
                } else {
                    None
                }
            });
            if let Some(app) = emit_app {
                let _ = app.emit("dictation-cancel", ());
            }
        }
        return event;
    }

    if event_type != K_CG_EVENT_FLAGS_CHANGED {
        return event;
    }

    let is_left_opt = keycode == KEYCODE_LEFT_OPTION;
    let is_right_opt = keycode == KEYCODE_RIGHT_OPTION;
    if !is_left_opt && !is_right_opt {
        return event;
    }

    let flags = unsafe { CGEventGetFlags(event) };
    let alt_is_down = (flags & K_CG_EVENT_FLAG_MASK_ALTERNATE) != 0;
    let now = Instant::now();

    let mut action: Option<(AppHandle, &'static str)> = None;
    let mut spawn_hold_timer: Option<(Instant, AppHandle)> = None;

    if let Ok(mut s) = mutex.lock() {
        match s.mode.as_str() {
            "right_option_hybrid" => {
                if !is_right_opt {
                    return event;
                }
                if alt_is_down && !s.option_down {
                    // Key DOWN edge
                    s.option_down = true;
                    s.option_down_at = Some(now);
                    s.active_keycode = Some(keycode);

                    if s.is_listening && s.hands_free {
                        // Single tap stops hands-free recording
                        s.hands_free = false;
                        s.last_tap_at = None;
                        action = Some((s.app_handle.clone(), "stop"));
                    } else if !s.is_listening {
                        let is_double = s
                            .last_tap_at
                            .map(|t| now.duration_since(t) <= DOUBLE_TAP_WINDOW)
                            .unwrap_or(false);
                        if is_double {
                            s.last_tap_at = None;
                            s.hands_free = true;
                            action = Some((s.app_handle.clone(), "start"));
                        } else {
                            // Schedule hold-to-talk trigger check
                            spawn_hold_timer = Some((now, s.app_handle.clone()));
                        }
                    }
                } else if !alt_is_down && s.option_down {
                    // Key UP edge
                    let down_at = s.option_down_at.take();
                    s.option_down = false;
                    s.active_keycode = None;

                    if let Some(started) = down_at {
                        let held = now.duration_since(started);
                        if s.is_listening && !s.hands_free && held >= HOLD_THRESHOLD {
                            // Release ends push-to-talk recording
                            action = Some((s.app_handle.clone(), "stop"));
                        } else if !s.is_listening && held < HOLD_THRESHOLD {
                            // Quick tap — remember for double-tap detection
                            s.last_tap_at = Some(now);
                        }
                    }
                }
            }
            "double_option" => {
                if alt_is_down && !s.option_down {
                    s.option_down = true;
                    if s.is_listening {
                        s.last_tap_at = None;
                        s.hands_free = false;
                        action = Some((s.app_handle.clone(), "stop"));
                    } else {
                        let is_double = s
                            .last_tap_at
                            .map(|t| now.duration_since(t) <= DOUBLE_TAP_WINDOW)
                            .unwrap_or(false);
                        if is_double {
                            s.last_tap_at = None;
                            s.hands_free = true;
                            action = Some((s.app_handle.clone(), "start"));
                        } else {
                            s.last_tap_at = Some(now);
                        }
                    }
                } else if !alt_is_down {
                    s.option_down = false;
                }
            }
            _ => {}
        }
    }

    if let Some((pressed_at, app)) = spawn_hold_timer {
        std::thread::spawn(move || {
            std::thread::sleep(HOLD_THRESHOLD);
            let should_start = HOTKEY_STATE
                .get()
                .and_then(|m| m.lock().ok())
                .map(|s| {
                    s.mode == "right_option_hybrid"
                        && s.option_down
                        && s.option_down_at == Some(pressed_at)
                        && !s.is_listening
                })
                .unwrap_or(false);
            if should_start {
                let _ = app.emit("fn-shortcut", "start");
            }
        });
    }

    if let Some((app, kind)) = action {
        let _ = app.emit("fn-shortcut", kind);
    }

    event
}

pub fn start_listener(app_handle: AppHandle) {
    let _ = HOTKEY_STATE.get_or_init(|| {
        Mutex::new(HotkeyState {
            app_handle,
            mode: "right_option_hybrid".to_string(),
            is_listening: false,
            hands_free: false,
            option_down: false,
            option_down_at: None,
            active_keycode: None,
            last_tap_at: None,
            tap_ptr: 0,
        })
    });

    std::thread::spawn(move || unsafe {
        let mask = (1u64 << K_CG_EVENT_FLAGS_CHANGED) | (1u64 << K_CG_EVENT_KEY_DOWN);
        let tap = CGEventTapCreate(
            0, // kCGSessionEventTap
            0, // kCGHeadInsertEventTap
            1, // kCGEventTapOptionListenOnly
            mask,
            event_tap_callback,
            std::ptr::null_mut(),
        );

        if tap.is_null() {
            eprintln!("Warning: Failed to create CGEventTap (Accessibility / Input Monitoring needed).");
            return;
        }

        if let Some(mutex) = HOTKEY_STATE.get() {
            if let Ok(mut s) = mutex.lock() {
                s.tap_ptr = tap as usize;
            }
        }

        let source = CFMachPortCreateRunLoopSource(std::ptr::null_mut(), tap, 0);
        if source.is_null() {
            eprintln!("Warning: Failed to create CFRunLoopSource for event tap.");
            return;
        }

        let rl = CFRunLoopGetCurrent();
        CFRunLoopAddSource(rl, source, kCFRunLoopDefaultMode);
        CGEventTapEnable(tap, 1);
        CFRunLoopRun();
    });
}
