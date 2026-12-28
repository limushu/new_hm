//! User-facing host operations. A registered host may still lack individual capabilities.
use hm_runtime::{
    platform::{DriverError, DriverResult, HostDriver},
    Capability, RuntimeManifest,
};
use std::sync::Arc;
pub struct HostService {
    manifest: Arc<RuntimeManifest>,
    driver: Arc<dyn HostDriver>,
}
impl HostService {
    pub fn new(manifest: Arc<RuntimeManifest>, driver: Arc<dyn HostDriver>) -> Self {
        Self { manifest, driver }
    }
    pub fn autostart(&self) -> DriverResult<bool> {
        self.manifest.require(Capability::Autostart)?;
        self.driver.autostart()
    }
    pub fn set_autostart(&self, enabled: bool) -> DriverResult<()> {
        self.manifest.require(Capability::Autostart)?;
        self.driver.set_autostart(enabled)
    }
    pub fn close_to_tray(&self, workspace: &crate::workspace::WorkspaceCell) -> bool {
        self.manifest.require(Capability::Tray).is_ok()
            && workspace
                .lock()
                .ok()
                .and_then(|store| store.setting("close_to_tray").ok().flatten())
                .is_none_or(|v| v != "false")
    }
    pub fn set_theme(&self, theme: &str) -> DriverResult<()> {
        let theme = match theme {
            "system" => None,
            "dark" => Some("dark"),
            "light" => Some("light"),
            _ => return Err(DriverError::invalid_state("theme_invalid")),
        };
        self.manifest.require(Capability::WindowTheme)?;
        self.driver.set_theme(theme)
    }
}
