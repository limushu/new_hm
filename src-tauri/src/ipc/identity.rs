//! Account commands expose verified public state, never access/refresh tokens.
use hm_application::identity::{IdentityService, IdentitySession, IdentitySnapshot, Provider};
use hm_runtime::platform::DriverError;
use tauri::{AppHandle, Manager};
async fn run<T: Send + 'static>(
    app: AppHandle,
    action: impl FnOnce(&IdentityService) -> Result<T, DriverError> + Send + 'static,
) -> Result<T, DriverError> {
    // Blocking HTTP and native callbacks must run outside Tokio's async workers
    // and the UI thread. This service never acquires the business Store lock.
    tauri::async_runtime::spawn_blocking(move || app.state::<IdentitySession>().try_access(action))
        .await
        .map_err(|_| DriverError::invalid_state("identity_service_unavailable"))?
}
#[tauri::command]
pub async fn identity_status(app: AppHandle) -> Result<IdentitySnapshot, DriverError> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<IdentitySession>()
            .serialized(IdentityService::snapshot)
    })
    .await
    .map_err(|_| DriverError::invalid_state("identity_service_unavailable"))?
}
#[tauri::command]
pub async fn identity_sign_in(
    app: AppHandle,
    provider: Provider,
) -> Result<IdentitySnapshot, DriverError> {
    run(app, move |s| s.sign_in(provider)).await
}
#[tauri::command]
pub async fn identity_link(
    app: AppHandle,
    provider: Provider,
) -> Result<IdentitySnapshot, DriverError> {
    run(app, move |s| s.link(provider)).await
}
#[tauri::command]
pub async fn identity_unlink(
    app: AppHandle,
    provider: Provider,
) -> Result<IdentitySnapshot, DriverError> {
    run(app, move |s| s.unlink(provider)).await
}
#[tauri::command]
pub async fn identity_sign_out(app: AppHandle) -> Result<(), DriverError> {
    let _ = app
        .state::<hm_application::sync::WorkspaceSync>()
        .pause(false);
    run(app, IdentityService::sign_out).await
}
#[tauri::command]
pub async fn identity_delete_account(app: AppHandle, confirmed: bool) -> Result<(), DriverError> {
    if confirmed {
        let _ = app
            .state::<hm_application::sync::WorkspaceSync>()
            .pause(false);
    }
    run(app, move |s| s.delete_account(confirmed)).await
}
