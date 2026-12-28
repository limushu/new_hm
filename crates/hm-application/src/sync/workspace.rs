//! Foreground sync orchestration shared by interactive and background callers.
//! Cloud I/O never owns the business database lock.
use super::{IncomingVersion, SyncActivity, SyncConflict, SyncReport, SyncService};
use crate::{
    audio::AudioService,
    errors::core_error,
    identity::{CloudWorkspace, IdentitySession},
    workspace::WorkspaceCell,
};
use hm_core::SyncSnapshot;
use hm_runtime::platform::{DriverError, DriverResult, ReplicaIdentity, SyncDriver, SyncSupport};
use serde::{Deserialize, Serialize};
use std::{
    io::Write,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

struct SyncContext<'a> {
    workspace: &'a WorkspaceCell,
    audio: &'a AudioService,
    identity: &'a IdentitySession,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Preferences {
    format: u8,
    enabled: bool,
    reconcile: bool,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            format: 1,
            enabled: false,
            reconcile: false,
        }
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub installed: bool,
    pub configured: bool,
    pub enabled: bool,
    pub phase: String,
    pub error_code: Option<String>,
    pub last_success_at: Option<String>,
    pub workspace_label: Option<String>,
    pub conflict: Option<SyncConflict>,
    pub incoming: Option<IncomingVersion>,
}
impl Default for SyncStatus {
    fn default() -> Self {
        Self {
            installed: false,
            configured: false,
            enabled: false,
            phase: "disabled".into(),
            error_code: None,
            last_success_at: None,
            workspace_label: None,
            conflict: None,
            incoming: None,
        }
    }
}
struct CachedSnapshot {
    generation: u64,
    captured: Instant,
    snapshot: SyncSnapshot,
}
#[derive(Default)]
struct Work {
    service: Option<SyncService>,
    identity: Option<ReplicaIdentity>,
    lease: u64,
    snapshot: Option<CachedSnapshot>,
}
pub struct WorkspaceSync {
    directory: PathBuf,
    driver: Arc<dyn SyncDriver>,
    activity: SyncActivity,
    preferences: Mutex<Preferences>,
    status: Mutex<SyncStatus>,
    work: Mutex<Work>,
}
fn unavailable() -> DriverError {
    DriverError::invalid_state("sync_unavailable")
}
impl WorkspaceSync {
    pub fn workspace_owner(&self, identity: &IdentitySession) -> DriverResult<String> {
        identity.with_local_owner(|owner| {
            self.check_workspace_owner(owner)?;
            Ok(owner.to_owned())
        })
    }
    pub fn check_workspace_owner(&self, owner: &str) -> DriverResult<()> {
        if SyncService::stored_identity(&self.directory)?
            .is_some_and(|stored| stored.user_id != owner)
        {
            return Err(DriverError::invalid_state("sync_account_changed"));
        }
        Ok(())
    }
    pub fn status(&self) -> DriverResult<SyncStatus> {
        Ok(self.status.lock().map_err(|_| unavailable())?.clone())
    }
    fn preferences(&self) -> DriverResult<Preferences> {
        Ok(self.preferences.lock().map_err(|_| unavailable())?.clone())
    }
    fn change_preferences(&self, change: impl FnOnce(&mut Preferences)) -> DriverResult<()> {
        self.change_preferences_checked(None, change)
    }
    fn change_preferences_checked(
        &self,
        lease: Option<u64>,
        change: impl FnOnce(&mut Preferences),
    ) -> DriverResult<()> {
        let mut current = self.preferences.lock().map_err(|_| unavailable())?;
        if let Some(lease) = lease {
            self.check(lease)?;
        }
        let mut next = current.clone();
        change(&mut next);
        std::fs::create_dir_all(&self.directory)?;
        let mut file = tempfile::NamedTempFile::new_in(&self.directory)?;
        file.write_all(&serde_json::to_vec(&next).map_err(|_| unavailable())?)?;
        file.as_file().sync_all()?;
        file.persist(self.directory.join("sync-preferences.json"))
            .map_err(|e| DriverError::from(e.error))?;
        *current = next;
        Ok(())
    }
    fn check(&self, lease: u64) -> DriverResult<()> {
        self.activity.check(lease)
    }
    fn support(&self) -> DriverResult<SyncSupport> {
        let support = self.driver.support()?;
        let mut status = self.status.lock().map_err(|_| unavailable())?;
        status.installed = support.installed;
        status.configured = support.configured;
        Ok(support)
    }
    fn remember_report(
        &self,
        lease: u64,
        report: SyncReport,
        current: bool,
    ) -> DriverResult<SyncStatus> {
        let mut status = self.status.lock().map_err(|_| unavailable())?;
        self.check(lease)?;
        status.phase = match report.phase {
            "current" | "uploaded" | "downloaded" if current => "synced",
            "current" | "uploaded" | "downloaded" | "retry" => "pending",
            phase => phase,
        }
        .into();
        if status.phase == "synced" {
            status.last_success_at = Some(chrono::Utc::now().to_rfc3339());
        }
        status.conflict = report.conflict;
        status.incoming = report.incoming;
        status.error_code = None;
        Ok(status.clone())
    }
}
impl WorkspaceSync {
    pub fn new(
        root: &std::path::Path,
        driver: Arc<dyn SyncDriver>,
        host: Arc<dyn hm_runtime::platform::HostDriver>,
    ) -> Self {
        let directory = root.join("sync-private");
        let path = directory.join("sync-preferences.json");
        // Damaged optional cloud configuration must never prevent offline launch.
        let loaded = (|| -> DriverResult<Preferences> {
            if !path.exists() {
                return Ok(Preferences::default());
            }
            if std::fs::metadata(&path)?.len() > 4096 {
                return Err(unavailable());
            }
            let value: Preferences =
                serde_json::from_slice(&std::fs::read(path)?).map_err(|_| unavailable())?;
            if value.format != 1 {
                return Err(unavailable());
            }
            Ok(value)
        })();
        let damaged = loaded.is_err();
        let preferences = loaded.unwrap_or_default();
        let status = SyncStatus {
            error_code: damaged.then(|| "sync_configuration_invalid".into()),
            enabled: preferences.enabled,
            phase: if preferences.enabled {
                "pending"
            } else {
                "disabled"
            }
            .into(),
            ..Default::default()
        };
        Self {
            directory,
            driver,
            activity: SyncActivity::new(host),
            preferences: Mutex::new(preferences),
            status: Mutex::new(status),
            work: Mutex::new(Work::default()),
        }
    }
    pub fn provider(&self) -> Option<String> {
        self.driver.provider().map(str::to_owned)
    }
    pub fn presence(&self, foreground: bool) -> DriverResult<bool> {
        self.activity.refresh(Some(foreground))
    }
    pub fn refresh_status(&self) -> DriverResult<SyncStatus> {
        self.support()?;
        self.status()
    }
    pub fn workspaces(&self, identity: &IdentitySession) -> DriverResult<Vec<CloudWorkspace>> {
        if !self.support()?.configured {
            return Err(DriverError::invalid_state("cloud_not_configured"));
        }
        let lease = self.activity.current();
        self.activity.refresh(None)?;
        identity.try_access(|s| s.verified_user_id())?;
        let storage = self.driver.connect_storage()?;
        self.check(lease)?;
        identity.try_access(|service| {
            let user = service.verified_user_id()?;
            if SyncService::stored_identity(&self.directory)?
                .is_some_and(|old| old.user_id != user || old.storage != storage)
            {
                return Err(DriverError::invalid_state("sync_account_changed"));
            }
            let workspaces = service.cloud_workspaces(&storage)?.workspaces;
            self.activity.refresh(None)?;
            self.check(lease)?;
            Ok(workspaces)
        })
    }
    /// Logout/restore/disable invalidates existing transport leases immediately.
    pub fn pause(&self, reconcile: bool) -> DriverResult<()> {
        self.activity.invalidate();
        let persisted = self.change_preferences(|p| {
            p.enabled = false;
            p.reconcile |= reconcile;
        });
        let mut status = self.status.lock().map_err(|_| unavailable())?;
        status.enabled = false;
        status.phase = "disabled".into();
        status.incoming = None;
        status.conflict = None;
        persisted
    }

