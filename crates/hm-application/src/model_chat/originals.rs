use super::{err, FileRef};
use hm_core::Store;
use hm_runtime::platform::DriverResult;
use sha2::{Digest, Sha256};
use std::io::Read;

/// Return the bytes of a live material exactly as archived, including the original DOCX/PDF container.
pub fn read(store: &Store, case: &str, id: &str) -> DriverResult<(FileRef, Vec<u8>)> {
    let item = store.material(id).map_err(crate::errors::core_error)?;
    if item.case_id != case || item.kind != "file" {
        return Err(err("research_attachment_invalid"));
    }
    let path = store.material_path(id).map_err(crate::errors::core_error)?;
    let file = std::fs::File::open(path).map_err(|_| err("research_attachment_invalid"))?;
    let word = item.name.to_ascii_lowercase().ends_with(".docx");
    let limit = if word {
        hm_core::word_comments::MAX_WORD_BYTES
    } else {
        super::context::ATTACHMENT_BYTES as u64
    };
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| err("research_attachment_invalid"))?;
    if bytes.len() as u64 > limit {
        return Err(err(if word {
            "word_review_file_large"
        } else {
            "model_upload_batch_large"
        }));
    }
    if bytes.is_empty() {
        return Err(err("research_attachment_empty"));
    }
    let mime = match item
        .name
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "txt" | "md" | "markdown" => "text/plain",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "csv" => "text/csv",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        _ => return Err(err("research_attachment_format")),
    };
    Ok((
        FileRef {
            id: id.into(),
            name: item.name,
            mime: mime.into(),
            size: bytes.len(),
            digest: format!("{:x}", Sha256::digest(&bytes)),
        },
        bytes,
    ))
}
