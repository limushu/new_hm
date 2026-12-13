pub mod documents;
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
impl ExternalOpenDriver for DesktopPlatform {
    fn reveal_file(&self, path: &Path) -> DriverResult<()> {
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
        let file: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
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
                    Err(DriverError::io(std::io::Error::from_raw_os_error(result)))
                }
            })?
            .join()
            .map_err(|_| DriverError::invalid_state("window_unavailable"))?
    }
    fn open_file(&self, path: &Path) -> DriverResult<()> {
        self.0
            .opener()
            .open_path(path.to_string_lossy().as_ref(), None::<&str>)
            .map_err(DriverError::io)
    }
}
impl HostDriver for DesktopPlatform {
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
