pub mod documents;
pub(crate) mod lifecycle;
use tauri_plugin_autostart::ManagerExt;
pub mod notifications;
#[cfg(windows)]
pub(crate) mod windows_icon;
use hm_runtime::platform::{
    DriverError, DriverResult, ExternalOpenDriver, HostDriver, LocalFilesystemDriver,
};
use std::path::{Path, PathBuf};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

pub struct DesktopPlatform(pub tauri::AppHandle);
impl LocalFilesystemDriver for DesktopPlatform {
    #[cfg(windows)]
    fn pin_directory(
        &self,
        path: &Path,
    ) -> DriverResult<Box<dyn hm_runtime::platform::PinnedDirectory>> {
        super::windows::pinned::pin(path)
    }
    #[cfg(windows)]
    fn resolve_source(&self, cwd: &Path, input: &str) -> DriverResult<PathBuf> {
        super::windows::pinned::resolve_source(cwd, input)
    }
    fn open_document(&self, path: &Path) -> DriverResult<Box<dyn hm_runtime::platform::Document>> {
        documents::open_local(path.to_owned())
    }
    fn pick_files(&self, title: &str, multiple: bool) -> DriverResult<Option<Vec<PathBuf>>> {
        let dialog = self.0.dialog().file().set_title(title);
        let files = if multiple {
            dialog.blocking_pick_files()
        } else {
            dialog.blocking_pick_file().map(|file| vec![file])
        };
        files
            .map(|files| {
                files
                    .into_iter()
                    .map(|file| file.into_path().map_err(DriverError::io))
                    .collect()
            })
            .transpose()
    }
    fn pick_folder(&self, title: &str) -> DriverResult<Option<PathBuf>> {
        self.0
            .dialog()
            .file()
            .set_title(title)
            .blocking_pick_folder()
            .map(|file| file.into_path().map_err(DriverError::io))
            .transpose()
    }
}

#[test]
#[cfg(windows)]
fn shell_accepts_the_exact_validated_document() {
    let path = std::env::temp_dir().join(format!("案笺 原件 {}.docx", uuid::Uuid::new_v4()));
    std::fs::write(&path, b"mock-end").unwrap();
    let canonical = path.canonicalize().unwrap();
    let native = shell_path(&canonical).unwrap();
    assert!(!native.as_os_str().to_string_lossy().starts_with(r"\\?\"));
    assert_eq!(native.canonicalize().unwrap(), canonical);
    assert_eq!(std::fs::read(&native).unwrap(), b"mock-end");
    std::fs::remove_file(&path).unwrap();
}
// Only adapt an already validated path at the shell boundary. Win32 shell
// APIs reject the verbatim drive paths returned by std::fs::canonicalize.
#[cfg(windows)]
pub(super) fn shell_path(path: &Path) -> DriverResult<std::borrow::Cow<'_, Path>> {
    use std::path::{Component, Prefix};
    let candidate = match path.components().next() {
        Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::VerbatimUNC(_, _)) => {
            use std::os::windows::ffi::{OsStrExt, OsStringExt};
            let unc = r"\\"
                .encode_utf16()
                .chain(path.as_os_str().encode_wide().skip(8))
                .collect::<Vec<_>>();
            std::borrow::Cow::Owned(PathBuf::from(std::ffi::OsString::from_wide(&unc)))
        }
        _ => std::borrow::Cow::Borrowed(dunce::simplified(path)),
    };
    if candidate.as_os_str().to_string_lossy().starts_with(r"\\?\") {
        return Err(DriverError::invalid_state("shell_path_unsupported"));
    }
    if candidate.as_ref() != path && candidate.canonicalize().as_deref().ok() != Some(path) {
        return Err(DriverError::invalid_state("shell_path_unsupported"));
    }
    Ok(candidate)
}
impl ExternalOpenDriver for DesktopPlatform {
    fn reveal_file(&self, path: &Path) -> DriverResult<()> {
        #[cfg(windows)]
        let path = shell_path(path)?;
        self.0
            .opener()
            .reveal_item_in_dir(path)
            .map_err(DriverError::io)
    }
    #[cfg(windows)]
    fn choose_application(&self, path: &Path) -> DriverResult<()> {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::{
            System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
            UI::Shell::{SHOpenWithDialog, OAIF_EXEC, OAIF_HIDE_REGISTRATION, OPENASINFO},
        };
        let parent = self
            .0
            .get_webview_window("main")
            .ok_or_else(|| DriverError::invalid_state("window_unavailable"))?
            .hwnd()
            .map_err(DriverError::io)?;
        // The Windows chooser must run on an STA. Keep the file buffer and owner window alive until it closes.
        let owner = parent.0 as usize;
        let file: Vec<u16> = shell_path(path)?
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect();
        std::thread::Builder::new()
            .name("open-with-dialog".into())
            .spawn(move || {
                let info = OPENASINFO {
                    pcszFile: file.as_ptr(),
                    pcszClass: std::ptr::null(),
                    oaifInFlags: OAIF_EXEC | OAIF_HIDE_REGISTRATION,
                };
                let init =
                    unsafe { CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32) };
                if init < 0 {
                    return Err(DriverError::io(std::io::Error::from_raw_os_error(init)));
                }
                let result = unsafe { SHOpenWithDialog(owner as _, &info) };
                unsafe { CoUninitialize() };
                if result >= 0 || result as u32 == 0x800704c7 {
                    Ok(())
                } else {
                    Err(DriverError::invalid_state("file_chooser_unavailable"))
                }
            })?
            .join()
            .map_err(|_| DriverError::invalid_state("window_unavailable"))?
    }
    fn open_file(&self, path: &Path) -> DriverResult<()> {
        #[cfg(windows)]
        let path = shell_path(path)?;
        self.0
            .opener()
            .open_path(path.to_string_lossy().as_ref(), None::<&str>)
            .map_err(DriverError::io)
    }
}
impl HostDriver for DesktopPlatform {
    fn autostart(&self) -> DriverResult<bool> {
        self.0.autolaunch().is_enabled().map_err(DriverError::io)
    }
    fn set_autostart(&self, enabled: bool) -> DriverResult<()> {
        if enabled {
            self.0.autolaunch().enable()
        } else {
            self.0.autolaunch().disable()
        }
        .map_err(DriverError::io)
    }
    fn set_theme(&self, theme: Option<&str>) -> DriverResult<()> {
        let theme = theme.map(|value| {
            if value == "dark" {
                tauri::Theme::Dark
            } else {
                tauri::Theme::Light
            }
        });
        self.0
            .get_webview_window("main")
            .ok_or_else(|| DriverError::invalid_state("window_unavailable"))?
            .set_theme(theme)
            .map_err(DriverError::io)
    }
}
