use crate::AppState;
use hm_application::automations::{AutomationStatus, ScheduledTasks};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
pub struct Automations(Result<Mutex<ScheduledTasks>, String>);
fn open(app: &tauri::App) -> Result<ScheduledTasks, Box<dyn std::error::Error>> {
    let dir = app
        .state::<hm_core::StorageLocation>()
        .data_directory
        .join("automations");
    std::fs::create_dir_all(&dir)?;
    Ok(ScheduledTasks::open(&dir.join("schedules.sqlite3"))?)
}
pub fn setup(app: &tauri::App) {
    app.manage(Automations(
        open(app)
            .map(Mutex::new)
            .map_err(|e| format!("无法打开本机定时任务记录：{e}")),
    ));
}
impl Automations {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, ScheduledTasks>, String> {
        self.0
            .as_ref()
            .map_err(Clone::clone)?
            .lock()
            .map_err(|_| "定时任务暂时不可用".into())
    }
}
pub fn tick(app: &AppHandle, manual: bool) -> Result<(), String> {
    let state = app.state::<Automations>();
    let changed = state
        .lock()?
        .run(chrono::Local::now().naive_local(), manual, || {
            let data = app.state::<AppState>();
            let store = data
                .0
                .lock()
                .map_err(|_| hm_core::Error::Validation("案件工作区暂不可用".into()))?;
            store.outstanding_tasks()
        })
        .map_err(|e| e.to_string())?;
    if changed {
        let _ = app.emit("daily-digest-changed", ());
    }
    Ok(())
}
fn local(window: &WebviewWindow) -> Result<&AppHandle, String> {
    if window.label() != "main" {
        return Err("此窗口无权访问本机待办摘要".into());
    }
    Ok(window.app_handle())
}
fn status(app: &AppHandle) -> Result<AutomationStatus, String> {
    let state = app.state::<Automations>();
    let tasks = state.lock()?;
    tasks.status().map_err(|e| e.to_string())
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
