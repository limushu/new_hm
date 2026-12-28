use super::{web_link, Catalog, ConnectionConfig, Session, WEB_HOME};
use hm_runtime::platform::{BrowserDriver, DriverError, DriverResult, IdentityDriver};
use std::sync::{Arc, Mutex};
fn thread_key(case_id: &str) -> DriverResult<String> {
    if case_id.len() != 36
        || !case_id.bytes().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
    {
        return Err(DriverError::invalid_state("research_link_invalid"));
    }
    Ok(format!(
        "external.zhiexa.thread.{}",
        case_id.to_ascii_lowercase()
    ))
}

const KEY: &str = "external.zhiexa.mcp";
pub struct ResearchService {
    credentials: Box<dyn IdentityDriver>,
    browser: Arc<dyn BrowserDriver>,
    session: Mutex<Option<Session>>,
}
fn failure() -> DriverError {
    DriverError::invalid_state("research_unavailable")
}
#[derive(serde::Serialize)]
pub struct Status {
    pub installed: bool,
    pub configured: bool,
}
impl ResearchService {
    pub fn new(credentials: Box<dyn IdentityDriver>, browser: Arc<dyn BrowserDriver>) -> Self {
        Self {
            credentials,
            browser,
            session: Mutex::new(None),
        }
    }
    pub fn open(&self, case_id: String) -> DriverResult<()> {
        let url = self.thread(case_id)?.unwrap_or_else(|| WEB_HOME.into());
        self.browser
            .open_url(&web_link(&url)?)
            .map_err(|_| failure())
    }
    pub fn thread(&self, case_id: String) -> DriverResult<Option<String>> {
        if !self.credentials.installed() {
            return Ok(None);
        }
        self.credentials.load(&thread_key(&case_id)?)
    }
    pub fn pin(&self, case_id: String, url: Option<String>) -> DriverResult<()> {
        let url = url.as_deref().map(web_link).transpose()?;
        self.credentials
            .save(&thread_key(&case_id)?, url.as_deref())
    }
    pub fn status(&self) -> DriverResult<Status> {
        let installed = self.credentials.installed();
        Ok(Status {
            installed,
            configured: installed && self.credentials.load(KEY)?.is_some(),
        })
    }
    pub fn configure(&self, endpoint: String, token: String) -> DriverResult<()> {
        let mut current = self.session.try_lock().map_err(|_| failure())?;
        let c = ConnectionConfig::new(&endpoint, &token)?;
        let text = serde_json::to_string(&c).map_err(|_| failure())?;
        let session = Session::open(c)?;
        self.credentials.save(KEY, Some(&text))?;
        *current = Some(session);
        Ok(())
    }
    pub fn disconnect(&self) -> DriverResult<()> {
        let mut current = self.session.try_lock().map_err(|_| failure())?;
        self.credentials.save(KEY, None)?;
        current.take();
        Ok(())
    }
    pub fn tools(&self) -> DriverResult<Catalog> {
        let mut current = self.session.try_lock().map_err(|_| failure())?;
        let value = self
            .credentials
            .load(KEY)?
            .ok_or_else(|| DriverError::invalid_state("research_not_configured"))?;
        let c = serde_json::from_str(&value).map_err(|_| failure())?;
        let session = Session::open(c)?;
        let result = session.catalog();
        *current = Some(session);
        Ok(result)
    }
    pub fn call(
        &self,
        connection: String,
        name: String,
        arguments: serde_json::Value,
    ) -> DriverResult<String> {
        self.session
            .try_lock()
            .map_err(|_| failure())?
            .as_mut()
            .ok_or_else(|| DriverError::invalid_state("research_not_configured"))?
            .call(&connection, &name, arguments)
    }
}
