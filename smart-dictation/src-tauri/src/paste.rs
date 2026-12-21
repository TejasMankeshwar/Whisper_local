//! Native macOS clipboard paste via CGEvent and Accessibility checks.

use std::ffi::c_void;
use std::process::Command;
use std::thread;
use std::time::Duration;

use serde::Serialize;

const K_CG_HID_EVENT_TAP: u32 = 0;
const K_CG_EVENT_FLAG_MASK_COMMAND: u64 = 0x0010_0000;
const KEYCODE_V: u16 = 9;

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventCreateKeyboardEvent(
        source: *mut c_void,
        virtual_key: u16,
        key_down: bool,
    ) -> *mut c_void;
    fn CGEventSetFlags(event: *mut c_void, flags: u64);
    fn CGEventPost(tap: u32, event: *mut c_void);
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(cf: *const c_void);
}

#[derive(Serialize)]
pub struct PermissionStatus {
    pub accessibility: bool,
    pub input_monitoring_hint: bool,
}

pub fn check_permissions() -> PermissionStatus {
    let trusted = unsafe { AXIsProcessTrusted() };
    PermissionStatus {
        accessibility: trusted,
        input_monitoring_hint: trusted,
    }
}

pub fn open_privacy_pane(pane: &str) -> Result<(), String> {
    let url = match pane {
        "microphone" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
        "accessibility" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
        "input_monitoring" => "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent",
        _ => "x-apple.systempreferences:com.apple.preference.security",
    };
    Command::new("open")
        .arg(url)
        .status()
        .map_err(|e| format!("Failed to open System Settings: {e}"))?;
    Ok(())
}

fn read_clipboard() -> Option<String> {
    let output = Command::new("pbpaste").output().ok()?;
    if output.status.success() {
        Some(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        None
    }
}

fn write_clipboard(text: &str) -> Result<(), String> {
    use std::io::Write;
    let mut child = Command::new("pbcopy")
        .stdin(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("pbcopy failed: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(text.as_bytes())
            .map_err(|e| format!("pbcopy write failed: {e}"))?;
    }
    child
        .wait()
        .map_err(|e| format!("pbcopy wait failed: {e}"))?;
    Ok(())
}

pub fn copy_text(text: &str) -> Result<(), String> {
    write_clipboard(text)
}

pub fn paste_text(text: &str, restore_previous: bool) -> Result<(), String> {
    let previous = if restore_previous {
        read_clipboard()
    } else {
        None
    };

    write_clipboard(text)?;
    thread::sleep(Duration::from_millis(45));

    if !check_permissions().accessibility {
        return Err("Accessibility permission required to auto-paste. Text was copied to clipboard.".into());
    }

    unsafe {
        let down = CGEventCreateKeyboardEvent(std::ptr::null_mut(), KEYCODE_V, true);
        let up = CGEventCreateKeyboardEvent(std::ptr::null_mut(), KEYCODE_V, false);
        if down.is_null() || up.is_null() {
            if !down.is_null() {
                CFRelease(down);
            }
            if !up.is_null() {
                CFRelease(up);
            }
            return Err("Failed to synthesize Cmd+V CGEvent.".into());
        }
        CGEventSetFlags(down, K_CG_EVENT_FLAG_MASK_COMMAND);
        CGEventSetFlags(up, K_CG_EVENT_FLAG_MASK_COMMAND);
        CGEventPost(K_CG_HID_EVENT_TAP, down);
        thread::sleep(Duration::from_millis(12));
        CGEventPost(K_CG_HID_EVENT_TAP, up);
        CFRelease(down);
        CFRelease(up);
    }

    if let Some(prev) = previous {
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(220));
            let _ = write_clipboard(&prev);
        });
    }

    Ok(())
}
