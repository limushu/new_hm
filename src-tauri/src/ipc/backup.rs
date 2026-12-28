use crate::AppState;
use hm_application::{
    audio::AudioService,
    backup::{BackupCandidate, BackupExport, BackupSummary, LocalBackupTarget, WorkspaceBackups},
};
use hm_core::BackupInfo;
use hm_runtime::platform::DriverError;
use std::path::PathBuf;
use tauri::State;

#[tauri::command(async)]
pub fn choose_backup_directory(
    backup: State<'_, WorkspaceBackups>,
    state: State<'_, AppState>,
    dialog_title: String,
) -> Result<Option<String>, DriverError> {
    backup.choose_directory(&state.0, &dialog_title)
}

#[tauri::command(async)]
pub fn run_backup(
    backup: State<'_, WorkspaceBackups>,
    state: State<'_, AppState>,
    local_backup: State<'_, LocalBackupTarget>,
) -> Result<BackupInfo, DriverError> {
    backup.run_now(&state.0, &local_backup, chrono::Local::now().date_naive())
}

#[tauri::command(async)]
pub fn pick_restore_backup(
    backup: State<'_, WorkspaceBackups>,
    dialog_title: String,
) -> Result<Option<BackupInfo>, DriverError> {
    backup.pick_directory(&dialog_title)
}

#[tauri::command(async)]
pub fn export_backup_archive(
    backup: State<'_, WorkspaceBackups>,
    state: State<'_, AppState>,
    dialog_title: String,
) -> Result<Option<BackupExport>, DriverError> {
    backup.export(&state.0, &dialog_title)
}

#[tauri::command(async)]
pub fn pick_backup_archive(
    backup: State<'_, WorkspaceBackups>,
    dialog_title: String,
) -> Result<Option<BackupCandidate>, DriverError> {
    backup.select(&dialog_title)
}

#[tauri::command(async)]
pub fn discard_backup_archive(
    backup: State<'_, WorkspaceBackups>,
    token: String,
) -> Result<(), DriverError> {
    backup.discard(&token)
}

#[tauri::command(async)]
pub fn restore_backup_archive(
    backup: State<'_, WorkspaceBackups>,
    audio: State<'_, AudioService>,
    sync: State<'_, hm_application::sync::WorkspaceSync>,
    state: State<'_, AppState>,
    token: String,
    confirmed: bool,
) -> Result<BackupSummary, DriverError> {
    backup.restore_archive(&state.0, &audio, &token, confirmed, &sync)
}

#[tauri::command(async)]
pub fn apply_restore_backup(
    backup: State<'_, WorkspaceBackups>,
    audio: State<'_, AudioService>,
    sync: State<'_, hm_application::sync::WorkspaceSync>,
    state: State<'_, AppState>,
    path: PathBuf,
    confirmed: bool,
) -> Result<BackupInfo, DriverError> {
    backup.restore_directory(&state.0, &audio, &path, confirmed, &sync)
}
