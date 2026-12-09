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
use hm_application::research::chat::{self, ModelConfig, ModelProvider, Turn};
#[tauri::command]
pub async fn research_models(provider: ModelProvider, token: String) -> DriverResult<Vec<String>> {
    tauri::async_runtime::spawn_blocking(move || chat::models(provider, token.trim()))
        .await
        .map_err(|_| failure())?
}
#[tauri::command]
pub async fn research_model_save(
    app: AppHandle,
    provider: ModelProvider,
    token: String,
    model: String,
) -> DriverResult<()> {
    run(app, move |s| {
        let token = token.trim();
        if !chat::models(provider, token)?.contains(&model) {
            return Err(DriverError::invalid_state("research_model_invalid"));
        }
        let data = serde_json::to_string(&ModelConfig {
            model,
            token: token.into(),
        })
        .map_err(|_| failure())?;
        s.credentials.save(provider.key(), Some(&data))
    })
    .await
}
#[tauri::command]
pub async fn research_model_status(
    app: AppHandle,
    provider: ModelProvider,
) -> DriverResult<Option<String>> {
    run(app, move |s| {
        if !s.credentials.installed() {
            return Ok(None);
        }
        s.credentials
            .load(provider.key())?
            .map(|data| {
                serde_json::from_str::<ModelConfig>(&data)
                    .map(|c| c.model)
                    .map_err(|_| failure())
            })
            .transpose()
    })
    .await
}
#[tauri::command]
pub async fn research_model_remove(app: AppHandle, provider: ModelProvider) -> DriverResult<()> {
    run(app, move |s| s.credentials.save(provider.key(), None)).await
}
#[tauri::command]
pub async fn research_answer(
    app: AppHandle,
    provider: ModelProvider,
    question: String,
    history: Vec<Turn>,
) -> DriverResult<String> {
    run(app, move |s| {
        let data = s
            .credentials
            .load(provider.key())?
            .ok_or_else(|| DriverError::invalid_state("research_not_configured"))?;
        chat::answer(
            provider,
            serde_json::from_str(&data).map_err(|_| failure())?,
            &question,
            &history,
        )
    })
    .await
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
