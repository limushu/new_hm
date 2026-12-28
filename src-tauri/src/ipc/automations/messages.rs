use super::{local, status, AutomationStatus, Automations};
use hm_application::automations::ScheduledTasks;
use hm_application::identity::IdentitySession;
use hm_runtime::platform::DriverError;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum SmsSetting {
    Challenge { phone: String },
    Verify { challenge: Uuid, code: String },
    Enable { enabled: bool },
    Unlink,
}
pub fn dispatch(app: &AppHandle) -> Result<(), String> {
    let now = chrono::Local::now();
    let state = app.state::<Automations>();
    let job = state
        .lock()?
        .claim_sms(now.timestamp())
        .map_err(|e| e.to_string())?;
    let Some(job) = job else { return Ok(()) };
    let result = app.state::<IdentitySession>().serialized(|id| {
        ScheduledTasks::dispatch_sms(id, &job, &now.date_naive().to_string())
            .map_err(|s| DriverError::invalid_state(&s))
    });
    let changed = state
        .lock()?
        .settle_sms(
            &job,
            result.as_ref().ok().copied(),
            now.timestamp(),
            now.date_naive(),
        )
        .map_err(|e| e.to_string())?;
    if changed {
        let _ = app.emit("daily-digest-changed", ());
    }
    result.map(|_| ()).map_err(|e| e.code)
}
#[tauri::command]
pub async fn digest_sms_settings(
    window: WebviewWindow,
    request: SmsSetting,
) -> Result<Value, String> {
    let app = local(&window)?.clone();
    tauri::async_runtime::spawn_blocking(move || edit_subscription(&app, request))
        .await
        .map_err(|_| String::from("sms_unavailable"))?
}
fn edit_subscription(app: &AppHandle, request: SmsSetting) -> Result<Value, String> {
    let state = app.state::<Automations>();
    let _edit = state
        .sms_edits
        .try_enter()
        .ok_or_else(|| String::from("identity_busy"))?;
    match request {
        SmsSetting::Challenge { phone } => {
            let phone =
                hm_application::identity::digest_sms::MainlandPhone::try_from(phone.as_str())
                    .map_err(|e| e.code)?;
            let id = app
                .state::<IdentitySession>()
                .try_access(|s| s.sms_challenge(&phone))
                .map_err(|e| e.code)?;
            return Ok(json!({"challenge":id}));
        }
        SmsSetting::Verify { challenge, code } => {
            let (owner, recipient) = app
                .state::<IdentitySession>()
                .try_access(|s| s.sms_verify(challenge, &code))
                .map_err(|e| e.code)?;
            state
                .lock()?
                .bind(&owner, &recipient.binding.to_string(), &recipient.masked)
                .map_err(|e| e.to_string())?;
        }
        SmsSetting::Enable { enabled } => state
            .lock()?
            .set_sms_enabled(enabled)
            .map_err(|e| e.to_string())?,
        SmsSetting::Unlink => {
            let binding = {
                let mut tasks = state.lock()?;
                let binding = tasks.binding().map_err(|e| e.to_string())?;
                if binding.is_some() {
                    tasks.set_sms_enabled(false).map_err(|e| e.to_string())?;
                }
                binding
            };
            if let Some((owner, binding)) = binding {
                // Stop locally even while offline. A later unlink also clears the hosted record.
                let _ = app.emit("daily-digest-changed", ());
                app.state::<IdentitySession>()
                    .try_access(|s| s.sms_unlink(&owner, &binding))
                    .map_err(|e| e.code)?;
                state
                    .lock()?
                    .forget_recipient(&owner, &binding)
                    .map_err(|e| e.to_string())?;
            }
        }
    }
    let updated: AutomationStatus = status(app)?;
    let _ = app.emit("daily-digest-changed", ());
    Ok(json!(updated))
}
