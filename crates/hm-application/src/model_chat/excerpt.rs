use hm_core::Store;
use hm_runtime::platform::DriverResult;
use std::path::PathBuf;

/// Local preview of one material selected in this case. An excerpt is sent only by the conversation use case.
pub enum MaterialExcerpt {
    Text { text: String, truncated: bool },
    Pdf(PathBuf),
}
pub fn read(store: &Store, case_id: &str, id: &str) -> DriverResult<MaterialExcerpt> {
    let (name, mut file) = super::attachments::open(store, case_id, id)?;
    if name.to_ascii_lowercase().ends_with(".pdf") {
        super::attachments::pdf(&mut file)?;
        return Ok(MaterialExcerpt::Pdf(
            store.material_path(id).map_err(crate::errors::core_error)?,
        ));
    }
    let (_, body) = super::attachments::read(
        store,
        case_id,
        &super::agent::Material {
            id: id.into(),
            name,
            pin: None,
        },
    )?;
    let mut chars = body.body().trim().chars();
    let text: String = (&mut chars).take(3000).collect();
    if text.is_empty() {
        return Err(super::err("research_attachment_empty"));
    }
    Ok(MaterialExcerpt::Text {
        text,
        truncated: chars.next().is_some(),
    })
}
