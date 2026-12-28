mod runtime;
pub(crate) use runtime::{setup, tick};
mod messages;
pub mod personal;
pub mod tasks;
use crate::AppState;
use hm_application::automations::{AutomationStatus, ScheduledTasks};
pub use messages::*;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
pub struct Automations {
    tasks: Result<Mutex<ScheduledTasks>, String>,
    sms_edits: hm_runtime::ActivityGate,
    personal_send: Mutex<()>,
}
impl Automations {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, ScheduledTasks>, String> {
        self.tasks
            .as_ref()
            .map_err(Clone::clone)?
            .lock()
            .map_err(|_| "定时任务暂时不可用".into())
    }
}
pub(super) fn workspace_owner(app: &AppHandle) -> Result<String, String> {
    crate::workspace_owner(app).map_err(|e| e.code)
}
fn local(window: &WebviewWindow) -> Result<&AppHandle, String> {
    if window.label() != "main" {
        return Err("此窗口无权访问本机待办摘要".into());
    }
    Ok(window.app_handle())
}
fn status(app: &AppHandle) -> Result<AutomationStatus, String> {
    let state = app.state::<Automations>();
    let mut snapshot = state.lock()?.status().map_err(|e| e.to_string())?;
    let health = app
        .state::<super::background::health::RuntimeHealth>()
        .snapshot()?;
    snapshot.background_error = ["dailyDigestError", "digestSmsError"]
        .iter()
        .filter_map(|key| health.get(*key))
        .find(|s| !s.is_empty())
        .cloned();
    Ok(snapshot)
}
#[tauri::command(async)]
pub fn scheduled_task_status(window: WebviewWindow) -> Result<AutomationStatus, String> {
    status(local(&window)?)
}
#[tauri::command(async)]
pub fn configure_daily_digest(
    window: WebviewWindow,
    enabled: bool,
    time: String,
) -> Result<AutomationStatus, String> {
    let app = local(&window)?;
    app.state::<Automations>()
        .lock()?
        .configure(enabled, &time)
        .map_err(|e| e.to_string())?;
    tick(app, false)?;
    status(app)
}
#[tauri::command(async)]
pub fn run_daily_digest(window: WebviewWindow) -> Result<AutomationStatus, String> {
    let app = local(&window)?;
    tick(app, true)?;
    status(app)
}

#[tauri::command]
pub async fn personal_wechat(
    window: WebviewWindow,
    request: personal::Action,
) -> Result<serde_json::Value, String> {
    let app = local(&window)?.clone();
    tauri::async_runtime::spawn_blocking(move || personal::edit(&app, request))
        .await
        .map_err(|_| "personal_wechat_busy".to_string())?
}
