use super::{local, workspace_owner, Automations};
use crate::AppState;
use chrono::Utc;
use hm_application::{
    automations::agent_tasks::{Claim, Definition},
    model_chat::{Event, ModelChat},
};
use hm_runtime::platform::DriverError;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Action {
    Providers,
    DigestProviders,
    List,
    Runs {
        id: String,
    },
    Save {
        id: Option<String>,
        spec: Definition,
    },
    Enable {
        id: String,
        enabled: bool,
    },
    Run {
        id: String,
    },
}
fn changed(app: &AppHandle) {
    let _ = app.emit("automation-tasks-changed", ());
}
async fn execute(app: &AppHandle, owner: &str, claim: Claim) -> Result<(), String> {
    changed(app);
    let model = app.state::<ModelChat>();
    let workspace = app.state::<AppState>();
    let guard = |event| {
        if matches!(event, Event::Delta(_)) {
            return Ok(());
        }
        if workspace_owner(app).as_deref() != Ok(owner) {
            return Err(DriverError::invalid_state("sync_account_changed"));
        }
        if let Event::Submitted(session) = event {
            app.state::<Automations>()
                .lock()
                .map_err(DriverError::io)?
                .record_agent_session(&claim.id, &session)
                .map_err(DriverError::io)?;
        }
        Ok(())
    };
    let result = match guard(Event::Ready) {
        Ok(()) => {
            model
                .run_scheduled(&claim, owner, &workspace.0, &guard)
                .await
        }
        Err(e) => Err(e),
    };
    if let (Some(binding), Ok(reply)) = (&claim.spec.wechat_binding, &result) {
        if reply.state == hm_application::model_chat::Finish::Complete
            && reply.history_saved == Some(true)
        {
            let handle = app.clone();
            let account = owner.to_owned();
            let id = claim.id.clone();
            let binding = binding.to_string();
            let answer = reply.answer.clone();
            let sent = tauri::async_runtime::spawn_blocking(move || {
                super::personal::send_message(&handle, &account, &binding, &id, &answer)
            })
            .await;
            if !matches!(sent, Ok(Ok(_))) {
                app.state::<Automations>()
                    .lock()?
                    .stop_queued_message(owner, &claim.id)
                    .map_err(|e| e.to_string())?;
            }
        }
    }
    app.state::<Automations>()
        .lock()?
        .finish_agent_task(&claim, &result)
        .map_err(|e| e.to_string())?;
    changed(app);
    Ok(())
}
pub fn due(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<Automations>();
    if !state
        .lock()?
        .has_due_agent_tasks(Utc::now())
        .map_err(|e| e.to_string())?
    {
        return Ok(());
    }
    let owner = workspace_owner(app)?;
    // Process ready tasks serially so two schedules can use the same model and case.
    for _ in 0..16 {
        if workspace_owner(app)? != owner {
            break;
        }
        let job = state
            .lock()?
            .claim_agent_task(&owner, None, Utc::now())
            .map_err(|e| e.to_string())?;
        let Some(job) = job else { break };
        tauri::async_runtime::block_on(execute(app, &owner, job))?;
    }
    Ok(())
}
#[tauri::command]
pub async fn automation_tasks(window: WebviewWindow, request: Action) -> Result<Value, String> {
    let app = local(&window)?;
    let host = app.clone();
    let owner = tauri::async_runtime::spawn_blocking(move || workspace_owner(&host))
        .await
        .map_err(|_| "identity_service_unavailable".to_owned())??;
    let state = app.state::<Automations>();
    let now = Utc::now();
    match request {
        Action::Providers => Ok(json!(app.state::<ModelChat>().scheduled_providers())),
        Action::DigestProviders => Ok(json!(app.state::<ModelChat>().digest_providers())),
        Action::List => Ok(json!(state
            .lock()?
            .agent_tasks(&owner)
            .map_err(|e| e.to_string())?)),
        Action::Runs { id } => Ok(json!(state
            .lock()?
            .agent_runs(&owner, &id)
            .map_err(|e| e.to_string())?)),
        Action::Save { id, spec } => {
            app.state::<ModelChat>()
                .validate_scheduled_task(&spec, &app.state::<AppState>().0)
                .await
                .map_err(|e| e.code)?;
            if workspace_owner(app)? != owner {
                return Err("sync_account_changed".into());
            }
            let id = state
                .lock()?
                .save_agent_task(&owner, id.as_deref(), spec, Utc::now())
                .map_err(|e| e.to_string())?;
            changed(app);
            Ok(json!(id))
        }
        Action::Enable { id, enabled } => {
            state
                .lock()?
                .enable_agent_task(&owner, &id, enabled, now)
                .map_err(|e| e.to_string())?;
            changed(app);
            Ok(Value::Null)
        }
        Action::Run { id } => {
            let claim = state
                .lock()?
                .claim_agent_task(&owner, Some(&id), now)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "任务不可用".to_owned())?;
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = execute(&handle, &owner, claim).await {
                    super::super::health::report(
                        &handle,
                        std::collections::BTreeMap::from([("automationTaskError".into(), e)]),
                    );
                }
            });
            Ok(Value::Null)
        }
    }
}
