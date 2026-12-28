use super::{BackupCandidate, BackupExport, BackupService, BackupSummary, LocalBackupTarget};
use crate::{
    audio::AudioService, errors::core_error, sync::WorkspaceSync, workspace::WorkspaceCell,
};
use hm_core::{BackupInfo, Store};
use hm_runtime::{
    platform::{BackupDriver, DriverError, DriverResult, LocalFilesystemDriver},
    Capability, RuntimeManifest,
};
use std::{
    path::Path,
    sync::{Arc, Mutex, MutexGuard},
};

/// Local folders and portable archives share one workspace replacement policy.
/// Picker dialogs and sync invalidation run without a database lock.
pub struct WorkspaceBackups {
    manifest: Arc<RuntimeManifest>,
    local: Arc<dyn LocalFilesystemDriver>,
    archives: Mutex<BackupService>,
}

impl WorkspaceBackups {
    pub fn new(
        manifest: Arc<RuntimeManifest>,
        local: Arc<dyn LocalFilesystemDriver>,
        driver: Box<dyn BackupDriver>,
    ) -> Self {
        Self {
            manifest,
            local,
            archives: Mutex::new(BackupService::new(driver)),
        }
    }
    fn archives(&self) -> DriverResult<MutexGuard<'_, BackupService>> {
        self.archives
            .lock()
            .map_err(|_| DriverError::invalid_state("backup_unavailable"))
    }
    pub fn choose_directory(
        &self,
        workspace: &WorkspaceCell,
        title: &str,
    ) -> DriverResult<Option<String>> {
        self.manifest.require(Capability::BackupTransfer)?;
        let Some(path) = self.local.pick_folder(title)? else {
            return Ok(None);
        };
        let path = path.to_string_lossy().into_owned();
        workspace
            .lock()?
            .set_setting("backup_directory", &path)
            .map_err(core_error)?;
        Ok(Some(path))
    }
    pub fn run_now(
        &self,
        workspace: &WorkspaceCell,
        target: &LocalBackupTarget,
        today: chrono::NaiveDate,
    ) -> DriverResult<BackupInfo> {
        self.manifest.require(Capability::LocalBackup)?;
        let store = workspace.lock()?;
        target.run_now(&store, today)
    }
    pub fn pick_directory(&self, title: &str) -> DriverResult<Option<BackupInfo>> {
        self.manifest.require(Capability::BackupTransfer)?;
        let Some(path) = self.local.pick_folder(title)? else {
            return Ok(None);
        };
        Store::inspect_backup(&path).map(Some).map_err(core_error)
    }
    pub fn export(
        &self,
        workspace: &WorkspaceCell,
        title: &str,
    ) -> DriverResult<Option<BackupExport>> {
        self.manifest.require(Capability::BackupFiles)?;
        let archive = {
            let store = workspace.lock()?;
            BackupService::snapshot(&store)?
        };
        self.archives()?.export(archive, title)
    }
    pub fn select(&self, title: &str) -> DriverResult<Option<BackupCandidate>> {
        self.manifest.require(Capability::BackupFiles)?;
        self.archives()?.select(title)
    }
    pub fn discard(&self, token: &str) -> DriverResult<()> {
        self.archives()?.discard(token);
        Ok(())
    }
    pub fn restore_archive(
        &self,
        workspace: &WorkspaceCell,
        audio: &AudioService,
        token: &str,
        confirmed: bool,
        sync: &WorkspaceSync,
    ) -> DriverResult<BackupSummary> {
        self.manifest.require(Capability::BackupFiles)?;
        let mut archives = self.archives()?;
        if !archives.pending.as_ref().is_some_and(|(id, _)| id == token) {
            return Err(DriverError::invalid_state("backup_candidate_expired"));
        }
        workspace.replace(
            audio,
            "backup_workspace_busy",
            || if confirmed { sync.pause(true) } else { Ok(()) },
            |store| archives.restore(store, token, confirmed),
        )
    }
    pub fn restore_directory(
        &self,
        workspace: &WorkspaceCell,
        audio: &AudioService,
        path: &Path,
        confirmed: bool,
        sync: &WorkspaceSync,
    ) -> DriverResult<BackupInfo> {
        self.manifest.require(Capability::BackupTransfer)?;
        workspace.replace(
            audio,
            "backup_workspace_busy",
            || if confirmed { sync.pause(true) } else { Ok(()) },
            |store| store.restore_backup(path, confirmed).map_err(core_error),
        )
    }
}
