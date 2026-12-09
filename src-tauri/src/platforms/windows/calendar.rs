use hm_runtime::platform::*;
use serde_json::json;
use std::path::PathBuf;
pub struct Outlook(pub PathBuf);
const SCRIPT: &str = include_str!("outlook.ps1");
impl Outlook {
    fn installed(&self) -> bool {
        use windows_sys::Win32::System::Registry::*;
        let name: Vec<u16> = "Outlook.Application\\CLSID"
            .encode_utf16()
            .chain(Some(0))
            .collect();
        unsafe {
            RegGetValueW(
                HKEY_CLASSES_ROOT,
                name.as_ptr(),
                std::ptr::null(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            ) == 0
        }
    }
    fn invoke(&self, args: serde_json::Value) -> DriverResult<serde_json::Value> {
        if !self.0.is_file() {
            return Err(DriverError::invalid_state("calendar_permission_denied"));
        }
        super::call(SCRIPT, args, "windows_outlook_unavailable")
    }
}
impl CalendarDriver for Outlook {
    fn provider(&self) -> Option<&'static str> {
        Some("outlook")
    }
    fn support(&self) -> DriverResult<CalendarSupport> {
        let installed = self.installed();
        Ok(CalendarSupport {
            installed,
            authorization: if !installed {
                Authorization::Unavailable
            } else if self.0.is_file() {
                Authorization::Granted
            } else {
                Authorization::NotDetermined
            },
        })
    }
    fn request_authorization(&self) -> DriverResult<Authorization> {
        if !self.installed() {
            return Err(DriverError::invalid_state("windows_outlook_unavailable"));
        }
        super::call(
            SCRIPT,
            json!({"op":"targets"}),
            "windows_outlook_unavailable",
        )?;
        if let Some(p) = self.0.parent() {
            std::fs::create_dir_all(p)?
        }
        std::fs::write(&self.0, b"1")?;
        Ok(Authorization::Granted)
    }
    fn targets(&self) -> DriverResult<Vec<CalendarTarget>> {
        serde_json::from_value(self.invoke(json!({"op":"targets"}))?["targets"].clone())
            .map_err(|_| DriverError::invalid_state("calendar_state_invalid"))
    }
    fn upsert(
        &self,
        event: &CalendarCopy,
        target: &str,
        external: Option<&str>,
    ) -> DriverResult<String> {
        self.invoke(json!({"op":"upsert","event":event,"target":target,"external":external}))?["id"]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| DriverError::invalid_state("calendar_state_invalid"))
    }
    fn remove(&self, event_id: &str, external: &str) -> DriverResult<()> {
        self.invoke(json!({"op":"remove","eventId":event_id,"external":external}))?;
        Ok(())
    }
}
