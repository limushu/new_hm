//! User-visible assistant files. The authenticated workspace determines the
//! physical root; neither the model nor the renderer can supply a destination.
use super::{append_entry, error, scope, verify_owner, Result, Route};
use crate::AppState;
use hm_application::documents::{DocumentService, FileAction};
use hm_application::model_chat::resources::harness::artifact::{self, Artifact};
use serde_json::{json, Value};
use std::path::Path;
use tauri::{Manager, WebviewWindow};
fn invalid() -> super::DriverError {
    error("agent_workspace_path")
}

/// Each import has its own directory so two identically named materials
/// cannot overwrite one another or an edited copy from a previous turn.
pub(super) fn stage_material(
    host: &super::Host,
    pin: &super::FileRef,
) -> Result<(tempfile::TempDir, std::path::PathBuf)> {
    use hm_application::model_chat::resources::harness;
    host.verify()?;
    let documents = host.window.state::<DocumentService>();
    let _parent = documents.pin_directory(&host.cwd)?;
    let temp = tempfile::Builder::new()
        .prefix("案卷副本-")
        .tempdir_in(&host.cwd)?;
    let folder = documents.pin_directory(temp.path())?;
    let path = temp.path().join(
        hm_application::model_chat::workspace::Relative::parse("", true)?
            .child(&pin.name, true)?
            .as_str(),
    );
    let mut file = folder.create(&path)?;
    harness::copy_material(
        &host.window.state::<AppState>().0,
        &host.case,
        pin,
        &mut file,
    )?;
    folder.check(&file)?;
    host.verify()?;
    Ok((temp, path))
}

pub(super) fn inspect(documents: &DocumentService, root: &Path, path: &str) -> Result<Artifact> {
    let dir = documents.pin_directory(root)?;
    artifact::inspect(root, path, |f| dir.check(f))
}

#[tauri::command(async)]
pub fn dsh_output(
    window: WebviewWindow,
    case_id: String,
    route: Route,
    action: String,
    path: Option<String>,
    file: Option<Artifact>,
) -> Result<Value> {
    let (owner, account, _) = scope(&window, &case_id, &route)?;
    let root = account.join("work").join(&case_id);
    let documents = window.state::<DocumentService>();
    let dir = documents.pin_directory(&root)?;
    match action.as_str() {
        // Only an explicit user click may reveal a local document outside
        // the workspace. No automatic reads, running files or importing them.
        "revealLocal" => {
            let raw = path.as_deref().ok_or_else(invalid)?;
            let chars = raw.as_bytes();
            if chars.len() < 4 || !chars[0].is_ascii_alphabetic() || &chars[1..3] != b":/" {
                return Err(invalid());
            }
            hm_application::model_chat::workspace::Relative::parse(&raw[3..], true)?;
            artifact::check_document(&raw[3..])?;
            let target = Path::new(raw);
            let parent = documents.pin_directory(target.parent().ok_or_else(invalid)?)?;
            let handle = parent.attributes(target)?;
            if !handle.metadata()?.is_file() {
                return Err(invalid());
            }
            let target = target.canonicalize()?;
            if target.starts_with(
                window
                    .state::<hm_core::StorageLocation>()
                    .data_directory
                    .canonicalize()?,
            ) {
                return Err(invalid());
            }
            verify_owner(&window, &case_id, &owner)?;
            documents.open_verified(&target, FileAction::Reveal)?;
        }
        "folder" => {
            verify_owner(&window, &case_id, &owner)?;
            documents.open_verified(dir.base(), FileAction::Open)?;
        }
        "inspect" => {
            let item = artifact::inspect(&root, path.as_deref().ok_or_else(invalid)?, |f| {
                dir.check(f)
            })?;
            verify_owner(&window, &case_id, &owner)?;
            return Ok(json!(item));
        }
        "open" | "reveal" => {
            let item = file.ok_or_else(invalid)?;
            // Keep the handle we hashed open until the shell handoff is pinned.
            // A second handle permits the document editor to write afterwards.
            let inspected = std::cell::OnceCell::new();
            let current = artifact::inspect(&root, &item.path, |f| {
                dir.check(f)?;
                inspected.set(f.try_clone()?).map_err(|_| invalid())
            })?;
            if current != item {
                return Err(error("agent_source_changed"));
            }
            let target = root.join(&current.path);
            let parent = documents.pin_directory(target.parent().ok_or_else(invalid)?)?;
            let _pinned = parent.shared(&target)?;
            let target = target.canonicalize()?;
            if !target.starts_with(dir.base()) {
                return Err(invalid());
            }
            verify_owner(&window, &case_id, &owner)?;
            drop(inspected);
            if action == "open" {
                documents.open_verified(&target, FileAction::Open)?;
            } else {
                documents.open_verified(&target, FileAction::Reveal)?;
            }
        }
        "remotePreview" => {
            use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
            let item = file.ok_or_else(invalid)?;
            if item.size > 8 * 1024 * 1024 {
                return Err(error("手机预览仅支持 8 MB 以内的文件"));
            }
            let bytes = artifact::read(&root, &item, |f| dir.check(f))?;
            verify_owner(&window, &case_id, &owner)?;
            return Ok(json!(URL_SAFE_NO_PAD.encode(bytes)));
        }
        "previewWord" => {
            let item = file.ok_or_else(invalid)?;
            let preview = artifact::preview_word(&root, &item, |f| dir.check(f))?;
            verify_owner(&window, &case_id, &owner)?;
            return Ok(json!(preview));
        }
        "export" => {
            let item = file.ok_or_else(invalid)?;
            let bytes = artifact::read(&root, &item, |f| dir.check(f))?;
            verify_owner(&window, &case_id, &owner)?;
            if bytes.len() as u64 != item.size {
                return Err(error("agent_source_changed"));
            }
            return Ok(json!(documents.export_bytes(
                "另存会话文件",
                &item.name,
                &bytes
            )?));
        }
        _ => return Err(error("research_arguments_invalid")),
    }
    Ok(json!(true))
}

