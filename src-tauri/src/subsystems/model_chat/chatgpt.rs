//! IPC only. Resolve the account surface registered for this installation.
use super::local;
use hm_application::model_chat::providers::plan::{PlanAccount, Settings};
use hm_runtime::platform::DriverResult;
use std::sync::Arc;
use tauri::{Manager, WebviewWindow};

fn account(window: &WebviewWindow) -> DriverResult<Arc<dyn PlanAccount>> {
    local(window)?;
    Ok(window.state::<Arc<dyn PlanAccount>>().inner().clone())
}
#[tauri::command]
pub async fn chatgpt_settings(window: WebviewWindow) -> DriverResult<Settings> {
    account(&window)?.settings()
}
#[tauri::command]
pub async fn chatgpt_configure(
    window: WebviewWindow,
    proxy: Option<String>,
    selected: Option<String>,
) -> DriverResult<()> {
    account(&window)?.configure(proxy, selected).await
}
#[tauri::command]
pub async fn chatgpt_select_model(
    window: WebviewWindow,
    connection: String,
    selected: String,
) -> DriverResult<()> {
    account(&window)?.select_model(connection, selected).await
}
#[tauri::command]
pub async fn chatgpt_models(window: WebviewWindow) -> DriverResult<Settings> {
    account(&window)?.reload_models().await
}
#[tauri::command]
pub async fn chatgpt_usage(window: WebviewWindow) -> DriverResult<()> {
    account(&window)?.show_usage()
}
#[tauri::command]
pub async fn chatgpt_other_account(window: WebviewWindow) -> DriverResult<()> {
    account(&window)?.other_account().await
}
