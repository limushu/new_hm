//! Open and recover the existing task database before scheduling work.
use super::*;

fn open(app: &tauri::App) -> Result<ScheduledTasks, Box<dyn std::error::Error>> {
    let dir = app
        .state::<hm_core::StorageLocation>()
        .data_directory
        .join("automations");
    std::fs::create_dir_all(&dir)?;
    let model = app.state::<hm_application::model_chat::ModelChat>();
    let history = model.history().map_err(|e| e.code)?;
    let mut schedules =
        ScheduledTasks::open(&dir.join("schedules.sqlite3"))?.with_agent_history(history);
    schedules.recover_personal()?;
    schedules.recover_agent_tasks()?;
    Ok(schedules)
}
pub fn setup(app: &tauri::App) {
    app.manage(Automations {
        sms_edits: Default::default(),
        personal_send: Default::default(),
        tasks: open(app)
            .map(Mutex::new)
            .map_err(|e| format!("无法打开本机定时任务记录：{e}")),
    });
}

pub fn tick(app: &AppHandle, manual: bool) -> Result<(), String> {
    let state = app.state::<Automations>();
    let scope = if !manual && state.lock()?.inbox().map_err(|e| e.to_string())?.is_some() {
        workspace_owner(app).ok()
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
