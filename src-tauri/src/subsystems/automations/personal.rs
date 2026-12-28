//! Assemble the local schedule, per-workspace consent, model tool and device transport.
use super::{local, workspace_owner as owner, Automations};
use hm_application::identity::IdentitySession;
use hm_application::sync::WorkspaceSync;
use hm_application::{
    automations::personal::{Dispatch, PersonalInboxDriver, Planner},
    model_chat::ModelChat,
};
use hm_runtime::platform::DriverError;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    Status,
    MessageStatus {
        id: String,
    },
    RejectDraft {
        id: String,
    },
    SendDraft {
        session: String,
        id: String,
        binding: Uuid,
    },
    Start,
    Poll {
        id: String,
        pin: Option<String>,
    },
    Cancel {
        id: String,
    },
    Unlink,
    Authorize {
        enabled: bool,
        planner: Option<Planner>,
    },
    Test,
}
fn driver(app: &AppHandle) -> Result<Arc<dyn PersonalInboxDriver>, String> {
    app.try_state::<Arc<dyn PersonalInboxDriver>>()
        .map(|driver| driver.inner().clone())
        .ok_or_else(|| "personal_wechat_unavailable".into())
}
fn status(app: &AppHandle) -> Result<Value, String> {
    let d = driver(app)?;
    let state = app.state::<Automations>();
    let i = state.lock()?.inbox().map_err(|e| e.to_string())?;
    let Some(i) = i else {
        return Ok(json!({"paired":false,"enabled":false,"active":false,"receipts":[]}));
    };
    if i.owner != owner(app)? {
        return Ok(json!({"paired":false,"enabled":false,"active":false,"receipts":[]}));
    }
    let health = app
        .state::<crate::subsystems::health::RuntimeHealth>()
        .snapshot()?;
    Ok(
        json!({"paired":true,"binding":i.binding,"active":d.active(&i.binding)?,"enabled":i.enabled,"planner":i.planner,
        "problem":health.get("personalWechatError").filter(|s|!s.is_empty()),
        "receipts":state.lock()?.personal_receipts(&i.binding).map_err(|e|e.to_string())?}),
    )
}
fn notify(app: &AppHandle) {
    let _ = app.emit("daily-digest-changed", ());
}
pub(in crate::subsystems) fn register_draft(
    app: &AppHandle,
    owner: &str,
    id: &str,
) -> Result<(), String> {
    app.state::<Automations>()
        .lock()?
        .register_message_draft(owner, id)
        .map_err(|e| e.to_string())
}
/// Both confirmed chat drafts and explicitly authorized task results pass through this gate.
pub(super) fn send_message(
    app: &AppHandle,
    expected: &str,
    binding: &str,
    id: &str,
    text: &str,
) -> Result<String, String> {
    let state = app.state::<Automations>();
    let d = driver(app)?;
    let _gate = state
        .personal_send
        .lock()
        .map_err(|_| "personal_wechat_busy")?;
    app.state::<IdentitySession>()
        .with_local_owner(|current| {
            if current != expected {
                return Err(DriverError::invalid_state("sync_account_changed"));
            }
            app.state::<WorkspaceSync>()
                .check_workspace_owner(current)?;
            let permit = state
                .lock()
                .map_err(DriverError::io)?
                .authorize_message(current, id, binding, text)
                .map_err(hm_application::errors::core_error)?;
            let result = match permit {
                Dispatch::Existing(status) => return Ok(status),
                Dispatch::Ready(permit) => permit.send(d.as_ref()),
            };
            state
                .lock()
                .map_err(DriverError::io)?
                .finish_message(current, id, &result)
                .map_err(DriverError::io)?;
            Ok(result.key().to_owned())
        })
        .map_err(|e| e.detail.unwrap_or(e.code))
}
fn edit(app: &AppHandle, a: Action) -> Result<Value, String> {
    let d = driver(app)?;
    if matches!(a, Action::Status) {
        return status(app);
    }
    let owner_id = owner(app)?;
    let state = app.state::<Automations>();
    match a {
        Action::Status => unreachable!(),
        Action::MessageStatus { id } => Ok(json!(state
            .lock()?
            .message_state(&owner_id, &id)
            .map_err(|e| e.to_string())?)),
        Action::RejectDraft { id } => {
            state
                .lock()?
                .reject_message(&owner_id, &id)
                .map_err(|e| e.to_string())?;
            Ok(json!("canceled"))
        }
        Action::SendDraft {
            session,
            id,
            binding,
        } => {
            let draft = app
                .state::<ModelChat>()
                .session(&owner_id, &session)
                .map_err(|e| e.code)?
                .message_draft(&id)
                .map_err(|e| e.code)?;
            Ok(json!(send_message(
                app,
                &owner_id,
                &binding.to_string(),
                &id,
                &draft.text
            )?))
        }
        Action::Start => Ok(json!(d.start(&owner_id)?)),
        Action::Cancel { id } => {
            d.cancel(&id);
            Ok(Value::Null)
        }
        Action::Poll { id, pin } => {
            let (stage, new) = d.poll(&owner_id, &id, pin.as_deref())?;
            if let Some(new) = new {
                let _gate = state
                    .personal_send
                    .lock()
                    .map_err(|_| "personal_wechat_busy")?;
                let bind = (|| {
                    if owner(app)? != owner_id {
                        return Err("personal_binding_changed".into());
                    }
                    let mut tasks = state.lock()?;
                    let previous = tasks.inbox().map_err(|e| e.to_string())?;
                    tasks
                        .pair_inbox(&owner_id, new)
                        .map_err(|e| e.to_string())?;
                    Ok::<_, String>(previous)
                })();
                match bind {
                    Ok(Some(old)) => d.forget(&old.binding)?,
                    Ok(None) => {}
                    Err(e) => {
                        d.forget(&new.to_string())?;
                        return Err(e);
                    }
                }
                notify(app);
            }
            Ok(json!(stage))
        }
        Action::Unlink | Action::Authorize { .. } | Action::Test => {
            let _gate = state
                .personal_send
                .lock()
                .map_err(|_| "personal_wechat_busy")?;
            let inbox = state
                .lock()?
                .inbox()
                .map_err(|e| e.to_string())?
                .filter(|i| i.owner == owner_id)
                .ok_or("personal_binding_changed")?;
            match a {
                Action::Unlink => {
                    state.lock()?.forget_inbox().map_err(|e| e.to_string())?;
                    d.forget(&inbox.binding)?;
                }
                Action::Authorize { enabled, planner } => {
                    let model = app.state::<ModelChat>();
                    if let Some(route) = planner.as_ref().filter(|_| enabled) {
                        tauri::async_runtime::block_on(model.digest_planner(route))
                            .map_err(|e| e.code)?;
                    }
                    state
                        .lock()?
                        .authorize_inbox(&owner_id, &inbox.binding, enabled, planner.as_ref())
                        .map_err(|e| e.to_string())?;
                }
                Action::Test => {
                    let receipt = d.send_to_self(
                        &inbox.binding,
                        &Uuid::new_v4().to_string(),
                        "案笺微信连接测试。你已连接这台电脑。",
                    );
                    return Ok(json!({"state":receipt.key()}));
                }
                _ => unreachable!(),
            }
            notify(app);
            status(app)
        }
    }
}
#[tauri::command]
pub async fn personal_wechat(window: WebviewWindow, request: Action) -> Result<Value, String> {
    let app = local(&window)?.clone();
    tauri::async_runtime::spawn_blocking(move || edit(&app, request))
        .await
        .map_err(|_| "personal_wechat_busy".to_string())?
}
fn dispatch(app: &AppHandle, d: &dyn PersonalInboxDriver, owner_id: &str) -> Result<(), String> {
    let state = app.state::<Automations>();
    let Some(inbox) = state
        .lock()?
        .inbox()
        .map_err(|e| e.to_string())?
        .filter(|i| i.owner == owner_id && i.enabled)
    else {
        return Ok(());
    };
    let day = chrono::Local::now().date_naive().to_string();
    let active = d.active(&inbox.binding)?;
    let Some(job) = state
        .lock()?
        .claim_personal(owner_id, &day, active)
        .map_err(|e| e.to_string())?
    else {
        return Ok(());
    };
    let model = app.state::<ModelChat>();
    if let Err(e) = tauri::async_runtime::block_on(model.request_digest_skill(&job)) {
        state
            .lock()?
            .planner_failed(&job.id)
            .map_err(|e| e.to_string())?;
        notify(app);
        return Err(e.code);
    }
    let _gate = state
        .personal_send
        .lock()
        .map_err(|_| "personal_wechat_busy")?;
    let today = chrono::Local::now().date_naive().to_string();
    let result = app.state::<IdentitySession>().with_local_owner(|current| {
        app.state::<WorkspaceSync>()
            .check_workspace_owner(current)?;
        let started = state
            .lock()
            .map_err(DriverError::io)?
            .begin_personal_send(&job, current, &today)
            .map_err(DriverError::io)?;
        // The daily task database stays available while the network call is in flight.
        if let Some(permit) = started {
            let receipt = permit.send(d);
            state
                .lock()
                .map_err(DriverError::io)?
                .finish_personal(&job.id, &receipt)
                .map_err(DriverError::io)
        } else {
            state
                .lock()
                .map_err(DriverError::io)?
                .cancel_personal_plan(&job.id)
                .map_err(DriverError::io)
        }
    });
    if let Err(e) = result {
        state
            .lock()?
            .retry_personal_plan(&job.id)
            .map_err(|e| e.to_string())?;
        return Err(e.code);
    }
    notify(app);
    Ok(())
}
pub fn cycle(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<Automations>();
    let Some(i) = state.lock()?.inbox().map_err(|e| e.to_string())? else {
        return Ok(());
    };
    let current = owner(app)?;
    if i.owner != current {
        return Ok(());
    }
    let d = driver(app)?;
    dispatch(app, d.as_ref(), &current)?;
    if d.refresh(&i.binding)? {
        state
            .lock()?
            .activate_inbox(&i.binding, &chrono::Local::now().date_naive().to_string())
            .map_err(|e| e.to_string())?;
        notify(app);
        dispatch(app, d.as_ref(), &current)?;
    }
    Ok(())
}
