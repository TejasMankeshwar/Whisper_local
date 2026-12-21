mod hotkey;
mod paste;
mod sidecar;
mod tray;
mod windows;

use std::sync::Arc;

use paste::PermissionStatus;
use sidecar::{BackendConfig, SidecarState};
use tauri::{AppHandle, RunEvent, State, WindowEvent};

#[tauri::command]
fn get_backend_config(sidecar: State<'_, Arc<SidecarState>>) -> BackendConfig {
    sidecar.config()
}

#[tauri::command]
fn get_backend_logs(sidecar: State<'_, Arc<SidecarState>>) -> Vec<String> {
    sidecar.recent_logs()
}

#[tauri::command]
fn restart_backend(app: AppHandle, sidecar: State<'_, Arc<SidecarState>>) {
    sidecar.start(app);
}

#[tauri::command]
fn sync_listening_state(listening: bool) {
    hotkey::sync_listening(listening);
}

#[tauri::command]
fn sync_hotkey_mode(mode: String) {
    hotkey::sync_mode(mode);
}

#[tauri::command]
fn paste_text(text: String, restore_previous: bool) -> Result<(), String> {
    paste::paste_text(&text, restore_previous)
}

#[tauri::command]
fn copy_text(text: String) -> Result<(), String> {
    paste::copy_text(&text)
}

#[tauri::command]
fn check_permissions() -> PermissionStatus {
    paste::check_permissions()
}

#[tauri::command]
fn open_privacy_pane(pane: String) -> Result<(), String> {
    paste::open_privacy_pane(&pane)
}

#[tauri::command]
fn show_main_window(app: AppHandle) {
    windows::show_main_window(&app);
}

#[tauri::command]
fn set_hud_visible(app: AppHandle, visible: bool) {
    windows::set_hud_visible(&app, visible);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let sidecar = Arc::new(SidecarState::new());
    let sidecar_for_exit = Arc::clone(&sidecar);

    let app = tauri::Builder::default()
        .manage(Arc::clone(&sidecar))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .on_window_event(|window, event| {
            // Keep the utility alive in the menu bar when the main window closes
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            sidecar.start(handle.clone());
            hotkey::start_listener(handle.clone());
            let _ = tray::setup_tray(&handle);
            windows::position_hud(&handle);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_backend_config,
            get_backend_logs,
            restart_backend,
            sync_listening_state,
            sync_hotkey_mode,
            paste_text,
            copy_text,
            check_permissions,
            open_privacy_pane,
            show_main_window,
            set_hud_visible,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(move |_app_handle, event| {
        if matches!(event, RunEvent::Exit) {
            sidecar_for_exit.stop();
        }
    });
}
