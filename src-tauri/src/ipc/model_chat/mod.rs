//! Local IPC boundary. The application layer coordinates every model turn.
use hm_application::documents::DocumentService;
use hm_application::model_chat::*;
use hm_runtime::platform::{DriverError, DriverResult};
use tauri::{AppHandle, Manager, WebviewWindow};
pub mod archive;
#[cfg(windows)]
pub(crate) mod chatgpt;
#[cfg(windows)]
pub(crate) mod companion;
pub(crate) mod configuration;
pub mod sessions;
pub mod tools;
use crate::ModelCredentials;
#[cfg(windows)]
use sessions::CompanionView;

fn error(code: &str) -> DriverError {
    DriverError::invalid_state(code)
}
fn local(w: &WebviewWindow) -> DriverResult<()> {
    if w.label() == "main" {
        Ok(())
    } else {
        Err(error("permission_denied"))
    }
}
pub(super) fn skill_owner(window: &WebviewWindow, case_id: &str) -> DriverResult<String> {
    local(window)?;
    let owner = crate::workspace_owner(window.app_handle())?;
    if case_id != "00000000-0000-0000-0000-000000000000" {
        agent::CaseReader::check_case(&window.state::<crate::AppState>().0, case_id)?;
    }
    Ok(owner)
}

pub(super) fn verify_owner(window: &WebviewWindow, case: &str, owner: &str) -> DriverResult<()> {
    if skill_owner(window, case)? != owner {
        return Err(error("sync_account_changed"));
    }
    Ok(())
}
fn can_draft(app: &AppHandle) -> bool {
    app.state::<crate::RuntimeState>()
        .supports_personal_wechat()
}

#[cfg(desktop)]
fn register_message(app: &AppHandle, owner: &str, draft: &str) -> DriverResult<()> {
    if !can_draft(app) {
        return Err(error("agent_wechat_unavailable"));
    }
    super::automations::personal::register_draft(app, owner, draft).map_err(DriverError::io)
}

#[cfg(mobile)]
fn register_message(_: &AppHandle, _: &str, _: &str) -> DriverResult<()> {
    Err(error("agent_wechat_unavailable"))
}
