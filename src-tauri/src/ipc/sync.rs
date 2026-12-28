//! The host only schedules blocking work and resolves application services.
use crate::AppState;
use hm_application::{
    audio::AudioService,
    identity::{CloudWorkspace, IdentitySession},
    sync::{SyncAction, SyncStatus, WorkspaceSync},
};
use hm_runtime::platform::{DriverError, DriverResult};
use tauri::{AppHandle, Manager, State};
fn unavailable() -> DriverError {
    DriverError::invalid_state("sync_unavailable")
}
async fn run(app: AppHandle, action: SyncAction) -> DriverResult<SyncStatus> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<WorkspaceSync>().run(
            &app.state::<AppState>().0,
            &app.state::<AudioService>(),
            &app.state::<IdentitySession>(),
            action,
        )
    })
    .await
    .map_err(|_| unavailable())?
}
#[tauri::command]
pub fn native_sync_provider(state: State<'_, WorkspaceSync>) -> Option<String> {
    state.provider()
}
#[tauri::command]
pub async fn sync_status(app: AppHandle) -> DriverResult<SyncStatus> {
    tauri::async_runtime::spawn_blocking(move || app.state::<WorkspaceSync>().refresh_status())
        .await
        .map_err(|_| unavailable())?
}
#[tauri::command]
pub async fn sync_workspaces(app: AppHandle) -> DriverResult<Vec<CloudWorkspace>> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<WorkspaceSync>()
            .workspaces(&app.state::<IdentitySession>())
    })
    .await
    .map_err(|_| unavailable())?
}
#[tauri::command]
pub async fn sync_enable(app: AppHandle, workspace_id: Option<String>) -> DriverResult<SyncStatus> {
    run(app, SyncAction::Enable(workspace_id)).await
}
#[tauri::command(async)]
pub fn sync_disable(app: AppHandle) -> DriverResult<SyncStatus> {
    app.state::<WorkspaceSync>().pause(false)?;
    app.state::<WorkspaceSync>().status()
}
#[tauri::command]
pub async fn sync_presence(app: AppHandle, foreground: bool) -> DriverResult<bool> {
    // UIKit answers on the main queue; never wait for it from that queue.
    tauri::async_runtime::spawn_blocking(move || app.state::<WorkspaceSync>().presence(foreground))
        .await
        .map_err(|_| unavailable())?
}
#[tauri::command]
pub async fn sync_tick(app: AppHandle) -> DriverResult<SyncStatus> {
    run(app, SyncAction::Tick).await
}
#[tauri::command]
pub async fn sync_apply_pending(app: AppHandle, token: String) -> DriverResult<SyncStatus> {
    run(app, SyncAction::Apply(token)).await
}
#[tauri::command]
pub async fn sync_resolve(
    app: AppHandle,
    token: String,
    use_local: bool,
) -> DriverResult<SyncStatus> {
    run(app, SyncAction::Resolve(token, use_local)).await
}
