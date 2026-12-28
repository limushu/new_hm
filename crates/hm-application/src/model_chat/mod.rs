//! Case- and connection-bound conversation lifecycle. Drivers own provider protocols and secrets.
pub mod agent;
pub mod attachments;
pub mod board;
pub mod case_tools;
pub mod case_work;
pub mod connectors;
mod contracts;
pub mod controls;
mod conversation;
pub mod history;
mod materials;
pub mod panels;
pub mod providers;
pub mod resources;
pub mod skills;
pub mod sources;
mod tasks;
#[cfg(test)]
mod tests;
mod turn;
pub mod workspace;

pub use contracts::*;
pub use conversation::{
    compaction, context, grants, history_search, memory, privacy, profile, SessionAccess,
    SwitchModel,
};
pub use materials::{documents, excerpt, originals};
use materials::{passage, relevance};
use tasks::jobs;
pub use tasks::PendingTurn;
pub(crate) use tasks::{actions, task_runtime};

use hm_runtime::platform::{DriverError, DriverResult};
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
};
use tokio::sync::watch;
use uuid::Uuid;

fn err(code: &str) -> DriverError {
    DriverError::invalid_state(code)
}
#[derive(Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
struct Scope {
    case_id: String,
    provider: String,
    connection: String,
}
#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct Thread {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    scope: Scope,
    cursor: Option<String>,
    past: Vec<Past>,
    #[serde(default)]
    trail: compaction::Trail,
    #[serde(default)]
    earlier_turns: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_usage: Option<context::ModelUsage>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    last_steps: Vec<context::StepContext>,
    touched: u64,
}
struct Pending {
    isolated: bool,
    session: String,
    scope: Scope,
    expert: Option<String>,
    cancel: watch::Sender<bool>,
}
impl Pending {
    fn uses(&self, provider: &str) -> bool {
        self.scope.provider == provider || self.expert.as_deref() == Some(provider)
    }
}
#[derive(Default)]
struct State {
    jobs: HashMap<String, jobs::Job>,
    threads: HashMap<String, Thread>,
    calls: HashMap<String, Pending>,
    dispatched: VecDeque<String>,
    tick: u64,
    changing: std::collections::HashSet<String>,
}
#[derive(Default)]
pub struct ModelChat {
    board: Mutex<board::Live>,
    companions: Mutex<board::links::Grants>,
    connectors: Option<Arc<dyn connectors::Driver>>,
    panels: Option<Arc<dyn panels::Driver>>,
    staged_panel: Mutex<Option<panels::Pending>>,
    bundle: Mutex<Option<resources::bundle::Pending>>,
    workspaces: Option<Arc<workspace::Workspaces>>,
    archive: Mutex<Option<history::import::Staged>>,
    device_features: String,
    extensions: agent::extensions::Registry,
    resources: Option<Arc<resources::Library>>,
    history: Option<history::HistoryStore>,
    drivers: HashMap<&'static str, Arc<dyn ModelDriver>>,
    state: Mutex<State>,
}
impl ModelChat {
    pub fn with_manifest(mut self, manifest: &hm_runtime::RuntimeManifest) -> Self {
        self.device_features = agent::capabilities::device_features(manifest);
        self
    }
    pub fn with_history(mut self, path: std::path::PathBuf) -> Self {
        self.history = Some(history::HistoryStore::new(path));
        self
    }
    pub fn history(&self) -> DriverResult<&history::HistoryStore> {
        self.history
            .as_ref()
            .ok_or_else(|| err("model_history_unavailable"))
    }
    pub fn new(drivers: impl IntoIterator<Item = Arc<dyn ModelDriver>>) -> Self {
        let mut s = Self::default();
        skills::register(&mut s.extensions);
        board::register(&mut s.extensions);
        case_work::register(&mut s.extensions);
        s.extensions.install(agent::evidence::Compare);
        s.extensions.install(agent::retained::ReadResult);
        s.extensions.install(agent::clarification::AskUser);
        s.extensions.install(agent::progress::UpdatePlan);
        s.extensions.install(history_search::FindHistory);
        for driver in drivers {
            assert!(
                s.drivers.insert(driver.id(), driver).is_none(),
                "duplicate model driver"
            );
        }
        s
    }
    fn driver(&self, id: &str) -> DriverResult<&dyn ModelDriver> {
        self.drivers
            .get(id)
            .map(|d| d.as_ref())
            .ok_or_else(|| err("model_driver_unavailable"))
    }
    fn discover_draft(
        &self,
        owner: &str,
        scope: &Scope,
        model: &str,
        question: &str,
        session: Option<&str>,
        plan_only: bool,
    ) -> DriverResult<(agent::extensions::Discovery, Option<profile::Active>)> {
        let history = self.history()?;
        let mut discovery = self.extensions.discover_for(
            history,
            owner,
            &scope.case_id,
            question,
            session,
            plan_only,
        )?;
        let settings = history.profile(scope, owner, model)?;
        if let Some(active) = &settings {
            discovery.disable(&active.effective.disabled);
        }
        Ok((discovery, settings))
    }

