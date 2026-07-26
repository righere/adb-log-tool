// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod state;

use tauri::Manager;

use lognote_core::Session;

use commands::TauriEmit;
use state::AppState;

fn main() {
    tauri::Builder::default()
        .manage(AppState::new())
        .setup(|app| {
            // Build the session now that we have an `AppHandle` for the sink.
            let emit = TauriEmit::new(app.handle().clone());
            let state = app.state::<AppState>();
            *state.session.lock().unwrap() = Some(Session::new(emit));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::start_source,
            commands::stop_source,
            commands::send_pause,
            commands::send_resume,
            commands::send_set_pid,
            commands::send_set_device,
            commands::send_list_devices,
            commands::send_list_processes,
            commands::send_auto_save,
            commands::open_devtools,
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // Drop the session before the process exits: its Drop joins the
                // reader thread and kills the adb child. Without this, quitting
                // the app leaves an orphaned `adb logcat` holding the device
                // stream (observed after force-quit during testing).
                if let Ok(mut guard) = app.state::<AppState>().session.lock() {
                    *guard = None;
                }
            }
        });
}
