use hm_application::host::HostService;
use hm_runtime::platform::DriverError;
use tauri::State;

// Native iOS appearance completes on UIKit's main queue. Keep the bridge wait
// off that queue, as with recording and speech commands.
#[tauri::command(async)]
pub fn set_window_theme(host: State<'_, HostService>, theme: String) -> Result<(), DriverError> {
    host.set_theme(&theme)
}

#[cfg(desktop)]
#[tauri::command]
pub fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}
#[cfg(desktop)]
#[tauri::command]
pub fn autostart_status(host: State<'_, HostService>) -> Result<bool, DriverError> {
    host.autostart()
}
#[cfg(desktop)]
#[tauri::command]
pub fn set_autostart(host: State<'_, HostService>, enabled: bool) -> Result<(), DriverError> {
    host.set_autostart(enabled)
}

#[tauri::command]
pub fn subsystem_manifest(
    state: tauri::State<'_, crate::RuntimeState>,
) -> hm_runtime::RuntimeManifest {
    state.manifest.clone()
}
