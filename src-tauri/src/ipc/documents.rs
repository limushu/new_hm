use crate::{access, AppState};
use hm_application::documents::{self, DocumentService, ImportReport, MaterialInput};
use hm_application::{
    documents::{open_word, save_word, WordSnapshot, WordSource},
    model_chat::ModelChat,
};
use hm_core::MaterialTarget;
use hm_runtime::platform::DriverError;
use std::path::PathBuf;
use tauri::{Manager, State};
#[tauri::command]
pub async fn open_word_document(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    chat: State<'_, ModelChat>,
    source: WordSource,
) -> Result<WordSnapshot, DriverError> {
    if window.label() != "main" {
        return Err(DriverError::invalid_state("permission_denied"));
    }
    open_word(&state.0, &chat, &source, || {
        crate::workspace_owner(window.app_handle())
    })
    .await
}
#[tauri::command(async)]
pub fn save_word_document(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    chat: State<'_, ModelChat>,
    source: WordSource,
    expected: String,
    content: String,
) -> Result<String, DriverError> {
    if window.label() != "main" {
        return Err(DriverError::invalid_state("permission_denied"));
    }
    save_word(
        &state.0,
        &chat,
        &source,
        || crate::workspace_owner(window.app_handle()),
        &expected,
        &content,
    )
}
#[tauri::command(async)]
pub fn create_text_document(
    state: State<'_, AppState>,
    target: MaterialTarget,
    name: String,
    body: String,
) -> Result<String, DriverError> {
    Ok(access(&state, |s| {
        s.create_text_document(target, &name, &body)
    })?)
}
#[tauri::command(async)]
pub fn read_text_document(state: State<'_, AppState>, id: String) -> Result<String, DriverError> {
    Ok(access(&state, |s| s.read_text_document(&id))?)
}
#[tauri::command(async)]
pub fn pick_receipt_file(
    documents: State<'_, DocumentService>,
    dialog_title: String,
) -> Result<Option<String>, DriverError> {
    Ok(documents
        .pick_local_files(&dialog_title, false)?
        .into_iter()
        .next()
        .map(|path| path.to_string_lossy().into_owned()))
}
#[tauri::command(async)]
pub fn save_ledger_with_receipt(
    documents: State<'_, DocumentService>,
    state: State<'_, AppState>,
    input: hm_core::LedgerEntry,
    source_path: PathBuf,
    receipt_id: String,
) -> Result<(), DriverError> {
    documents.save_receipt(&state.0, input, &source_path, &receipt_id)
}

#[tauri::command(async)]
pub fn pick_materials(
    documents: State<'_, DocumentService>,
    state: State<'_, AppState>,
    target: MaterialTarget,
    dialog_title: String,
) -> Result<ImportReport, DriverError> {
    documents.import(&state.0, &target, MaterialInput::Picker(&dialog_title))
}
#[tauri::command(async)]
pub fn import_material_paths(
    documents: State<'_, DocumentService>,
    state: State<'_, AppState>,
    target: MaterialTarget,
    paths: Vec<PathBuf>,
) -> Result<ImportReport, DriverError> {
    documents.import(&state.0, &target, MaterialInput::Dropped(paths))
}
#[tauri::command(async)]
pub fn material_preview(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
    case_id: Option<String>,
) -> Result<String, DriverError> {
    let path = documents::preview_path(&state.0, &id, case_id.as_deref())?;
    app.asset_protocol_scope()
        .allow_file(&path)
        .map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into())
}
#[tauri::command(async)]
pub fn open_material(
    window: tauri::WebviewWindow,
    documents: State<'_, DocumentService>,
    state: State<'_, AppState>,
    id: String,
    action: Option<hm_application::documents::FileAction>,
) -> Result<(), DriverError> {
    if window.label() != "main" {
        return Err(DriverError::invalid_state("permission_denied"));
    }
    documents.open_material(&state.0, &id, action.unwrap_or_default())
}

#[tauri::command(async)]
pub fn prepare_material_print(
    window: tauri::WebviewWindow,
    documents: State<'_, DocumentService>,
    state: State<'_, AppState>,
    case_id: String,
    ids: Vec<String>,
) -> Result<hm_application::material_print::PrintPlan, DriverError> {
    if window.label() != "main" {
        return Err(DriverError::invalid_state("permission_denied"));
    }
    documents.prepare_print(
        &state.0,
        || crate::workspace_owner(window.app_handle()),
        case_id,
        ids,
    )
}

#[tauri::command(async)]
pub fn print_materials(
    window: tauri::WebviewWindow,
    documents: State<'_, DocumentService>,
    state: State<'_, AppState>,
    case_id: String,
    printer: String,
    files: Vec<hm_application::material_print::PrintFile>,
) -> Result<Vec<hm_application::material_print::PrintReceipt>, DriverError> {
    if window.label() != "main" {
        return Err(DriverError::invalid_state("permission_denied"));
    }
    documents.submit_print(
        &state.0,
        || crate::workspace_owner(window.app_handle()),
        &case_id,
        &printer,
        files,
    )
}

#[tauri::command(async)]
pub fn export_material(
    documents: State<'_, DocumentService>,
    state: State<'_, AppState>,
    id: String,
    dialog_title: String,
) -> Result<bool, DriverError> {
    documents.export_material(&state.0, &id, &dialog_title)
}
