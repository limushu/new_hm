//! Small capability-specific ports. Directory access is deliberately separate
//! from external documents: mobile providers need not expose local paths.
use super::DriverResult;
use std::path::{Path, PathBuf};

/// URLs have been validated by the owning application use case.
pub trait BrowserDriver: Send + Sync {
    fn open_url(&self, url: &str) -> DriverResult<()>;
}
pub trait HostDriver: Send + Sync {
    fn set_theme(&self, theme: Option<&str>) -> DriverResult<()>;
    fn autostart(&self) -> DriverResult<bool> {
        Err(super::DriverError::unsupported("autostart"))
    }
    fn set_autostart(&self, _enabled: bool) -> DriverResult<()> {
        Err(super::DriverError::unsupported("autostart"))
    }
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
    fn pin_directory(&self, _path: &Path) -> DriverResult<Box<dyn PinnedDirectory>> {
        Err(super::DriverError::unsupported("pinned_directory"))
    }
    fn resolve_source(&self, _cwd: &Path, _input: &str) -> DriverResult<PathBuf> {
        Err(super::DriverError::unsupported("local_source"))
    }
    fn open_document(&self, _path: &Path) -> DriverResult<Box<dyn super::Document>> {
        Err(super::DriverError::unsupported("native_drop"))
    }
    fn pick_files(&self, title: &str, multiple: bool) -> DriverResult<Option<Vec<PathBuf>>>;
    fn pick_folder(&self, title: &str) -> DriverResult<Option<PathBuf>>;
}

/// The driver holds the folder identity while inspecting, copying or handing
/// off a file. Each returned handle must belong to the pinned directory.
pub trait PinnedDirectory: Send + Sync {
    fn base(&self) -> &Path;
    fn check(&self, file: &std::fs::File) -> DriverResult<()>;
    fn create(&self, path: &Path) -> DriverResult<std::fs::File>;
    fn shared(&self, path: &Path) -> DriverResult<std::fs::File>;
    fn attributes(&self, path: &Path) -> DriverResult<std::fs::File>;
}
