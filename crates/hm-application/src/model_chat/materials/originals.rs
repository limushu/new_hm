use crate::model_chat::{err, FileRef};
use hm_core::Store;
use hm_runtime::platform::DriverResult;
use sha2::{Digest, Sha256};
use std::io::Read;

/// Prepare only the selected, still-current originals within the combined upload budget.
pub fn read_selected(
    store: &Store,
    case: &str,
    selected: &[FileRef],
) -> DriverResult<Vec<(FileRef, Vec<u8>)>> {
    let mut total = 0usize;
    selected
        .iter()
        .map(|expected| {
            let (file, bytes) = read(store, case, &expected.id)?;
            expected.verify_current(&file)?;
            total = total.saturating_add(bytes.len());
            if total > crate::model_chat::context::ATTACHMENT_BYTES {
                return Err(err("model_upload_batch_large"));
            }
            Ok((file, bytes))
        })
        .collect()
}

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
        crate::model_chat::context::ATTACHMENT_BYTES as u64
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
    let mime = mime(&item.name)?;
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

pub(in crate::model_chat) fn mime(name: &str) -> DriverResult<&'static str> {
    Ok(
        match name
            .rsplit('.')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "doc" => "application/msword",
            "txt" | "md" | "markdown" => "text/plain",
            "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "pdf" => "application/pdf",
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "csv" => "text/csv",
            "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            _ => return Err(err("research_attachment_format")),
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_replaced_or_foreign_original_cannot_leave_the_archive() {
        let tmp = tempfile::tempdir().unwrap();
        let mut store = Store::open(&tmp.path().join("workspace.db")).unwrap();
        let case = uuid::Uuid::new_v4().to_string();
        store.seed_example(&case).unwrap();
        let target = hm_core::MaterialTarget {
            case_id: case.clone(),
            proceeding_id: None,
            parent_id: None,
            stage_id: None,
            record_id: None,
        };
        let id = store
            .import_reader(&target, "意见.txt", &mut &b"first"[..])
            .unwrap();
        let (expected, _) = read(&store, &case, &id).unwrap();
        let selected = [expected];
        assert_eq!(
            read_selected(&store, &case, &selected).unwrap()[0].1,
            b"first"
        );
        assert!(read_selected(&store, &uuid::Uuid::new_v4().to_string(), &selected).is_err());
        std::fs::write(store.material_path(&id).unwrap(), b"other").unwrap();
        assert_eq!(
            read_selected(&store, &case, &selected).unwrap_err().code,
            "research_attachment_changed"
        );
    }
}