/// Both the file card and the authenticated MCP handler call this after the
/// user approves this exact document and case.
pub(super) fn save(
    window: &WebviewWindow,
    case: &str,
    owner: &str,
    case_title: &str,
    root: &Path,
    file: &Artifact,
) -> Result<Value> {
    let store = window.state::<AppState>();
    let documents = window.state::<DocumentService>();
    let dir = documents.pin_directory(root)?;
    let artifact::Archived { material, name } = artifact::archive(
        &store.0,
        case,
        case_title,
        root,
        file,
        |handle| dir.check(handle),
        || verify_owner(window, case, owner),
    )?;
    Ok(json!({
        "type":"entry","kind":"receipt","file":file,"material":material,
        "caseId":case,"archivedName":name,
        "text":format!("已归入「{case_title}」材料 · {name}"),
        "time":chrono::Utc::now().timestamp_millis()
    }))
}

#[tauri::command(async)]
pub fn archive_assistant_output(
    window: WebviewWindow,
    case_id: String,
    route: Route,
    session: String,
    file: Artifact,
    case_title: String,
) -> Result<Value> {
    let (owner, account, history) = scope(&window, &case_id, &route)?;
    let history = history.resolve(&session)?;
    let documents = window.state::<DocumentService>();
    let history_root = documents.pin_directory(history.parent().ok_or_else(invalid)?)?;
    let _log = history_root
        .shared(&history)
        .map_err(|_| error("model_thread_changed"))?;
    let root = account.join("work").join(&case_id);
    let mut receipt = save(&window, &case_id, &owner, &case_title, &root, &file)?;
    if append_entry(&history, &receipt).is_err() {
        receipt["historyWarning"] = json!(true);
        receipt["text"] = json!(format!(
            "{}（未能写入会话记录）",
            receipt["text"].as_str().unwrap_or_default()
        ));
    }
    Ok(receipt)
}
