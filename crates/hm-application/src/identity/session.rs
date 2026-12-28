//! Serialize changes to device credentials. Interactive operations return busy
//! immediately while background/local readers can wait for an outstanding login.
use super::IdentityService;
use hm_runtime::platform::DriverError;
use std::sync::Mutex;

pub struct IdentitySession(Mutex<IdentityService>);

impl IdentitySession {
    pub fn new(service: IdentityService) -> Self {
        Self(Mutex::new(service))
    }
    pub fn try_access<T>(
        &self,
        action: impl FnOnce(&IdentityService) -> Result<T, DriverError>,
    ) -> Result<T, DriverError> {
        let service = self
            .0
            .try_lock()
            .map_err(|_| DriverError::invalid_state("identity_busy"))?;
        action(&service)
    }
    pub fn serialized<T>(
        &self,
        action: impl FnOnce(&IdentityService) -> Result<T, DriverError>,
    ) -> Result<T, DriverError> {
        let service = self
            .0
            .lock()
            .map_err(|_| DriverError::invalid_state("identity_service_unavailable"))?;
        action(&service)
    }
    pub fn with_local_owner<T>(
        &self,
        action: impl FnOnce(&str) -> Result<T, DriverError>,
    ) -> Result<T, DriverError> {
        self.serialized(|service| {
            action(
                &service
                    .local_account_id()?
                    .unwrap_or_else(|| "local".into()),
            )
        })
    }
}
