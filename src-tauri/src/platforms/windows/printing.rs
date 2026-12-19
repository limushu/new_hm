//! Explicit Windows print verbs only, without shell command construction.
use hm_runtime::platform::{DriverError, DriverResult, MaterialPrintDriver};
use std::{
    fs::{File, OpenOptions},
    os::windows::{ffi::OsStrExt, fs::OpenOptionsExt},
    path::Path,
};
use windows_sys::core::w;
use windows_sys::Win32::{
    Storage::FileSystem::FILE_SHARE_READ,
    System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
    UI::{
        Shell::{
            AssocQueryStringW, ShellExecuteExW, ASSOCF_INIT_IGNOREUNKNOWN, ASSOCSTR_COMMAND,
            SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
        },
        WindowsAndMessaging::SW_SHOWNORMAL,
    },
};

#[link(name = "winspool")]
unsafe extern "system" {
    fn GetDefaultPrinterW(buffer: *mut u16, chars: *mut u32) -> i32;
}

pub struct WindowsPrint;
fn unavailable() -> DriverError {
    DriverError::invalid_state("material_print_no_default")
}
impl MaterialPrintDriver for WindowsPrint {
    fn default_printer(&self) -> DriverResult<String> {
        // Query only the local default name. Never open a printer or submit a
        // probe job while the user is reviewing the selected materials.
        let mut chars = 0;
        unsafe { GetDefaultPrinterW(std::ptr::null_mut(), &mut chars) };
        if !(2..=32768).contains(&chars) {
            return Err(unavailable());
        }
        let mut buf = vec![0u16; chars as usize];
        if unsafe { GetDefaultPrinterW(buf.as_mut_ptr(), &mut chars) } == 0 {
            return Err(unavailable());
        }
        let end = buf
            .iter()
            .position(|&c| c == 0)
            .filter(|&i| i > 0)
            .ok_or_else(unavailable)?;
        String::from_utf16(&buf[..end]).map_err(|_| unavailable())
    }

    fn supports_print(&self, extension: &str) -> bool {
        let ext: Vec<u16> = format!(".{extension}")
            .encode_utf16()
            .chain(Some(0))
            .collect();
        let mut chars = 0;
        // A size query returns S_FALSE for an existing registration. We need
        // only the association, never a command string to parse or execute.
        let status = unsafe {
            AssocQueryStringW(
                ASSOCF_INIT_IGNOREUNKNOWN,
                ASSOCSTR_COMMAND,
                ext.as_ptr(),
                w!("print"),
                std::ptr::null_mut(),
                &mut chars,
            )
        };
        status >= 0 && chars > 1
    }

    fn pin(&self, path: &Path) -> DriverResult<File> {
        Ok(OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(path)?)
    }

    fn submit(&self, path: &Path, printer: &str) -> DriverResult<()> {
        let path: Vec<u16> = super::super::desktop::shell_path(path)?
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect();
        let expected = printer.to_owned();
        // Shell extensions can require an STA. The request waits for shell
        // handoff, but never interprets the application's exit as a job receipt.
        std::thread::Builder::new()
            .name("material-print".into())
            .spawn(move || {
                let failed = || DriverError::invalid_state("material_print_failed");
                if WindowsPrint.default_printer()? != expected {
                    return Err(DriverError::invalid_state("material_print_changed"));
                }
                let init =
                    unsafe { CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32) };
                if init < 0 {
                    return Err(failed());
                }
                let mut info = SHELLEXECUTEINFOW {
                    cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
                    fMask: SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
                    lpVerb: w!("print"),
                    lpFile: path.as_ptr(),
                    nShow: SW_SHOWNORMAL,
                    ..Default::default()
                };
                let submitted = unsafe { ShellExecuteExW(&mut info) };
                unsafe { CoUninitialize() };
                if submitted == 0 {
                    Err(failed())
                } else {
                    Ok(())
                }
            })?
            .join()
            .map_err(|_| DriverError::invalid_state("material_print_failed"))?
    }
}