    /// Previewing draft eligibility must not connect to the provider, open
    /// a local path, send the question, create a session or grant access.
    pub fn draft_catalog(
        &self,
        owner: &str,
        case: &str,
        allow_case: bool,
        register: bool,
        wechat: WechatIntent,
        draft: CatalogDraft,
    ) -> DriverResult<Vec<agent::ToolInfo>> {
        let h = self.history()?;
        let id = Uuid::parse_str(case).map_err(|_| err("model_thread_changed"))?;
        if owner.trim().is_empty() {
            return Err(err("sync_account_changed"));
        }
        if let Some(session) = draft.session.as_deref() {
            h.check_session_owner(session, Some(owner))?;
            h.case_session(case, session)?;
        }
        let scope = Scope {
            case_id: case.into(),
            provider: draft.provider,
            connection: draft.connection,
        };
        let (discovery, settings) = self.discover_draft(
            owner,
            &scope,
            &draft.model,
            &draft.question,
            draft.session.as_deref(),
            draft.plan_only,
        )?;
        let mut tools =
            agent::catalog_for(allow_case && !id.is_nil(), register, wechat, !id.is_nil());
        tools.extend(self.extensions.catalog(&discovery));
        let disabled = settings
            .as_ref()
            .map_or(&[][..], |s| s.effective.disabled.as_slice());
        for tool in &mut tools {
            tool.restrict(draft.plan_only, disabled);
        }
        Ok(tools)
    }

    /// The guide and skill dependency checks use the same installed definitions
    /// as the executor. A catalog lookup never opens a resource or grants access.
    pub fn interactive_catalog(
        &self,
        owner: &str,
        case: Option<&str>,
        allow_case: bool,
        register: bool,
        wechat: WechatIntent,
    ) -> DriverResult<Vec<agent::ToolInfo>> {
        let nil = Uuid::nil().to_string();
        let scope = case.unwrap_or(&nil);
        let mut tools =
            agent::catalog_for(allow_case && scope != nil, register, wechat, scope != nil);
        let discovery = self
            .extensions
            .discover(self.history()?, owner, scope, "")?;
        tools.extend(self.extensions.catalog(&discovery));
        Ok(tools)
    }

    pub fn catalog(&self) -> Vec<(&'static str, Capabilities)> {
        let mut v: Vec<_> = self
            .drivers
            .iter()
            .map(|(id, d)| (*id, d.capabilities()))
            .collect();
        v.sort_by_key(|(id, _)| *id);
        v
    }
    fn only_research_expert(&self) -> Option<&str> {
        let mut experts = self.drivers.values().filter(|d| {
            let c = d.capabilities();
            c.installed && c.research_expert.is_some()
        });
        let first = experts.next()?;
        experts.next().is_none().then(|| first.id())
    }
    pub async fn access(&self, id: &str) -> DriverResult<Access> {
        self.driver(id)?.access().await
    }
    pub async fn model_choices(
        &self,
        id: &str,
        connection: &str,
    ) -> DriverResult<Vec<ModelChoice>> {
        self.driver(id)?.choices(connection).await
    }
    pub async fn session_access(
        &self,
        case: &str,
        id: &str,
        connection: &str,
        session: &str,
    ) -> DriverResult<Access> {
        let scope = Scope {
            case_id: case.into(),
            provider: id.into(),
            connection: connection.into(),
        };
        let model = self
            .history()?
            .checkpoint(session, &scope)?
            .and_then(|t| t.model);
        self.driver(id)?.access_for(model.as_deref()).await
    }
    pub async fn connect(&self, id: &str) -> DriverResult<()> {
        self.driver(id)?.connect().await
    }
    pub async fn disconnect(&self, id: &str) -> DriverResult<()> {
        let driver = self.driver(id)?;
        {
            let mut s = self.lock()?;
            if s.calls.values().any(|a| a.uses(id)) || !s.changing.insert(id.to_owned()) {
                return Err(err("research_unavailable"));
            }
        }
        let change = Changing(self, id);
        driver.disconnect().await?;
        self.lock()?.threads.retain(|_, t| t.scope.provider != id);
        drop(change);
        Ok(())
    }
    fn lock(&self) -> DriverResult<std::sync::MutexGuard<'_, State>> {
        self.state.lock().map_err(|_| err("research_unavailable"))
    }
    pub fn cancel(&self, id: &str) -> DriverResult<bool> {
        Ok(self
            .lock()?
            .calls
            .get(id)
            .is_some_and(|a| a.cancel.send(true).is_ok()))
    }
    pub async fn reset(&self, case_id: &str, provider: &str, connection: &str) -> DriverResult<()> {
        let driver = self.driver(provider)?;
        let scope = Scope {
            case_id: case_id.into(),
            provider: provider.into(),
            connection: connection.into(),
        };
        {
            let mut s = self.lock()?;
            if s.calls.values().any(|a| a.uses(provider)) || !s.changing.insert(provider.to_owned())
            {
                return Err(err("research_unavailable"));
            }
        }
        let _change = Changing(self, provider);
        driver.reset().await?;
        self.lock()?.threads.retain(|_, t| t.scope != scope);
        Ok(())
    }
}
struct Running<'a>(&'a ModelChat, &'a str);
impl Drop for Running<'_> {
    fn drop(&mut self) {
        if let Ok(mut s) = self.0.state.lock() {
            s.calls.remove(self.1);
        }
    }
}
struct Changing<'a>(&'a ModelChat, &'a str);
impl Drop for Changing<'_> {
    fn drop(&mut self) {
        if let Ok(mut s) = self.0.state.lock() {
            s.changing.remove(self.1);
        }
    }
}
