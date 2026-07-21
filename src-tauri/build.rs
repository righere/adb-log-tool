use tauri_build::{AppManifest, Attributes};

/// App commands that need auto-generated `allow-<command>` / `deny-<command>`
/// permissions. Without listing them here, `tauri-build` emits no app-command
/// permissions and capability resolution fails with "Permission allow-<cmd>
/// not found".
static APP_COMMANDS: &[&str] = &[
    "start_source",
    "stop_source",
    "send_pause",
    "send_resume",
    "send_set_pid",
    "send_set_device",
    "send_list_devices",
    "send_list_processes",
    "send_auto_save",
    "open_devtools",
];

fn main() {
    tauri_build::try_build(
        Attributes::new().app_manifest(AppManifest::new().commands(APP_COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
