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

#[cfg(test)]
mod tests {
    use super::*;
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
