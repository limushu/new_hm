//! All document clients share these capabilities. Device implementations are
//! supplied once at startup. A picker grant lives only as long as its Document.
use super::{import_paths, import_sources, open_material_file, FileAction, ImportReport};
use crate::{
    errors::core_error,
    material_print::{PrintFile, PrintPlan, PrintReceipt, PrintSession},
    workspace::WorkspaceCell,
};
use hm_core::{LedgerEntry, MaterialTarget};
use hm_runtime::{
    platform::{
        Document, DocumentDriver, DriverError, DriverResult, ExternalOpenDriver,
        LocalFilesystemDriver, MaterialPrintDriver,
    },
    Capability, RuntimeManifest,
};
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::Arc,
};

pub enum MaterialInput<'a> {
    Picker(&'a str),
    Dropped(Vec<PathBuf>),
}

pub struct DocumentService {
    manifest: Arc<RuntimeManifest>,
    files: Arc<dyn DocumentDriver>,
    local: Arc<dyn LocalFilesystemDriver>,
    external: Box<dyn ExternalOpenDriver>,
    printer: Option<Box<dyn MaterialPrintDriver>>,
    print_session: PrintSession,
}

// Other application services (skills, backups, history) consume this restricted
// port too. Never hand the unrestricted platform driver to a command handler.
impl DocumentDriver for DocumentService {
    fn pick(&self, title: &str, multiple: bool) -> DriverResult<Option<Vec<Box<dyn Document>>>> {
        self.manifest.require(Capability::FilePicker)?;
        self.files.pick(title, multiple)
    }

    fn export(&self, title: &str, name: &str, source: &mut dyn Read) -> DriverResult<Option<u64>> {
        self.manifest.require(Capability::FileExport)?;
        self.files.export(title, name, source)
    }
}

impl DocumentService {
    pub fn new(
        manifest: Arc<RuntimeManifest>,
        files: Arc<dyn DocumentDriver>,
        local: Arc<dyn LocalFilesystemDriver>,
        external: Box<dyn ExternalOpenDriver>,
        printer: Option<Box<dyn MaterialPrintDriver>>,
    ) -> Self {
        Self {
            manifest,
            files,
            local,
            external,
            printer,
            print_session: PrintSession::default(),
        }
    }

    pub fn import(
        &self,
        workspace: &WorkspaceCell,
        target: &MaterialTarget,
        input: MaterialInput<'_>,
    ) -> DriverResult<ImportReport> {
        match input {
            MaterialInput::Picker(title) => {
                let Some(files) = self.pick(title, true)? else {
                    return Ok(ImportReport::default());
                };
                import_sources(|| workspace.lock(), target, files.into_iter().map(Ok))
            }
            MaterialInput::Dropped(paths) => {
                self.manifest.require(Capability::NativeDrop)?;
                import_paths(workspace, target, paths, self.local.as_ref())
            }
        }
    }

    pub fn pin_directory(
        &self,
        path: &Path,
    ) -> DriverResult<Box<dyn hm_runtime::platform::PinnedDirectory>> {
        self.local.pin_directory(path)
    }
    pub fn resolve_source(&self, cwd: &Path, input: &str) -> DriverResult<PathBuf> {
        self.local.resolve_source(cwd, input)
    }

    pub fn pick_local_files(&self, title: &str, multiple: bool) -> DriverResult<Vec<PathBuf>> {
        self.manifest.require(Capability::LocalFilePicker)?;
        Ok(self.local.pick_files(title, multiple)?.unwrap_or_default())
    }

    pub fn save_receipt(
        &self,
        workspace: &WorkspaceCell,
        input: LedgerEntry,
        path: &Path,
        receipt: &str,
    ) -> DriverResult<()> {
        self.manifest.require(Capability::LocalFilePicker)?;
        workspace
            .lock()?
            .save_ledger_with_receipt(input, path, receipt)
            .map_err(core_error)
    }

    pub fn open_material(
        &self,
        workspace: &WorkspaceCell,
        id: &str,
        action: FileAction,
    ) -> DriverResult<()> {
        self.manifest.require(action.capability())?;
        open_material_file(workspace, id, action, self.external.as_ref())
    }

    /// Only for trusted application code that has already pinned and verified
    /// the target. User-facing material operations take IDs, never shell paths.
    pub fn open_verified(&self, path: &Path, action: FileAction) -> DriverResult<()> {
        self.manifest.require(action.capability())?;
        action.handoff(self.external.as_ref(), path)
    }

    pub fn export_material(
        &self,
        workspace: &WorkspaceCell,
        id: &str,
        title: &str,
    ) -> DriverResult<bool> {
        self.manifest.require(Capability::FileExport)?;
        let (name, mut source) = {
            let store = workspace.lock()?;
            let item = store.material(id).map_err(core_error)?;
            let path = store.material_path(id).map_err(core_error)?;
            (item.name, File::open(path)?)
        };
        let size = source.metadata()?.len();
        self.export_checked(title, &name, &mut source, size)
    }

    pub fn export_bytes(&self, title: &str, name: &str, mut bytes: &[u8]) -> DriverResult<bool> {
        let size = bytes.len() as u64;
        self.export_checked(title, name, &mut bytes, size)
    }

    fn export_checked(
        &self,
        title: &str,
        name: &str,
        source: &mut dyn Read,
        size: u64,
    ) -> DriverResult<bool> {
        match self.export(title, name, source)? {
            None => Ok(false),
            Some(n) if n == size => Ok(true),
            Some(_) => Err(DriverError::invalid_state("document_export_incomplete")),
        }
    }

    fn printer(&self) -> DriverResult<&dyn MaterialPrintDriver> {
        self.manifest.require(Capability::MaterialPrint)?;
        self.printer
            .as_deref()
            .ok_or_else(|| DriverError::unsupported("material-print"))
    }
    pub fn prepare_print(
        &self,
        workspace: &WorkspaceCell,
        owner: impl FnOnce() -> DriverResult<String>,
        case_id: String,
        ids: Vec<String>,
    ) -> DriverResult<PrintPlan> {
        self.print_session
            .prepare(workspace, self.printer()?, owner()?, case_id, ids)
    }
    pub fn submit_print(
        &self,
        workspace: &WorkspaceCell,
        owner: impl Fn() -> DriverResult<String>,
        case_id: &str,
        printer: &str,
        files: Vec<PrintFile>,
    ) -> DriverResult<Vec<PrintReceipt>> {
        self.print_session
            .submit(workspace, self.printer()?, owner, case_id, printer, files)
    }
}

pub fn preview_path(
    workspace: &WorkspaceCell,
    id: &str,
    case_id: Option<&str>,
) -> DriverResult<PathBuf> {
    let store = workspace.lock()?;
    let path = {
        if let Some(case) = case_id {
            if store.material(id).map_err(core_error)?.case_id != case {
                return Err(core_error(hm_core::Error::NotFound));
            }
        }
        store.material_path(id).map_err(core_error)?
    };
    let extension = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if ![
        "pdf", "png", "jpg", "jpeg", "gif", "webp", "bmp", "webm", "ogg", "mp3", "wav", "m4a",
        "mp4",
    ]
    .contains(&extension.as_str())
    {
        return Err(DriverError::invalid_state("preview_format_unsupported"));
    }
    Ok(path)
}
