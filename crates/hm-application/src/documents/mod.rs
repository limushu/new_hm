pub mod material_print;
mod service;
use hm_core::{MaterialTarget, Store};
use hm_runtime::platform::{Document, DriverError, DriverResult, LocalFilesystemDriver};
use serde::Serialize;
pub use service::{preview_path, DocumentService, MaterialInput};

#[derive(Clone, Copy, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileAction {
    #[default]
    Open,
    Reveal,
    ChooseApplication,
}
impl FileAction {
    fn handoff(
        self,
        driver: &dyn hm_runtime::platform::ExternalOpenDriver,
        path: &std::path::Path,
    ) -> DriverResult<()> {
        match self {
            FileAction::ChooseApplication => driver.choose_application(path),
            FileAction::Open => driver.open_file(path),
            FileAction::Reveal => driver.reveal_file(path),
        }
    }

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
    action.handoff(driver, &path)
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
    import_sources(|| Ok(store), target, documents.into_iter().map(Ok))
}

/// Open dropped paths lazily, after validating the batch size. The local
/// driver owns path interpretation. Only one document handle is held at a time.
pub fn import_paths(
    workspace: &crate::workspace::WorkspaceCell,
    target: &MaterialTarget,
    paths: Vec<std::path::PathBuf>,
    driver: &dyn LocalFilesystemDriver,
) -> DriverResult<ImportReport> {
    let sources = paths.into_iter().map(|path| {
        driver.open_document(&path).map_err(|error| ImportIssue {
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            error,
        })
    });
    // A slow device must not occupy the workspace lock while opening a path.
    import_sources(|| workspace.lock(), target, sources)
}

