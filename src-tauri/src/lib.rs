//! Native application boundary. Startup assembles services once, IPC exposes them.
mod bootstrap;
mod ipc;
mod platforms;

use hm_application::workspace::WorkspaceCell;
use hm_core::Store;
use hm_runtime::RuntimeManifest;
use tauri::Manager;

pub(crate) struct ModelCredentials(
    pub Box<dyn hm_runtime::platform::IdentityDriver>,
    pub std::sync::Mutex<()>,
);

pub(crate) struct RuntimeState {
    pub(crate) manifest: RuntimeManifest,
    #[cfg(desktop)]
    pub(crate) workers: hm_runtime::WorkerScope,
}

impl RuntimeState {
    pub(crate) fn supports_personal_wechat(&self) -> bool {
        self.manifest
            .require(hm_runtime::Capability::PersonalWechat)
            .is_ok()
    }
}
pub(crate) fn assistant_installed(app: &tauri::AppHandle) -> bool {
    app.try_state::<Box<dyn hm_runtime::platform::AssistantRuntimeDriver>>()
        .is_some_and(|driver| driver.installed())
}

pub(crate) struct AppState(WorkspaceCell);
pub(crate) fn workspace_owner(
    app: &tauri::AppHandle,
) -> hm_runtime::platform::DriverResult<String> {
    app.state::<hm_application::sync::WorkspaceSync>()
        .workspace_owner(&app.state::<hm_application::identity::IdentitySession>())
}
pub(crate) fn access<T>(
    state: &AppState,
    action: impl FnOnce(&mut Store) -> hm_core::Result<T>,
) -> Result<T, String> {
    let mut store = state
        .0
        .lock()
        .map_err(|_| "数据库暂时不可用，请重新启动应用".to_string())?;
    action(&mut store).map_err(|e| e.to_string())
}
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    bootstrap::run();
}
