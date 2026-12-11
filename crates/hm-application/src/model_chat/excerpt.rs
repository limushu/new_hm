use hm_core::Store;
use hm_runtime::platform::DriverResult;
use std::path::PathBuf;

/// Local preview of one material selected in this case. An excerpt is sent only by the conversation use case.
pub enum MaterialExcerpt {
    Text { text: String, truncated: bool },
    Pdf(PathBuf),
}
pub fn read(store: &Store, case_id: &str, id: &str) -> DriverResult<MaterialExcerpt> {
    let (_, mime, bytes) = store
        .read_case_attachment(case_id, id)
        .map_err(crate::errors::core_error)?;
    if mime == "application/pdf" {
        return Ok(MaterialExcerpt::Pdf(
            store.material_path(id).map_err(crate::errors::core_error)?,
        ));
    }
    if mime != "text/plain" {
        return Err(super::err("research_attachment_format"));
    }
    let body = String::from_utf8(bytes).map_err(|_| super::err("research_attachment_invalid"))?;
    let mut chars = body.trim().chars();
    let text: String = (&mut chars).take(3000).collect();
    if text.is_empty() {
        return Err(super::err("research_attachment_empty"));
    }
    Ok(MaterialExcerpt::Text {
        text,
        truncated: chars.next().is_some(),
    })
}
