use super::{local, Automations};
use crate::subsystems::{identity::verified, sync::SyncState};
use crate::AppState;
use hm_application::automations::{
    CountSnapshot, DigestSubscriptionDriver, SubscriptionAction, SubscriptionStatus,
};
use hm_runtime::platform::DriverError;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

pub(crate) fn workspace_changed(app: &AppHandle) {
    let Some(state) = app.try_state::<Automations>() else {
        return;
    };
    state.digest_dirty.store(true, Ordering::Release);
    let Some(permit) = state.digest_updates.try_enter() else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Automations>();
        while state.digest_dirty.swap(false, Ordering::AcqRel) {
            let error = sync_digest(&app).err().unwrap_or_default();
            crate::subsystems::health::report(
                &app,
                std::collections::BTreeMap::from([("digestWechatError".into(), error)]),
            );
        }
        drop(permit);
        if state.digest_dirty.load(Ordering::Acquire) {
            workspace_changed(&app);
        }
    });
}

#[tauri::command]
pub async fn digest_wechat_settings(
    window: WebviewWindow,
    request: SubscriptionAction,
) -> Result<SubscriptionStatus, String> {
    let app = local(&window)?.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let tasks = app.state::<Automations>();
        let device = tasks
            .lock()?
            .digest_device_id()
            .map_err(|e| e.to_string())?;
        let status = verified(&app, |id| {
            let owner = id.digest_account()?;
            if matches!(request, SubscriptionAction::Begin) {
                app.state::<SyncState>().check_digest_owner(&owner)?;
                if !tasks
                    .lock()
                    .map_err(DriverError::io)?
                    .source_belongs_to(&owner)
                    .map_err(DriverError::io)?
                {
                    return Err(DriverError::invalid_state("wechat_workspace_owner"));
                }
            }
            let status = id
                .settings(&owner, &device, &request)
                .map_err(|e| DriverError::invalid_state(&e))?;
            tasks
                .lock()
                .map_err(DriverError::io)?
                .cache_subscription(&owner, if status.source { status.binding } else { None })
                .map_err(DriverError::io)?;
            Ok(status)
        })
        .map_err(|e| e.code)?;
        if status.available && status.source && status.binding.is_some() {
            if let Err(error) = sync_digest(&app) {
                crate::subsystems::health::report(
                    &app,
                    std::collections::BTreeMap::from([("digestWechatError".into(), error)]),
                );
            }
        }
        Ok(status)
    })
    .await
    .map_err(|_| String::from("wechat_unavailable"))?
}
pub fn sync_digest(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<Automations>();
    if !state
        .lock()?
        .has_subscription()
        .map_err(|e| e.to_string())?
    {
        return Ok(());
    }
    verified(app, |id| {
        let owner = match id.digest_account() {
            Ok(owner) => owner,
            Err(e) if e.code == "wechat_sign_in" => return Ok(()),
            Err(e) => return Err(e),
        };
        let Some((binding, previous, last_sync)) = state
            .lock()
            .map_err(DriverError::io)?
            .subscription_device(&owner)
            .map_err(DriverError::io)?
        else {
            return Ok(());
        };
        app.state::<SyncState>().check_digest_owner(&owner)?;
        let zone = iana_time_zone::get_timezone()
            .map_err(|_| DriverError::invalid_state("wechat_timezone"))?;
        let (device, plan) = {
            let tasks = state.lock().map_err(DriverError::io)?;
            (
                tasks.digest_device_id().map_err(DriverError::io)?,
                tasks.subscription_plan(zone).map_err(DriverError::io)?,
            )
        };
        let now = chrono::Local::now();
        let tasks = app
            .state::<AppState>()
            .0
            .lock()
            .map_err(|_| DriverError::invalid_state("workspace_busy"))?
            .outstanding_tasks()
            .map_err(DriverError::io)?;
        let snapshot = CountSnapshot::from_tasks(now.date_naive(), tasks);
        let key = snapshot.content_key(&plan).map_err(DriverError::io)?;
        if previous.as_ref() == Some(&key) && now.timestamp() - last_sync < 86400 {
            return Ok(());
        }
        let active = id
            .synchronize(&owner, &device, &binding, &plan, &snapshot)
            .map_err(|e| DriverError::invalid_state(&e))?;
        let tasks = state.lock().map_err(DriverError::io)?;
        if active {
            tasks
                .mark_subscription_synced(&owner, &binding, &key, now.timestamp())
                .map_err(DriverError::io)?;
        } else {
            tasks
                .cache_subscription(&owner, None)
                .map_err(DriverError::io)?;
        }
        let _ = app.emit("daily-digest-changed", ());
        Ok(())
    })
    .map_err(|e| e.code)
}
