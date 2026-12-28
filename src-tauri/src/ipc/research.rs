use hm_application::research::{Catalog, ResearchService, Status};
use hm_runtime::platform::{DriverError, DriverResult};
use tauri::{AppHandle, Manager};
async fn run<T: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(&ResearchService) -> DriverResult<T> + Send + 'static,
) -> DriverResult<T> {
    tauri::async_runtime::spawn_blocking(move || f(&app.state::<ResearchService>()))
        .await
        .map_err(|_| DriverError::invalid_state("research_unavailable"))?
}
#[tauri::command]
pub async fn research_thread(app: AppHandle, case_id: String) -> DriverResult<Option<String>> {
    run(app, move |service| service.thread(case_id)).await
}
#[tauri::command]
pub async fn research_pin(
    app: AppHandle,
    case_id: String,
    url: Option<String>,
) -> DriverResult<()> {
    run(app, move |service| service.pin(case_id, url)).await
}
#[tauri::command]
pub async fn research_open(app: AppHandle, case_id: String) -> DriverResult<()> {
    run(app, move |service| service.open(case_id)).await
}
#[tauri::command]
pub async fn research_status(app: AppHandle) -> DriverResult<Status> {
    run(app, ResearchService::status).await
}
#[tauri::command]
pub async fn research_configure(
    app: AppHandle,
    endpoint: String,
    token: String,
) -> DriverResult<()> {
    run(app, move |service| service.configure(endpoint, token)).await
}
#[tauri::command]
pub async fn research_disconnect(app: AppHandle) -> DriverResult<()> {
    run(app, ResearchService::disconnect).await
}
#[tauri::command]
pub async fn research_tools(app: AppHandle) -> DriverResult<Catalog> {
    run(app, ResearchService::tools).await
}
#[tauri::command]
pub async fn research_call(
    app: AppHandle,
    connection: String,
    name: String,
    arguments: serde_json::Value,
) -> DriverResult<String> {
    run(app, move |service| {
        service.call(connection, name, arguments)
    })
    .await
}
