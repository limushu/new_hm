//! Declarative connectors. An installed manifest never executes a program,
//! grants access to a case, or supplies credentials to the model.
use super::{
    err,
    history::{storage, HistoryStore},
    privacy, sources, ModelChat,
};
use hm_runtime::platform::{DriverError, DriverResult};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, sync::Arc};
use uuid::Uuid;

mod http;
mod inventory;
#[cfg(test)]
mod tests;
mod tools;
pub use http::StreamableHttp;
pub(super) use inventory::initialize;

fn invalid() -> DriverError {
    err("agent_connector_invalid")
}
fn changed() -> DriverError {
    err("agent_connector_changed")
}
fn denied() -> DriverError {
    err("agent_connector_denied")
}
fn large() -> DriverError {
    err("agent_connector_size")
}
fn protocol() -> DriverError {
    err("agent_connector_protocol")
}
fn uuid() -> String {
    Uuid::new_v4().to_string()
}
fn hash(v: &impl Serialize) -> DriverResult<String> {
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(v).map_err(storage)?)
    ))
}
fn checked(s: &str, max: usize) -> bool {
    !s.is_empty()
        && s.trim() == s
        && s.chars().count() <= max
        && sources::safe_text(s)
        && privacy::masked(s).is_none()
}
fn machine(s: &str, max: usize) -> bool {
    s.len() <= max
        && !s.is_empty()
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'.' | b'_'))
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub id: String,
    pub name: String,
    pub version: u32,
    pub description: String,
    pub endpoint: String,
}
impl Manifest {
    fn validate(&self) -> DriverResult<()> {
        if !machine(&self.id, 48)
            || !self.id.starts_with(|c: char| c.is_ascii_lowercase())
            || self.id != self.id.to_ascii_lowercase()
            || !checked(&self.name, 64)
            || !checked(&self.description, 240)
            || self.version == 0
            || !checked(&self.endpoint, 720)
        {
            return Err(invalid());
        }
        http::endpoint(&self.endpoint)?;
        Ok(())
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Resource {
    pub name: String,
    pub uri: String,
    #[serde(rename = "mimeType")]
    pub mime: Option<String>,
}
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Tool {
    pub name: String,
    pub description: Option<String>,
    #[serde(rename = "inputSchema")]
    pub schema: Value,
}
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Catalog {
    pub server: String,
    pub version: String,
    pub protocol: String,
    pub resources: Vec<Resource>,
    pub tools: Vec<Tool>,
}
impl Catalog {
    fn check(&self) -> DriverResult<()> {
        if self.resources.len() > 128
            || self.tools.len() > 64
            || serde_json::to_vec(self).map_err(storage)?.len() > 512 * 1024
        {
            return Err(large());
        }
        if !checked(&self.server, 128)
            || !checked(&self.version, 96)
            || !checked(&self.protocol, 32)
        {
            return Err(protocol());
        }
        let mut seen = HashSet::new();
        for r in &self.resources {
            if !checked(&r.uri, 1024)
                || !checked(&r.name, 160)
                || r.mime.as_ref().is_some_and(|v| !checked(v, 140))
                || !seen.insert(&r.uri)
            {
                return Err(protocol());
            }
        }
        seen.clear();
        for t in &self.tools {
            if !machine(&t.name, 128)
                || t.schema["type"] != "object"
                || !seen.insert(&t.name)
                || t.description.as_ref().is_some_and(|v| v.len() > 8192)
                || t.schema.to_string().len() > 32 * 1024
            {
                return Err(protocol());
            }
        }
        privacy::check(&serde_json::to_string(self).map_err(storage)?)?;
        Ok(())
    }
}
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Operation {
    Read { uri: String },
    Call { name: String, arguments: Value },
}

/// Drivers only contact the reviewed endpoint. The callback must be checked
/// again after discovery and before sending the actual resource or tool request.
pub trait Driver: Send + Sync {
    fn discover(&self, service: &Manifest) -> DriverResult<Catalog>;
    fn invoke(
        &self,
        service: &Manifest,
        catalog: &Catalog,
        op: &Operation,
        verify: &dyn Fn() -> DriverResult<()>,
    ) -> DriverResult<String>;
}
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Base {
    id: String,
    version: String,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Grant {
    resource: Vec<usize>,
    tool: Vec<usize>,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Binding {
    base: Base,
    permit: String,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Request {
    binding: Binding,
    op: Operation,
    token: String,
}
#[derive(Serialize)]
pub struct Extension {
    base: Base,
    manifest: Manifest,
    enabled: bool,
    catalog: Option<Catalog>,
    grant: Option<Grant>,
    permit: Option<String>,
    grants: i64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    manifest: Manifest,
    digest: String,
    previous: Option<Base>,
    old_version: Option<u32>,
    old_endpoint: Option<String>,
    available: bool,
}
#[derive(Serialize, Default)]
pub struct Panel {
    supported: bool,
    installed: Vec<Extension>,
    candidates: Vec<Candidate>,
    review: Option<Review>,
    result: Option<String>,
    recent: Vec<Entry>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Review {
    request: Request,
    digest: String,
    endpoint: String,
    title: String,
}
#[derive(Serialize)]
pub struct Entry {
    name: String,
    service: String,
    at: i64,
    state: String,
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    List,
    Discover {
        bundle: String,
    },
    Install {
        manifest: Manifest,
        digest: String,
        previous: Option<Base>,
    },
    Connect {
        base: Base,
    },
    Disable {
        base: Base,
    },
    Remove {
        base: Base,
    },
    Permit {
        base: Base,
        grant: Grant,
        previous: Option<String>,
    },
    Revoke {
        binding: Binding,
    },
    Preview {
        binding: Binding,
        op: Operation,
    },
    Review {
        request: Request,
    },
    Execute {
        review: Review,
    },
}

impl ModelChat {
    pub fn with_connectors(mut self, driver: impl Driver + 'static) -> Self {
        let driver = Arc::new(driver);
        self.connectors = Some(driver.clone());
        tools::register(&mut self.extensions, driver);
        self
    }
}
