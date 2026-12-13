mod messages;
pub mod personal;
mod wechat;
use crate::AppState;
use hm_application::automations::{AutomationStatus, ScheduledTasks};
pub use messages::*;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
pub use wechat::*;
pub struct Automations {
    tasks: Result<Mutex<ScheduledTasks>, String>,
    sms_edits: hm_runtime::ActivityGate,
    digest_updates: hm_runtime::ActivityGate,
    digest_dirty: std::sync::atomic::AtomicBool,
    personal_send: Mutex<()>,
}
fn open(app: &tauri::App) -> Result<ScheduledTasks, Box<dyn std::error::Error>> {
    let dir = app
        .state::<hm_core::StorageLocation>()
        .data_directory
        .join("automations");
    std::fs::create_dir_all(&dir)?;
    let schedules = ScheduledTasks::open(&dir.join("schedules.sqlite3"))?;
    schedules.recover_personal()?;
    Ok(schedules)
}
pub fn setup(app: &tauri::App) {
    app.manage(Automations {
        sms_edits: Default::default(),
        digest_updates: Default::default(),
        digest_dirty: Default::default(),
        personal_send: Default::default(),
        tasks: open(app)
            .map(Mutex::new)
            .map_err(|e| format!("无法打开本机定时任务记录：{e}")),
    });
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
pub fn tick(app: &AppHandle, manual: bool) -> Result<(), String> {
    let state = app.state::<Automations>();
    let scope = if !manual && state.lock()?.inbox().map_err(|e| e.to_string())?.is_some() {
        personal::owner(app).ok()
    } else {
        None
    };
    let changed = state
        .lock()?
        .run_for_owner(
            chrono::Local::now().naive_local(),
            manual,
            scope.as_deref(),
            || {
                let data = app.state::<AppState>();
                let store = data
                    .0
                    .lock()
                    .map_err(|_| hm_core::Error::Validation("案件工作区暂不可用".into()))?;
                store.outstanding_tasks()
            },
        )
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
    let mut snapshot = state.lock()?.status().map_err(|e| e.to_string())?;
    let health = app.state::<super::health::RuntimeHealth>().snapshot()?;
    snapshot.background_error = ["dailyDigestError", "digestSmsError", "digestWechatError"]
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
    let sync = sync_digest(app);
    super::health::report(
        app,
        std::collections::BTreeMap::from([(
            "digestWechatError".into(),
            sync.err().unwrap_or_default(),
        )]),
    );
    status(app)
}
#[tauri::command(async)]
pub fn run_daily_digest(window: WebviewWindow) -> Result<AutomationStatus, String> {
    let app = local(&window)?;
    tick(app, true)?;
    status(app)
}
