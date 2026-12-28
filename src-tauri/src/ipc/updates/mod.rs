//! IPC retains the user confirmation and pre-update backup.
mod runtime;
use crate::AppState;
pub(crate) use runtime::{configure, setup};
use runtime::{UpdateInfo, UpdateState};
use tauri::State;

#[tauri::command]
pub async fn check_update(app: tauri::AppHandle) -> Result<Option<UpdateInfo>, String> {
    runtime::fetch_update(&app).await
}
#[tauri::command]
pub fn get_update_status(state: State<'_, UpdateState>) -> Result<Option<UpdateInfo>, String> {
    Ok(state
        .available
        .lock()
        .map_err(|_| "更新状态不可用")?
        .clone())
}

#[tauri::command]
pub async fn install_update(
    app: tauri::AppHandle,
    state: State<'_, UpdateState>,
    store: State<'_, AppState>,
    location: State<'_, hm_core::StorageLocation>,
    local_backup: State<'_, hm_application::backup::LocalBackupTarget>,
    confirmed: bool,
) -> Result<(), String> {
    if !confirmed {
        return Err("安装更新需要确认".into());
    }
    if location.portable {
        return Err("历史绿色模式请先备份，安装新版后恢复备份；安装版随后支持在线更新。".into());
    }
    // Make a recoverable checkpoint before the installer replaces application files.
    {
        let workspace = store.0.lock().map_err(|_| "数据库暂时不可用")?;
        local_backup
            .create(&workspace, true)
            .map_err(|error| error.detail.unwrap_or(error.code))?;
    }
    runtime::install(app, &state).await
}