    pub fn run(
        &self,
        workspace: &WorkspaceCell,
        audio: &AudioService,
        identity: &IdentitySession,
        action: SyncAction,
    ) -> DriverResult<SyncStatus> {
        let context = SyncContext {
            workspace,
            audio,
            identity,
        };
        let lease = self.activity.current();
        match perform(&context, self, action, lease) {
            Ok(status) => Ok(status),
            Err(error) => {
                if self.activity.current() == lease {
                    let mut status = self.status.lock().map_err(|_| unavailable())?;
                    self.activity.check(lease)?;
                    if ["sync_local_changed", "sync_incoming_expired"]
                        .contains(&error.code.as_str())
                    {
                        status.incoming = None;
                    }
                    if error.code == "sync_conflict_expired" {
                        status.conflict = None;
                    }
                    status.phase = if error.code == "sync_local_changed" {
                        "pending"
                    } else {
                        "error"
                    }
                    .into();
                    status.error_code = Some(error.code.clone());
                }
                Err(error)
            }
        }
    }
}
fn context(
    ctx: &SyncContext<'_>,
    state: &WorkspaceSync,
    workspace: Option<&str>,
    lease: u64,
) -> DriverResult<(ReplicaIdentity, String)> {
    let storage = state
        .activity
        .guard(state.driver.clone(), lease)
        .storage_account()?;
    ctx.identity.try_access(|service| {
        let user = service.verified_user_id()?;
        // Never bind a previous user's local dataset to a newly signed-in user.
        let stored = SyncService::stored_identity(&state.directory)?;
        if stored
            .as_ref()
            .is_some_and(|old| old.user_id != user || old.storage != storage)
        {
            return Err(DriverError::invalid_state("sync_account_changed"));
        }
        let catalog = service.cloud_workspaces(&storage)?;
        state.check(lease)?;
        let selected = workspace.or_else(|| stored.as_ref().map(|old| old.workspace_id.as_str()));
        let chosen = match selected {
            Some(id) => catalog
                .workspaces
                .iter()
                .find(|w| w.id == id)
                .ok_or_else(|| DriverError::invalid_state("sync_scope_mismatch"))?,
            None if catalog.workspaces.len() == 1 => &catalog.workspaces[0],
            None => {
                return Err(DriverError::invalid_state(
                    "sync_workspace_selection_required",
                ))
            }
        };
        Ok((
            ReplicaIdentity {
                user_id: catalog.user_id,
                workspace_id: chosen.id.clone(),
                storage,
            },
            chosen.label.clone(),
        ))
    })
}
fn verify_current(
    ctx: &SyncContext<'_>,
    state: &WorkspaceSync,
    identity: &ReplicaIdentity,
    lease: u64,
) -> DriverResult<()> {
    let user = ctx.identity.try_access(|s| s.verified_user_id())?;
    if user != identity.user_id
        || state
            .activity
            .guard(state.driver.clone(), lease)
            .storage_account()?
            != identity.storage
    {
        return Err(DriverError::invalid_state("sync_account_changed"));
    }
    Ok(())
}
fn snapshot(ctx: &SyncContext<'_>, work: &mut Work) -> DriverResult<()> {
    let prepared = {
        let store = ctx.workspace.lock().map_err(|_| unavailable())?;
        if work.snapshot.as_ref().is_some_and(|s| {
            s.generation == store.sync_generation()
                && s.captured.elapsed() < Duration::from_secs(60)
        }) {
            return Ok(());
        }
        store.prepare_sync_snapshot().map_err(core_error)?
    };
    let generation = prepared.generation;
    let snapshot = prepared.finish().map_err(core_error)?;
    if ctx
        .workspace
        .lock()
        .map_err(|_| unavailable())?
        .sync_generation()
        != generation
    {
        return Err(DriverError::invalid_state("sync_local_changed"));
    }
    work.snapshot = Some(CachedSnapshot {
        generation,
        captured: Instant::now(),
        snapshot,
    });
    Ok(())
}
fn apply(
    ctx: &SyncContext<'_>,
    state: &WorkspaceSync,
    lease: u64,
    snapshot: &SyncSnapshot,
    expected: &str,
) -> DriverResult<()> {
    state.check(lease)?;
    ctx.workspace.replace(
        ctx.audio,
        "sync_workspace_busy",
        || state.activity.refresh(None).map(|_| ()),
        |store| {
            state.check(lease)?;
            snapshot
                .apply(store, expected)
                .map(|_| ())
                .map_err(core_error)
        },
    )
}
fn perform(
    ctx: &SyncContext<'_>,
    state: &WorkspaceSync,
    action: SyncAction,
    lease: u64,
) -> DriverResult<SyncStatus> {
    let mut work = match state.work.try_lock() {
        Ok(work) => work,
        Err(_) if matches!(action, SyncAction::Tick) => return state.status(),
        Err(_) => return Err(DriverError::invalid_state("sync_busy")),
    };
    state.activity.refresh(None)?;
    state.check(lease)?;
    let enabling = matches!(action, SyncAction::Enable(_));
    if !enabling && !state.preferences()?.enabled {
        return state.status();
    }
    let support = state.support()?;
    if !support.configured {
        return Err(DriverError::invalid_state("cloud_not_configured"));
    }
    if enabling || work.service.is_none() || work.lease != lease {
        let selected = match &action {
            SyncAction::Enable(id) => id.as_deref(),
            _ => None,
        };
        let (identity, label) = context(ctx, state, selected, lease)?;
        state.check(lease)?;
        let mut service = SyncService::open(
            state.activity.guard(state.driver.clone(), lease),
            &state.directory,
            identity.clone(),
        )?;
        service.enable()?;
        state.check(lease)?;
        if state.preferences()?.reconcile {
            service.require_reconciliation()?;
        }
        // Configuration and its lease are committed together. pause() invalidates
        // the epoch before waiting for this preferences mutex.
        state.change_preferences_checked(Some(lease), |p| {
            p.enabled = true;
            p.reconcile = false;
        })?;
        state.check(lease)?;
        work.service = Some(service);
        work.identity = Some(identity);
        work.lease = lease;
        work.snapshot = None;
        let mut status = state.status.lock().map_err(|_| unavailable())?;
        state.check(lease)?;
        status.enabled = true;
        status.workspace_label = Some(label);
        status.phase = "pending".into();
        status.error_code = None;
        if enabling {
            return Ok(status.clone());
        }
    }
    verify_current(
        ctx,
        state,
        work.identity.as_ref().ok_or_else(unavailable)?,
        lease,
    )?;
    state.check(lease)?;
    if matches!(action, SyncAction::Tick) && state.status()?.conflict.is_some() {
        return state.status();
    }
    state.status.lock().map_err(|_| unavailable())?.phase = "syncing".into();
    let report = match action {
        SyncAction::Apply(token) => {
            let report = work
                .service
                .as_mut()
                .ok_or_else(unavailable)?
                .apply_prepared(&token, |snapshot, expected| {
                    apply(ctx, state, lease, snapshot, expected)
                })?;
            work.snapshot = None;
            report
        }
        SyncAction::Resolve(token, use_local) => {
            snapshot(ctx, &mut work)?;
            let Work {
                service, snapshot, ..
            } = &mut *work;
            let report = service.as_mut().ok_or_else(unavailable)?.resolve(
                &token,
                use_local,
                &snapshot.as_ref().ok_or_else(unavailable)?.snapshot,
                |snapshot, expected| apply(ctx, state, lease, snapshot, expected),
            )?;
            if !use_local {
                work.snapshot = None;
            }
            report
        }
        _ => {
            snapshot(ctx, &mut work)?;
            let Work {
                service, snapshot, ..
            } = &mut *work;
            service
                .as_mut()
                .ok_or_else(unavailable)?
                .prepare_synchronize(&snapshot.as_ref().ok_or_else(unavailable)?.snapshot)?
        }
    };
    state.check(lease)?;
    let current = work.snapshot.as_ref().is_none_or(|cache| {
        ctx.workspace
            .lock()
            .map(|s| s.sync_generation() == cache.generation)
            .unwrap_or(false)
    });
    state.remember_report(lease, report, current)
}
pub enum SyncAction {
    Enable(Option<String>),
    Tick,
    Apply(String),
    Resolve(String, bool),
}
