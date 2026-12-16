//! Model profiles and approved attachment previews belong to the conversation service.
use super::{error, ModelCredentials};
use hm_runtime::platform::DriverResult;
use tauri::{AppHandle, Manager};
#[tauri::command]
pub async fn model_prepare_reference(
    window: tauri::WebviewWindow,
    case_id: String,
    id: String,
    provider: String,
) -> DriverResult<hm_application::model_chat::attachments::Reference> {
    super::local(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<crate::AppState>();
        let store = state.0.lock()?;
        window
            .state::<super::ModelChat>()
            .prepare_reference(&store, &case_id, &id, &provider)
    })
    .await
    .map_err(|_| error("research_unavailable"))?
}
#[tauri::command]
pub async fn model_original_file(
    window: tauri::WebviewWindow,
    case_id: String,
    id: String,
) -> DriverResult<hm_application::model_chat::FileRef> {
    super::local(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<crate::AppState>();
        let store = state.0.lock()?;
        hm_application::model_chat::originals::read(&store, &case_id, &id).map(|(file, _)| file)
    })
    .await
    .map_err(|_| error("research_unavailable"))?
}
#[derive(serde::Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ExcerptSource {
    Text { text: String, truncated: bool },
    Pdf { path: String },
}
#[tauri::command]
pub async fn model_material_excerpt(
    window: tauri::WebviewWindow,
    case_id: String,
    id: String,
) -> DriverResult<ExcerptSource> {
    super::local(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        use hm_application::model_chat::excerpt::{self, MaterialExcerpt};
        let cell = window.state::<crate::AppState>();
        let result = {
            let store = cell.0.lock()?;
            excerpt::read(&store, &case_id, &id)?
        };
        match result {
            MaterialExcerpt::Text { text, truncated } => {
                Ok(ExcerptSource::Text { text, truncated })
            }
            MaterialExcerpt::Pdf(path) => {
                window
                    .asset_protocol_scope()
                    .allow_file(&path)
                    .map_err(|_| error("research_attachment_invalid"))?;
                Ok(ExcerptSource::Pdf {
                    path: path.to_string_lossy().into_owned(),
                })
            }
        }
    })
    .await
    .map_err(|_| error("research_unavailable"))?
}

async fn run<T: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(&ModelCredentials) -> DriverResult<T> + Send + 'static,
) -> DriverResult<T> {
    tauri::async_runtime::spawn_blocking(move || f(&app.state::<ModelCredentials>()))
        .await
        .map_err(|_| error("research_unavailable"))?
}
use hm_application::model_chat::providers::profiles::{self as chat, ModelProfile, ModelProvider};
#[tauri::command]
pub async fn research_models(
    app: AppHandle,
    provider: ModelProvider,
    endpoint: Option<String>,
    token: String,
) -> DriverResult<Vec<String>> {
    run(app, move |s| {
        chat::models(s.0.as_ref(), provider, endpoint.as_deref(), &token)
    })
    .await
}
#[tauri::command]
pub async fn research_model_save(
    app: AppHandle,
    provider: ModelProvider,
    token: String,
    model: String,
    endpoint: Option<String>,
    expected_connection: Option<String>,
) -> DriverResult<()> {
    run(app, move |s| {
        let _guard = s.1.lock().map_err(|_| error("research_unavailable"))?;
        if let Some(expected) = expected_connection {
            if chat::profile(s.0.as_ref(), provider)?
                .as_ref()
                .map(|p| &p.connection)
                != Some(&expected)
            {
                return Err(super::error("research_endpoint_expired"));
            }
        }
        chat::save_profile(s.0.as_ref(), provider, endpoint.as_deref(), &token, &model)
    })
    .await
}
#[tauri::command]
pub async fn research_model_profile(
    app: AppHandle,
    provider: ModelProvider,
) -> DriverResult<Option<ModelProfile>> {
    run(app, move |s| {
        if !s.0.installed() {
            return Ok(None);
        }
        chat::profile(s.0.as_ref(), provider)
    })
    .await
}
#[tauri::command]
pub async fn research_model_status(
    app: AppHandle,
    provider: ModelProvider,
) -> DriverResult<Option<String>> {
    Ok(research_model_profile(app, provider)
        .await?
        .map(|p| p.model))
}
#[tauri::command]
pub async fn research_model_remove(app: AppHandle, provider: ModelProvider) -> DriverResult<()> {
    run(app, move |s| {
        let _guard = s.1.lock().map_err(|_| error("research_unavailable"))?;
        s.0.save(provider.key(), None)
    })
    .await
}
use hm_application::model_chat::providers::completions::{self as conversation, FilePreview};

#[tauri::command]
pub async fn research_files(
    app: AppHandle,
    case_id: String,
    ids: Vec<String>,
    provider: String,
) -> DriverResult<Vec<FilePreview>> {
    let originals = app
        .state::<hm_application::model_chat::ModelChat>()
        .catalog()
        .into_iter()
        .find(|(id, _)| *id == provider)
        .ok_or_else(|| error("research_model_invalid"))?
        .1
        .originals;
    tauri::async_runtime::spawn_blocking(move || {
        let cell = app.state::<crate::AppState>();
        let store = cell.0.lock()?;
        conversation::inspect_files(&store, &case_id, &ids, originals)
    })
    .await
    .map_err(|_| error("research_unavailable"))?
}

#[tauri::command]
pub async fn research_draft_files(
    app: AppHandle,
    case_id: String,
    ids: Vec<String>,
) -> DriverResult<Vec<FilePreview>> {
    tauri::async_runtime::spawn_blocking(move || {
        let cell = app.state::<crate::AppState>();
        let store = cell.0.lock()?;
        conversation::inspect_files(&store, &case_id, &ids, true)
    })
    .await
    .map_err(|_| error("research_unavailable"))?
}
