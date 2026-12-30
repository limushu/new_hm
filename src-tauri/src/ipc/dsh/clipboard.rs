//! The WebView supplies the pasted bytes. No background clipboard reads.
//! A staged image uses the same local file reference as a drop.
use super::{account_root, error, skill_owner, valid_id, verify_owner, Result};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::{
    ipc::{InvokeBody, Request},
    WebviewWindow,
};
use uuid::Uuid;

const LIMIT: usize = 20 * 1024 * 1024;

fn stage(dir: &Path, bytes: &[u8]) -> Result<PathBuf> {
    if bytes.len() > LIMIT {
        return Err(error("图片不能超过 20 MB"));
    }
    let ext = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.ends_with(b"IEND\xaeB\x60\x82") {
        "png"
    } else if bytes.starts_with(b"\xff\xd8\xff") && bytes.ends_with(b"\xff\xd9") {
        "jpg"
    } else if bytes.starts_with(b"RIFF")
        && bytes.get(8..12) == Some(b"WEBP")
        && u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize == bytes.len() - 8
    {
        "webp"
    } else {
        return Err(error("无法读取图片，请重新截图后粘贴"));
    };
    let failed = |_| error("截图保存失败，请检查工作区可用空间");
    fs::create_dir_all(dir).map_err(failed)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(failed)?;
    tmp.write_all(bytes).map_err(failed)?;
    let path = dir.join(format!("截图-{}.{}", Uuid::new_v4().simple(), ext));
    tmp.persist_noclobber(&path).map_err(|e| failed(e.error))?;
    Ok(path)
}

#[tauri::command(async)]
pub fn dsh_paste_image(window: WebviewWindow, request: Request<'_>) -> Result<String> {
    if window.label() != "main" {
        return Err(error("permission_denied"));
    }
    let id = valid_id(
        request
            .headers()
            .get("x-anjian-case")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default(),
    )?;
    let owner = skill_owner(&window, &id)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(error("无法读取剪贴板图片"));
    };
    let dir = account_root(&window, &owner)
        .join("work")
        .join(&id)
        .join("截图");
    let file = stage(&dir, bytes)?;
    verify_owner(&window, &id, &owner)?;
    Ok(dunce::simplified(&file).to_string_lossy().into_owned())
}

// A device is paired to one local workspace owner, independently of the
// provider selected in a thread. Never expose the account name or token.
#[tauri::command(async)]
pub fn remote_owner(window: WebviewWindow, case_id: String) -> Result<String> {
    if window.label() != "main" {
        return Err(error("permission_denied"));
    }
    let owner = skill_owner(&window, &valid_id(&case_id)?)?;
    Ok(super::plugin_scope(&owner))
}

fn remote_name(original: &str, bytes: &[u8]) -> Result<String> {
    let invalid = || error("请上传有效的 Word、PDF、文本或图片文件，最大 8 MB");
    if bytes.is_empty()
        || bytes.len() > 8 * 1024 * 1024
        || original.chars().count() > 120
        || original
            .chars()
            .any(|c| c.is_control() || "\\/:*?\"<>|".contains(c))
    {
        return Err(invalid());
    }
    let (stem, ext) = original.rsplit_once('.').ok_or_else(invalid)?;
    if stem.is_empty() {
        return Err(invalid());
    }
    let valid = match ext.to_ascii_lowercase().as_str() {
        "docx" => bytes.starts_with(b"PK\x03\x04"),
        "doc" => bytes.starts_with(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"),
        "pdf" => bytes.starts_with(b"%PDF-"),
        "txt" | "md" => std::str::from_utf8(bytes).is_ok() && !bytes.contains(&0),
        "jpg" | "jpeg" => bytes.starts_with(b"\xff\xd8\xff") && bytes.ends_with(b"\xff\xd9"),
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.ends_with(b"IEND\xaeB\x60\x82"),
        "webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        _ => false,
    };
    if !valid {
        return Err(invalid());
    }
    Ok(format!("手机-{}-{}", Uuid::new_v4().simple(), original))
}

#[tauri::command(async)]
pub fn stage_remote_attachment(window: WebviewWindow, request: Request<'_>) -> Result<String> {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    use tauri::Manager;
    let header = |key: &str| {
        request
            .headers()
            .get(key)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| error("permission_denied"))
    };
    let id = valid_id(header("x-anjian-case")?)?;
    let owner = skill_owner(&window, &id)?;
    if window.label() != "main" || header("x-anjian-owner")? != super::plugin_scope(&owner) {
        return Err(error("sync_account_changed"));
    }
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(error("permission_denied"));
    };
    let raw = URL_SAFE_NO_PAD
        .decode(header("x-anjian-name")?)
        .map_err(|_| error("agent_workspace_path"))?;
    let filename = remote_name(
        std::str::from_utf8(&raw).map_err(|_| error("agent_workspace_path"))?,
        bytes,
    )?;
    let root = account_root(&window, &owner).join("work").join(&id);
    fs::create_dir_all(&root)?;
    let documents = window.state::<hm_application::documents::DocumentService>();
    let dir = documents.pin_directory(&root)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir.base())?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    verify_owner(&window, &id, &owner)?;
    let path = dir.base().join(filename);
    tmp.persist_noclobber(&path).map_err(|e| e.error)?;
    Ok(dunce::simplified(&path).to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mobile_upload_has_no_remote_path_or_executable_extension() {
        let ok = remote_name("立案副本.pdf", b"%PDF-1.7").unwrap();
        assert!(ok.ends_with("立案副本.pdf"));
        assert_ne!(remote_name("立案副本.pdf", b"%PDF-1.7").unwrap(), ok);
        for name in [
            "../x.txt",
            "a\\b.md",
            "x:abc.txt",
            "a.exe",
            "a.pdf",
            "a.png",
        ] {
            assert!(remote_name(name, b"text").is_err());
        }
        assert!(remote_name("x.txt", &vec![0; 8 * 1024 * 1024 + 1]).is_err());
    }
    #[test]
    fn pasted_image_is_exact_distinct_and_rejects_truncation() {
        let temp = tempfile::tempdir().unwrap();
        let png = include_bytes!("../../../icons/32x32.png");
        let a = stage(temp.path(), png).unwrap();
        assert_eq!(fs::read(&a).unwrap(), png);
        assert_ne!(stage(temp.path(), png).unwrap(), a);
        assert!(stage(temp.path(), &png[..png.len() - 1]).is_err());
        assert!(stage(temp.path(), b"<svg/>").is_err());
        assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 2);
    }
}
