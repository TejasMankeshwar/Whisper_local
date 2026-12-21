//! Window management for the main preferences window and non-activating floating HUD.

use tauri::{AppHandle, Manager, PhysicalPosition};

pub fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

pub fn position_hud(app: &AppHandle) {
    let Some(hud) = app.get_webview_window("hud") else {
        return;
    };
    if let Ok(Some(monitor)) = hud.current_monitor() {
        let m_pos = monitor.position();
        let m_size = monitor.size();
        if let Ok(hud_size) = hud.outer_size() {
            let x = m_pos.x + ((m_size.width as i32 - hud_size.width as i32) / 2);
            let bottom_margin = (96.0 * monitor.scale_factor()) as i32;
            let y = m_pos.y + m_size.height as i32 - hud_size.height as i32 - bottom_margin;
            let _ = hud.set_position(PhysicalPosition::new(x, y));
        }
    }
}

pub fn set_hud_visible(app: &AppHandle, visible: bool) {
    if let Some(hud) = app.get_webview_window("hud") {
        if visible {
            position_hud(app);
            let _ = hud.show();
        } else {
            let _ = hud.hide();
        }
    }
}
