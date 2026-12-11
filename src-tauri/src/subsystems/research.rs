use hm_application::research::{Catalog, ConnectionConfig, Session};
use hm_runtime::platform::{DriverError, DriverResult, IdentityDriver};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};
fn thread_key(case_id: &str) -> DriverResult<String> {
    if case_id.len() != 36
        || !case_id.bytes().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
    {
        return Err(DriverError::invalid_state("research_link_invalid"));
    }
    Ok(format!(
        "external.zhiexa.thread.{}",
        case_id.to_ascii_lowercase()
    ))
}
#[tauri::command]
pub async fn research_thread(app: AppHandle, case_id: String) -> DriverResult<Option<String>> {
    run(app, move |s| {
        if !s.credentials.installed() {
            return Ok(None);
        }
        s.credentials.load(&thread_key(&case_id)?)
    })
    .await
}
#[tauri::command]
pub async fn research_pin(
    app: AppHandle,
    case_id: String,
    url: Option<String>,
) -> DriverResult<()> {
    run(app, move |s| {
        let url = url
            .map(|s| hm_application::research::web_link(&s))
            .transpose()?;
        s.credentials.save(&thread_key(&case_id)?, url.as_deref())
    })
    .await
}
#[tauri::command]
pub async fn research_open(app: AppHandle, case_id: String) -> DriverResult<()> {
    use tauri_plugin_opener::OpenerExt;
    let url = research_thread(app.clone(), case_id)
        .await?
        .unwrap_or_else(|| hm_application::research::WEB_HOME.into());
    app.opener()
        .open_url(hm_application::research::web_link(&url)?, None::<&str>)
        .map_err(|_| failure())
}
const KEY: &str = "external.zhiexa.mcp";

pub struct Research {
    pub credentials: Box<dyn IdentityDriver>,
    pub session: Mutex<Option<Session>>,
}
fn failure() -> DriverError {
    DriverError::invalid_state("research_unavailable")
}
#[derive(serde::Serialize)]
pub struct Status {
    installed: bool,
    configured: bool,
}
async fn run<T: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(&Research) -> DriverResult<T> + Send + 'static,
) -> DriverResult<T> {
    tauri::async_runtime::spawn_blocking(move || f(&app.state::<Research>()))
        .await
        .map_err(|_| failure())?
}
#[tauri::command]
pub async fn research_status(app: AppHandle) -> DriverResult<Status> {
    run(app, |s| {
        let installed = s.credentials.installed();
        Ok(Status {
            installed,
            configured: installed && s.credentials.load(KEY)?.is_some(),
        })
    })
    .await
}
#[tauri::command]
pub async fn research_configure(
    app: AppHandle,
    endpoint: String,
    token: String,
) -> DriverResult<()> {
    run(app, move |s| {
        let mut current = s.session.try_lock().map_err(|_| failure())?;
        let c = ConnectionConfig::new(&endpoint, &token)?;
        let text = serde_json::to_string(&c).map_err(|_| failure())?;
        let session = Session::open(c)?;
        s.credentials.save(KEY, Some(&text))?;
        *current = Some(session);
        Ok(())
    })
    .await
}
#[tauri::command]
pub async fn research_disconnect(app: AppHandle) -> DriverResult<()> {
    run(app, |s| {
        let mut current = s.session.try_lock().map_err(|_| failure())?;
        s.credentials.save(KEY, None)?;
        current.take();
        Ok(())
    })
    .await
}
#[tauri::command]
pub async fn research_tools(app: AppHandle) -> DriverResult<Catalog> {
    run(app, |s| {
        let mut current = s.session.try_lock().map_err(|_| failure())?;
        let value = s
            .credentials
            .load(KEY)?
            .ok_or_else(|| DriverError::invalid_state("research_not_configured"))?;
        let c = serde_json::from_str(&value).map_err(|_| failure())?;
        let session = Session::open(c)?;
        let result = session.catalog();
        *current = Some(session);
        Ok(result)
    })
    .await
}
#[tauri::command]
pub async fn research_call(
    app: AppHandle,
    connection: String,
    name: String,
    arguments: serde_json::Value,
) -> DriverResult<String> {
    run(app, move |s| {
        s.session
            .try_lock()
            .map_err(|_| failure())?
            .as_mut()
            .ok_or_else(|| DriverError::invalid_state("research_not_configured"))?
            .call(&connection, &name, arguments)
    })
    .await
}
