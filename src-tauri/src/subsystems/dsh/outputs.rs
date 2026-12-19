//! User-visible assistant files. The authenticated workspace determines the
//! physical root; neither the model nor the renderer can supply a destination.
use super::{append_entry, error, scope, verify_owner, Result, Route};
use crate::{platforms::NativeDrivers, AppState};
use hm_application::model_chat::resources::harness::artifact::{self, Artifact};
use hm_runtime::Capability;
use serde_json::{json, Value};
use std::{
    ffi::OsString,
    fs::{File, OpenOptions},
    os::windows::{
        ffi::OsStringExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Path, PathBuf},
};
use tauri::{Manager, WebviewWindow};
use windows_sys::Win32::Storage::FileSystem::{
    GetFileInformationByHandle, GetFinalPathNameByHandleW, BY_HANDLE_FILE_INFORMATION,
    FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_SYSTEM,
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_NAME_NORMALIZED,
    FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, VOLUME_NAME_DOS,
};

fn invalid() -> super::DriverError {
    error("agent_workspace_path")
}

// Pin directory identities against moves for the duration of each operation.
// Reject junctions before opening their children. This also covers a swapped
// account or case directory above the actual working directory.
pub(super) struct Root {
    base: PathBuf,
    _pins: Vec<File>,
}
impl Root {
    pub(super) fn pin(path: &Path) -> Result<Self> {
        if !path.is_absolute() {
            return Err(invalid());
        }
        let mut pins = Vec::new();
        let dirs = path
            .ancestors()
            .filter(|p| p.parent().is_some())
            .collect::<Vec<_>>();
        for folder in dirs.into_iter().rev() {
            let handle = OpenOptions::new()
                .access_mode(FILE_READ_ATTRIBUTES)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(folder)
                .map_err(|_| error("agent_source_changed"))?;
            let md = handle.metadata()?;
            if !md.is_dir() || md.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Err(invalid());
            }
            pins.push(handle);
        }
        Ok(Self {
            base: path.canonicalize()?,
            _pins: pins,
        })
    }

    pub(super) fn check(&self, file: &File) -> Result<()> {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: the File owns the live handle and the output struct is writable.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
            || info.nNumberOfLinks != 1
            || info.dwFileAttributes
                & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM | FILE_ATTRIBUTE_REPARSE_POINT)
                != 0
        {
            return Err(invalid());
        }
        let mut path = vec![0u16; 32768];
        // SAFETY: the supplied count is the writable buffer length in UTF-16 units.
        let n = unsafe {
            GetFinalPathNameByHandleW(
                file.as_raw_handle(),
                path.as_mut_ptr(),
                path.len() as u32,
                FILE_NAME_NORMALIZED | VOLUME_NAME_DOS,
            )
        } as usize;
        if n == 0
            || n >= path.len()
            || !PathBuf::from(OsString::from_wide(&path[..n])).starts_with(&self.base)
        {
            return Err(invalid());
        }
        Ok(())
    }
}

/// Each import has its own directory so two identically named materials
/// cannot overwrite one another or an edited copy from a previous turn.
pub(super) fn stage_material(
    host: &super::Host,
    pin: &super::FileRef,
) -> Result<(tempfile::TempDir, std::path::PathBuf)> {
    use hm_application::model_chat::resources::harness;
    host.verify()?;
    let _parent = Root::pin(&host.cwd)?;
    let temp = tempfile::Builder::new()
        .prefix("案卷副本-")
        .tempdir_in(&host.cwd)?;
    let folder = Root::pin(temp.path())?;
    let path = temp.path().join(
        hm_application::model_chat::workspace::Relative::parse("", true)?
            .child(&pin.name, true)?
            .as_str(),
    );
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(&path)?;
    folder.check(&file)?;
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

pub(super) fn inspect(root: &Path, path: &str) -> Result<Artifact> {
    let dir = Root::pin(root)?;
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
    let platform = window.state::<NativeDrivers>();
    let dir = Root::pin(&root)?;
    match action.as_str() {
        // Only an explicit user click may reveal a local document outside
        // the workspace. No automatic reads, running files or importing them.
        "revealLocal" => {
            platform.manifest().require(Capability::RevealFile)?;
            let raw = path.as_deref().ok_or_else(invalid)?;
            let chars = raw.as_bytes();
            if chars.len() < 4 || !chars[0].is_ascii_alphabetic() || &chars[1..3] != b":/" {
                return Err(invalid());
            }
            hm_application::model_chat::workspace::Relative::parse(&raw[3..], true)?;
            artifact::check_document(&raw[3..])?;
            let target = Path::new(raw);
            let parent = Root::pin(target.parent().ok_or_else(invalid)?)?;
            let handle = OpenOptions::new()
                .access_mode(FILE_READ_ATTRIBUTES)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(target)
                .map_err(|_| error("agent_source_changed"))?;
            parent.check(&handle)?;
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
            platform.external_open.reveal_file(&target)?;
        }
        "folder" => {
            platform.manifest().require(Capability::ExternalOpen)?;
            verify_owner(&window, &case_id, &owner)?;
            platform.external_open.open_file(&dir.base)?;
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
            let parent = Root::pin(target.parent().ok_or_else(invalid)?)?;
            let pinned = OpenOptions::new()
                .read(true)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(&target)?;
            parent.check(&pinned)?;
            let target = target.canonicalize()?;
            if !target.starts_with(&dir.base) {
                return Err(invalid());
            }
            verify_owner(&window, &case_id, &owner)?;
            drop(inspected);
            if action == "open" {
                platform.manifest().require(Capability::ExternalOpen)?;
                platform.external_open.open_file(&target)?;
            } else {
                platform.manifest().require(Capability::RevealFile)?;
                platform.external_open.reveal_file(&target)?;
            }
        }
        "previewWord" => {
            let item = file.ok_or_else(invalid)?;
            let preview = artifact::preview_word(&root, &item, |f| dir.check(f))?;
            verify_owner(&window, &case_id, &owner)?;
            return Ok(json!(preview));
        }
        "export" => {
            platform.manifest().require(Capability::FileExport)?;
            let item = file.ok_or_else(invalid)?;
            let bytes = artifact::read(&root, &item, |f| dir.check(f))?;
            verify_owner(&window, &case_id, &owner)?;
            match platform
                .documents
                .export("另存会话文件", &item.name, &mut bytes.as_slice())?
            {
                None => return Ok(json!(false)),
                Some(count) if count != item.size => return Err(error("agent_source_changed")),
                _ => {}
            }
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
    if case == uuid::Uuid::nil().to_string() || case_title.trim().is_empty() {
        return Err(error("model_thread_changed"));
    }
    let store = window.state::<AppState>();
    let dir = Root::pin(root)?;
    let material = artifact::archive(&store.0, case, root, file, |handle| {
        dir.check(handle)?;
        verify_owner(window, case, owner)?;
        let header = store
            .0
            .lock()?
            .case_header(case)
            .map_err(|_| error("model_thread_changed"))?;
        if header.item.title != case_title {
            return Err(error("model_thread_changed"));
        }
        Ok(())
    })?;
    // The store may disambiguate the visible name on a same-name import.
    let name = store
        .0
        .lock()
        .ok()
        .and_then(|s| s.material(&material).ok())
        .map(|m| m.name)
        .unwrap_or_else(|| file.name.clone());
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
    let history_root = Root::pin(history.parent().ok_or_else(invalid)?)?;
    let log = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(&history)
        .map_err(|_| error("model_thread_changed"))?;
    history_root.check(&log)?;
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
