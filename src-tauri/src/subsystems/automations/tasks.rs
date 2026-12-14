use super::{local, workspace_owner, Automations};
use crate::AppState;
use chrono::Utc;
use hm_application::{
    automations::agent_tasks::{Claim, Definition},
    model_chat::{agent::CaseReader, Event, Finish, ModelChat},
};
use hm_runtime::platform::DriverError;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Action {
    Providers,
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
fn validate_target(app: &AppHandle, spec: &Definition) -> Result<(), String> {
    if !spec.case_id.is_nil() {
        app.state::<AppState>()
            .0
            .check_case(&spec.case_id.to_string())
            .map_err(|e| e.code)?;
    }
    Ok(())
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
        Ok(()) => model.run_scheduled(&claim, &workspace.0, &guard).await,
        Err(e) => Err(e),
    };
    let (state, session, issue) = match &result {
        Ok(r) if r.history_saved == Some(false) => {
            ("failed", None, Some("model_history_unavailable"))
        }
        Ok(r) => (
            match r.state {
                Finish::Complete => "complete",
                Finish::Length => "length",
                Finish::Waiting => "waiting",
                Finish::Stopped => "interrupted",
            },
            r.conversation_id.as_deref(),
            None,
        ),
        Err(e) => ("failed", None, Some(e.code.as_str())),
    };
    app.state::<Automations>()
        .lock()?
        .finish_agent_task(&claim, state, session, issue)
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
    let owner = workspace_owner(app)?;
    let state = app.state::<Automations>();
    let now = Utc::now();
    match request {
        Action::Providers => Ok(json!(app.state::<ModelChat>().scheduled_providers())),
        Action::List => Ok(json!(state
            .lock()?
            .agent_tasks(&owner)
            .map_err(|e| e.to_string())?)),
        Action::Runs { id } => Ok(json!(state
            .lock()?
            .agent_runs(&owner, &id)
            .map_err(|e| e.to_string())?)),
        Action::Save { id, spec } => {
            validate_target(app, &spec)?;
            app.state::<ModelChat>()
                .check_scheduled_connection(&spec.provider, &spec.connection)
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
