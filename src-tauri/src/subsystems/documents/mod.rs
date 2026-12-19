use crate::platforms::NativeDrivers;
use crate::{access, AppState};
#[cfg(desktop)]
use hm_application::documents::ImportIssue;
use hm_application::documents::ImportReport;
use hm_application::{
    documents::{open_word, save_word, WordSnapshot, WordSource},
    model_chat::ModelChat,
};
use hm_core::MaterialTarget;
use hm_runtime::platform::DriverError;
use hm_runtime::Capability;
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
        super::sync::workspace_owner(window.app_handle())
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
        || super::sync::workspace_owner(window.app_handle()),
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
    platform: State<'_, NativeDrivers>,
    dialog_title: String,
) -> Result<Option<String>, DriverError> {
    platform.manifest().require(Capability::LocalFilePicker)?;
    Ok(platform
        .local_filesystem
        .pick_files(&dialog_title, false)?
        .and_then(|files| files.into_iter().next())
        .map(|path| path.to_string_lossy().into_owned()))
}
#[tauri::command(async)]
pub fn save_ledger_with_receipt(
    platform: State<'_, NativeDrivers>,
    state: State<'_, AppState>,
    input: hm_core::LedgerEntry,
    source_path: PathBuf,
    receipt_id: String,
) -> Result<(), DriverError> {
    platform.manifest().require(Capability::LocalFilePicker)?;
    Ok(access(&state, |s| {
        s.save_ledger_with_receipt(input, &source_path, &receipt_id)
    })?)
}

#[tauri::command(async)]
pub fn pick_materials(
    platform: State<'_, NativeDrivers>,
    state: State<'_, AppState>,
    target: MaterialTarget,
    dialog_title: String,
) -> Result<ImportReport, DriverError> {
    platform.manifest().require(Capability::FilePicker)?;
    let Some(documents) = platform.documents.pick(&dialog_title, true)? else {
        return Ok(ImportReport::default());
    };
    import_selected(&state, &target, documents)
}
#[tauri::command(async)]
pub fn import_material_paths(
    platform: State<'_, NativeDrivers>,
    state: State<'_, AppState>,
    target: MaterialTarget,
    paths: Vec<PathBuf>,
) -> Result<ImportReport, DriverError> {
    platform.manifest().require(Capability::NativeDrop)?;
    #[cfg(desktop)]
    {
        if paths.len() > 500 {
            return Err(DriverError::invalid_state("import_limit_exceeded"));
        }
        let mut report = ImportReport::default();
        for path in paths {
            match crate::platforms::desktop::documents::open_local(path.clone()) {
                Ok(document) => {
                    let imported = import_selected(&state, &target, vec![document])?;
                    report.imported += imported.imported;
                    report.materials.extend(imported.materials);
                    report.errors.extend(imported.errors);
                }
                Err(error) => report.errors.push(ImportIssue {
                    name: path
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned(),
                    error,
                }),
            }
        }
        Ok(report)
    }
    #[cfg(mobile)]
    {
        let _ = (state, target, paths);
        Err(DriverError::unsupported("native_drop"))
    }
}
#[tauri::command(async)]
pub fn material_preview(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
    case_id: Option<String>,
) -> Result<String, DriverError> {
    let path = access(&state, |s| {
        if let Some(case) = case_id.as_deref() {
            if s.material(&id)?.case_id != case {
                return Err(hm_core::Error::NotFound);
            }
        }
        s.material_path(&id)
    })?;
    let extension = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if ![
        "pdf", "png", "jpg", "jpeg", "gif", "webp", "bmp", "webm", "ogg", "mp3", "wav", "m4a",
        "mp4",
    ]
    .contains(&extension.as_str())
    {
        return Err(DriverError::invalid_state("preview_format_unsupported"));
    }
    app.asset_protocol_scope()
        .allow_file(&path)
        .map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into())
}
#[tauri::command(async)]
pub fn open_material(
    window: tauri::WebviewWindow,
    platform: State<'_, NativeDrivers>,
    state: State<'_, AppState>,
    id: String,
    action: Option<hm_application::documents::FileAction>,
) -> Result<(), DriverError> {
    if window.label() != "main" {
        return Err(DriverError::invalid_state("permission_denied"));
    }
    let action = action.unwrap_or_default();
    platform.manifest().require(action.capability())?;
    hm_application::documents::open_material_file(
        &state.0,
        &id,
        action,
        platform.external_open.as_ref(),
    )
}
fn print_driver<'a>(
    window: &tauri::WebviewWindow,
    platform: &'a NativeDrivers,
) -> Result<&'a dyn hm_runtime::platform::MaterialPrintDriver, DriverError> {
    if window.label() != "main" {
        return Err(DriverError::invalid_state("permission_denied"));
    }
    platform.manifest().require(Capability::MaterialPrint)?;
    platform
        .material_print
        .as_deref()
        .ok_or_else(|| DriverError::unsupported("material-print"))
}

#[tauri::command(async)]
pub fn prepare_material_print(
    window: tauri::WebviewWindow,
    platform: State<'_, NativeDrivers>,
    state: State<'_, AppState>,
    case_id: String,
    ids: Vec<String>,
) -> Result<hm_application::material_print::PrintPlan, DriverError> {
    let driver = print_driver(&window, &platform)?;
    platform.print_session.prepare(
        &state.0,
        driver,
        super::sync::workspace_owner(window.app_handle())?,
        case_id,
        ids,
    )
}

#[tauri::command(async)]
pub fn print_materials(
    window: tauri::WebviewWindow,
    platform: State<'_, NativeDrivers>,
    state: State<'_, AppState>,
    case_id: String,
    printer: String,
    files: Vec<hm_application::material_print::PrintFile>,
) -> Result<Vec<hm_application::material_print::PrintReceipt>, DriverError> {
    let driver = print_driver(&window, &platform)?;
    platform.print_session.submit(
        &state.0,
        driver,
        || super::sync::workspace_owner(window.app_handle()),
        &case_id,
        &printer,
        files,
    )
}

#[tauri::command(async)]
pub fn export_material(
    platform: State<'_, NativeDrivers>,
    state: State<'_, AppState>,
    id: String,
    dialog_title: String,
) -> Result<bool, DriverError> {
    platform.manifest().require(Capability::FileExport)?;
    let item = access(&state, |s| s.material(&id))?;
    let path = access(&state, |s| s.material_path(&id))?;
    let mut source = std::fs::File::open(path)?;
    platform
        .documents
        .export(&dialog_title, &item.name, &mut source)
        .map(|exported| exported.is_some())
}

fn import_selected(
    state: &AppState,
    target: &MaterialTarget,
    documents: Vec<Box<dyn hm_runtime::platform::Document>>,
) -> Result<ImportReport, DriverError> {
    let store = state
        .0
        .lock()
        .map_err(|_| DriverError::invalid_state("storage_unavailable"))?;
    hm_application::documents::import_documents(&store, target, documents)
}