fn import_sources<S: std::ops::Deref<Target = Store>>(
    acquire: impl Fn() -> DriverResult<S>,
    target: &MaterialTarget,
    documents: impl ExactSizeIterator<Item = Result<Box<dyn Document>, ImportIssue>>,
) -> DriverResult<ImportReport> {
    if documents.len() > 500 {
        return Err(DriverError::invalid_state("import_limit_exceeded"));
    }
    let mut report = ImportReport::default();
    for source in documents {
        let mut document = match source {
            Ok(document) => document,
            Err(issue) => {
                report.errors.push(issue);
                continue;
            }
        };
        let name = document.name().to_owned();
        let mut reader = match document.open() {
            Ok(reader) => reader,
            Err(error) => {
                report.errors.push(ImportIssue { name, error });
                continue;
            }
        };
        let store = acquire()?;
        match store.import_reader(target, &name, &mut reader) {
            Ok(id) => {
                let item = store.material(&id).map_err(crate::errors::core_error)?;
                report.materials.push(ArchivedMaterial {
                    id,
                    name: item.name,
                });
                report.imported += 1;
            }
            Err(error) => report.errors.push(ImportIssue {
                name,
                error: crate::errors::core_error(error),
            }),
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
#[serde(untagged, rename_all_fields = "camelCase")]
pub enum WordSnapshot {
    Document {
        content: String,
        digest: String,
        comments: Option<Vec<hm_core::word_comments::DocumentComment>>,
    },
    Legacy {
        legacy_text: String,
    },
}

/// The selected source supplies the name. Never interpret a model's link as a file handle.
#[derive(Clone, Copy)]
pub(crate) enum WordFormat {
    Docx,
    Doc,
}
impl WordFormat {
    pub(crate) fn from_name(name: &str) -> DriverResult<Self> {
        match name
            .rsplit_once('.')
            .map(|(_, ext)| ext.to_ascii_lowercase())
            .as_deref()
        {
            Some("docx") => Ok(Self::Docx),
            Some("doc") => Ok(Self::Doc),
            _ => Err(DriverError::invalid_state("agent_source_format")),
        }
    }

    fn limit(self) -> u64 {
        match self {
            Self::Docx => hm_core::word_comments::MAX_WORD_BYTES,
            Self::Doc => Store::MAX_LEGACY_WORD_BYTES,
        }
    }

    pub(crate) fn check_size(self, size: u64) -> DriverResult<()> {
        if size > self.limit() {
            return Err(DriverError::invalid_state(match self {
                Self::Docx => "word_review_file_large",
                Self::Doc => "word_review_legacy_large",
            }));
        }
        Ok(())
    }

    pub(crate) fn preview(self, bytes: &[u8]) -> DriverResult<WordSnapshot> {
        match self {
            Self::Docx => {
                Store::validate_word_original(bytes).map_err(crate::errors::core_error)?;
                Ok(encode(bytes))
            }
            Self::Doc => Ok(WordSnapshot::Legacy {
                legacy_text: Store::legacy_word_text(bytes).map_err(crate::errors::core_error)?,
            }),
        }
    }
}
fn hash(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}
fn encode(bytes: &[u8]) -> WordSnapshot {
    use base64::Engine;
    WordSnapshot::Document {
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
    owner: impl FnOnce() -> DriverResult<String>,
) -> DriverResult<WordSnapshot> {
    use crate::model_chat::attachments::CaseFiles;
    use std::io::Read;
    use WordSource::*;
    match source {
        CaseMaterial { case_id, id } => {
            let (name, file) = workspace.case_file(case_id, id)?;
            let format = WordFormat::from_name(&name)?;
            format.check_size(file.metadata()?.len())?;
            let mut bytes = Vec::new();
            file.take(format.limit() + 1).read_to_end(&mut bytes)?;
            format.preview(&bytes)
        }
        ChatOutput {
            case_id,
            id,
            turn,
            name,
        } => {
            standalone(case_id)?;
            let bytes = chat
                .session(&owner()?, id)?
                .open_draft(case_id, *turn, name)
                .await?;
            Ok(encode(&bytes))
        }
    }
}
pub fn save_word(
    workspace: &crate::workspace::WorkspaceCell,
    chat: &crate::model_chat::ModelChat,
    source: &WordSource,
    owner: impl FnOnce() -> DriverResult<String>,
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
            let session = chat.session(&owner()?, id)?;
            let original = session.draft(case_id, *turn, name)?;
            hm_core::word_comments::preserve_review(&original, &bytes)
                .map_err(crate::errors::core_error)?;
            session.save_draft(case_id, *turn, name, expected, &bytes)?;
            Ok(hash(&bytes))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        model_chat::{resources::harness::artifact, ModelChat},
        workspace::WorkspaceCell,
    };
    use base64::Engine;
    use serde_json::json;
    use std::fs;

    const DOCX: &[u8] = include_bytes!("../../../../tests/native/fixtures/sample-report.docx");

    #[tokio::test]
    async fn word_preview_checks_case_and_pinned_output_and_returns_identical_originals() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(&dir.path().join("case.db")).unwrap();
        let case = store
            .seed_example("af46b9c9-2e64-45b8-b8ea-023798e70191")
            .unwrap();
        let other = store
            .seed_example("cf5362a0-3beb-405a-9cbe-a9f3c466a2ce")
            .unwrap();
        let cell = WorkspaceCell::new(store, || {});
        let chat = ModelChat::default();
        let root = dir.path().join("work");
        fs::create_dir(&root).unwrap();
        let name = "交付稿.DOCX";
        let path = root.join(name);
        fs::write(&path, DOCX).unwrap();
        let pin = artifact::inspect(&root, name, |_| Ok(())).unwrap();
        let preview = artifact::preview_word(&root, &pin, |_| Ok(())).unwrap();
        let value = json!(preview);
        assert_eq!(value["digest"], pin.sha256);
        assert_eq!(
            value["content"],
            base64::engine::general_purpose::STANDARD.encode(DOCX)
        );
        assert!(value.get("comments").is_some() && value.get("legacyText").is_none());
        assert!(
            artifact::preview_word(&root, &pin, |_| Err(DriverError::invalid_state(
                "permission_denied"
            )))
            .is_err()
        );

        let title = cell.lock().unwrap().case_header(&case).unwrap().item.title;
        let id = artifact::archive(&cell, &case, &title, &root, &pin, |_| Ok(()), || Ok(()))
            .unwrap()
            .material;
        let source = |case_id: &str| WordSource::CaseMaterial {
            case_id: case_id.into(),
            id: id.clone(),
        };
        let owner = || panic!("Case materials never read chat sessions");
        assert!(open_word(&cell, &chat, &source(&other), owner)
            .await
            .is_err());
        fs::write(&path, vec![0; DOCX.len()]).unwrap();
        assert!(
            matches!(artifact::preview_word(&root, &pin, |_| Ok(())), Err(e) if e.code == "agent_source_changed")
        );
        assert_eq!(
            json!(open_word(&cell, &chat, &source(&case), owner)
                .await
                .unwrap()),
            value
        );
        cell.lock().unwrap().trash_item("material", &id).unwrap();
        assert!(open_word(&cell, &chat, &source(&case), owner)
            .await
            .is_err());
    }

    #[test]
    fn word_preview_rejects_disguised_inputs_and_keeps_legacy_text_read_only() {
        assert!(WordFormat::from_name("x.pdf").is_err());
        let legacy = WordFormat::from_name("材料.DoC").unwrap();
        assert!(matches!(legacy.preview(DOCX), Err(e) if e.code == "word_review_legacy_format"));
        assert!(legacy.check_size(Store::MAX_LEGACY_WORD_BYTES + 1).is_err());
        assert!(WordFormat::Docx
            .check_size(hm_core::word_comments::MAX_WORD_BYTES + 1)
            .is_err());
        assert!(WordFormat::Docx.preview(b"not a document").is_err());
        let snapshot = WordSnapshot::Legacy {
            legacy_text: "正文\n末段".into(),
        };
        assert_eq!(json!(snapshot), json!({"legacyText": "正文\n末段"}));
    }
}
