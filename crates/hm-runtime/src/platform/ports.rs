//! Small capability-specific ports. Directory access is deliberately separate
//! from external documents: mobile providers need not expose local paths.
use super::DriverResult;
use std::path::{Path, PathBuf};

pub trait HostDriver: Send + Sync {
    fn set_theme(&self, theme: Option<&str>) -> DriverResult<()>;
    /// Authoritative state of this app window. None means the host cannot
    /// observe it; callers may then use their WebView lifecycle hint.
    fn foreground(&self) -> DriverResult<Option<bool>> {
        Ok(None)
    }
}
pub trait ExternalOpenDriver: Send + Sync {
    fn open_file(&self, path: &Path) -> DriverResult<()>;
    fn reveal_file(&self, _path: &Path) -> DriverResult<()> {
        Err(super::DriverError::unsupported("reveal_file"))
    }
    fn choose_application(&self, _path: &Path) -> DriverResult<()> {
        Err(super::DriverError::unsupported("choose_application"))
    }
}
/// Native document handoff. Submission only acknowledges a system request,
/// not the outcome of a print job or even acceptance by the spooler.
pub trait MaterialPrintDriver: Send + Sync {
    fn default_printer(&self) -> DriverResult<String>;
    fn supports_print(&self, extension: &str) -> bool;
    /// Keep the checked version stable through the handoff.
    fn pin(&self, path: &Path) -> DriverResult<std::fs::File>;
    fn submit(&self, path: &Path, printer: &str) -> DriverResult<()>;
}
/// Native drops, backup and receipt attachment require local paths. External
/// document providers, including mobile pickers, need not expose a filesystem.
pub trait LocalFilesystemDriver: Send + Sync {
    fn open_document(&self, _path: &Path) -> DriverResult<Box<dyn super::Document>> {
        Err(super::DriverError::unsupported("native_drop"))
    }
    fn pick_files(&self, title: &str, multiple: bool) -> DriverResult<Option<Vec<PathBuf>>>;
    fn pick_folder(&self, title: &str) -> DriverResult<Option<PathBuf>>;
}
