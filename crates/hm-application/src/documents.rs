use hm_core::{MaterialTarget, Store};
use hm_runtime::platform::{Document, DriverError, DriverResult};
use serde::Serialize;

#[derive(Clone, Copy, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileAction {
    #[default]
    Open,
    Reveal,
    ChooseApplication,
}
impl FileAction {
    pub fn capability(self) -> hm_runtime::Capability {
        use hm_runtime::Capability;
        match self {
            Self::Open => Capability::ExternalOpen,
            Self::Reveal => Capability::RevealFile,
            Self::ChooseApplication => Capability::ChooseApplication,
        }
    }
}
pub fn open_material_file(
    store: &crate::workspace::WorkspaceCell,
    id: &str,
    action: FileAction,
    driver: &dyn hm_runtime::platform::ExternalOpenDriver,
) -> DriverResult<()> {
    let path = store
        .lock()?
        .material_path(id)
        .map_err(crate::errors::core_error)?;
    let extension = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if !matches!(action, FileAction::Reveal)
        && ![
            "pdf", "png", "jpg", "jpeg", "gif", "webp", "bmp", "doc", "docx", "xls", "xlsx", "ppt",
            "pptx", "txt", "md", "csv", "rtf", "odt", "ods", "odp", "webm", "ogg", "mp3", "wav",
            "m4a", "mp4",
        ]
        .contains(&extension.as_str())
    {
        return Err(DriverError::invalid_state("external_format_unsupported"));
    }
    match action {
        FileAction::ChooseApplication => driver.choose_application(&path),
        FileAction::Open => driver.open_file(&path),
        FileAction::Reveal => driver.reveal_file(&path),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportIssue {
    pub name: String,
    pub error: DriverError,
}
#[derive(Debug, Serialize)]
pub struct ArchivedMaterial {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub imported: u32,
    pub materials: Vec<ArchivedMaterial>,
    pub errors: Vec<ImportIssue>,
}
pub fn import_documents(
    store: &Store,
    target: &MaterialTarget,
    documents: Vec<Box<dyn Document>>,
) -> DriverResult<ImportReport> {
    if documents.len() > 500 {
        return Err(DriverError::invalid_state("import_limit_exceeded"));
    }
    let mut report = ImportReport::default();
    for mut document in documents {
        let name = document.name().to_owned();
        let result = document.open().and_then(|mut reader| {
            store
                .import_reader(target, &name, &mut reader)
                .map_err(crate::errors::core_error)
        });
        match result {
            Ok(id) => {
                let item = store.material(&id).map_err(crate::errors::core_error)?;
                report.materials.push(ArchivedMaterial {
                    id,
                    name: item.name,
                });
                report.imported += 1;
            }
            Err(error) => report.errors.push(ImportIssue { name, error }),
        }
    }
    Ok(report)
}

#[derive(serde::Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum WordSource {
    CaseMaterial {
        case_id: String,
        id: String,
    },
    ChatOutput {
        case_id: String,
        id: String,
        turn: usize,
        name: String,
    },
}
#[derive(Serialize)]
pub struct WordSnapshot {
    pub content: String,
    pub digest: String,
    pub comments: Option<Vec<hm_core::word_comments::DocumentComment>>,
}
fn hash(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}
fn encode(bytes: &[u8]) -> WordSnapshot {
    use base64::Engine;
    WordSnapshot {
        content: base64::engine::general_purpose::STANDARD.encode(bytes),
        digest: hash(bytes),
        comments: hm_core::word_comments::read_comments(bytes).ok(),
    }
}
fn standalone(case: &str) -> DriverResult<()> {
    if case != uuid::Uuid::nil().to_string() {
        return Err(DriverError::invalid_state("model_thread_changed"));
    }
    Ok(())
}
pub async fn open_word(
    workspace: &crate::workspace::WorkspaceCell,
    chat: &crate::model_chat::ModelChat,
    source: &WordSource,
) -> DriverResult<WordSnapshot> {
    use WordSource::*;
    let bytes = match source {
        CaseMaterial { case_id, id } => workspace
            .lock()?
            .case_word_bytes(case_id, id)
            .map_err(crate::errors::core_error)?,
        ChatOutput {
            case_id,
            id,
            turn,
            name,
        } => {
            standalone(case_id)?;
            let history = chat.history()?;
            if let Some(bytes) = history.word_draft(case_id, id, *turn, name)? {
                bytes
            } else {
                let original = chat.document_bytes(case_id, id, *turn, name).await?;
                history.save_word_draft(case_id, id, *turn, name, None, &original)?;
                history
                    .word_draft(case_id, id, *turn, name)?
                    .ok_or_else(|| DriverError::invalid_state("model_document_missing"))?
            }
        }
    };
    Ok(encode(&bytes))
}
pub fn save_word(
    workspace: &crate::workspace::WorkspaceCell,
    chat: &crate::model_chat::ModelChat,
    source: &WordSource,
    expected: &str,
    content: &str,
) -> DriverResult<String> {
    use base64::Engine;
    if content.len() > (32usize * 1024 * 1024).div_ceil(3) * 4 {
        return Err(DriverError::invalid_state("research_attachment_large"));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(content)
        .map_err(|_| DriverError::invalid_state("model_document_invalid"))?;
    Store::validate_word_original(&bytes).map_err(crate::errors::core_error)?;
    match source {
        WordSource::CaseMaterial { case_id, id } => workspace
            .lock()?
            .update_case_word(case_id, id, expected, |original| {
                hm_core::word_comments::preserve_review(original, &bytes)?;
                Ok(bytes)
            })
            .map_err(crate::errors::core_error),
        WordSource::ChatOutput {
            case_id,
            id,
            turn,
            name,
        } => {
            standalone(case_id)?;
            let history = chat.history()?;
            let original = history
                .word_draft(case_id, id, *turn, name)?
                .ok_or_else(|| DriverError::invalid_state("model_document_missing"))?;
            hm_core::word_comments::preserve_review(&original, &bytes)
                .map_err(crate::errors::core_error)?;
            history.save_word_draft(case_id, id, *turn, name, Some(expected), &bytes)?;
            Ok(hash(&bytes))
        }
    }
}
