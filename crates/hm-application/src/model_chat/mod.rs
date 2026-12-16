//! Case- and connection-bound conversation lifecycle. Drivers own provider protocols and secrets.
pub(crate) mod actions;
pub mod agent;
pub mod attachments;
pub mod board;
pub mod case_tools;
pub mod compaction;
pub mod connectors;
pub mod context;
mod contracts;
pub mod controls;
mod digest_skill;
pub mod documents;
pub mod excerpt;
pub mod grants;
pub mod history;
mod jobs;
pub mod memory;
pub mod panels;
pub mod privacy;
pub mod profile;
mod relevance;
mod scheduled;
mod session;
pub use session::SessionAccess;
pub mod case_work;
pub mod history_search;
mod passage;
pub mod resources;
pub mod skills;
pub mod sources;
mod switching;
pub mod workspace;
pub use switching::SwitchModel;
pub(crate) mod task_runtime;
pub use jobs::PendingTurn;
pub mod originals;
pub mod providers;
#[cfg(test)]
mod tests;
pub use contracts::*;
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
    pub async fn send(&self, incoming: Input, events: &Sink<'_>) -> DriverResult<Reply> {
        self.send_with_reader(incoming, events, None).await
    }
    pub async fn send_with_reader(
        &self,
        incoming: Input,
        events: &Sink<'_>,
        reader: Option<&dyn agent::CaseReader>,
    ) -> DriverResult<Reply> {
        self.send_with_model(incoming, events, reader, None, false)
            .await
    }
    async fn send_with_model(
        &self,
        mut incoming: Input,
        events: &Sink<'_>,
        reader: Option<&dyn agent::CaseReader>,
        model: Option<&str>,
        isolated: bool,
    ) -> DriverResult<Reply> {
        let driver = self.driver(&incoming.provider)?;
        let cap = driver.capabilities();
        if isolated
            && (cap.history != HistoryMode::Messages
                || !cap.background_tasks
                || incoming.conversation_id.is_some())
        {
            return Err(err("automation_model_unsupported"));
        }
        validate(&incoming, cap)?;
        privacy::incoming(&incoming)?;
        let scope = Scope {
            case_id: incoming.case_id.clone(),
            provider: incoming.provider.clone(),
            connection: incoming.connection.clone(),
        };
        let existing_job =
            if incoming.conversation_id.is_some() || incoming.collect_request_id.is_some() {
                self.job(&scope, incoming.conversation_id.as_deref())?
            } else {
                None
            };
        if let Some(original) = &incoming.collect_request_id {
            let job = existing_job
                .as_ref()
                .filter(|j| &j.view.request_id == original)
                .ok_or_else(|| err("model_reply_unavailable"))?;
            if job.tool_owner.is_some() && job.tool_owner != incoming.tool_owner {
                return Err(err("sync_account_changed"));
            }
            if let Some(choice) = &incoming.decision {
                if !job.accepts_decision(choice) {
                    return Err(err("model_choice_changed"));
                }
            }
            incoming.conversation_id = Some(job.view.conversation_id.clone());
            incoming.input = job.input.clone();
            if incoming.display.is_some() {
                incoming.display = Some(job.display());
            }
        } else if existing_job.is_some() {
            return Err(err("model_turn_pending"));
        } else if incoming.decision.is_some() {
            return Err(err("model_choice_changed"));
        }
        if incoming.collect_request_id.is_some() && incoming.research_provider.is_some() {
            return Err(err("research_arguments_invalid"));
        }
        let instruction = incoming
            .display
            .as_ref()
            .map_or(incoming.input.question.as_str(), |d| d.question.as_str());
        let implied_expert = existing_job.is_none()
            && cap.research_expert.is_none()
            && (incoming.annotate_material.is_some() || incoming.edit_material.is_some())
            && agent::requests_research(instruction);
        let requested_expert = if implied_expert && incoming.research_provider.is_none() {
            Some(
                self.only_research_expert()
                    .ok_or_else(|| err("model_research_unavailable"))?,
            )
        } else {
            incoming.research_provider.as_deref()
        };
        let delegated = match requested_expert {
            Some(id) => {
                let expert = self.driver(id)?;
                let capabilities = expert.capabilities();
                if !capabilities.installed || capabilities.research_expert.is_none() {
                    return Err(err("model_research_unavailable"));
                }
                let access = expert.access().await?;
                let connection = access
                    .connection
                    .filter(|_| access.status == "ready")
                    .ok_or_else(|| err("model_research_connection"))?;
                Some(agent::ResearchConnection {
                    provider: id.to_owned(),
                    connection,
                })
            }
            None => None,
        };
        if incoming.edit_material.is_some() && incoming.annotate_material.is_some() {
            return Err(err("word_comment_target"));
        }
        let review = if existing_job.is_none() {
            incoming
                .edit_material
                .as_ref()
                .or(incoming.annotate_material.as_ref())
                .map(String::as_str)
                .map(|id| {
                    reader
                        .ok_or_else(|| err("agent_case_required"))?
                        .review_target(&incoming.case_id, id)
                })
                .transpose()?
        } else {
            None
        };
        let mut review_sections = None;
        let review = if let Some((file, body)) = review {
            if incoming
                .input
                .files
                .iter()
                .any(|f| f.id == file.id && f.digest != file.digest)
            {
                return Err(err("word_comment_changed"));
            }
            // A local write operation only shares the text needed by the model.
            if incoming.input.files.iter().any(|f| f.id != file.id) {
                return Err(err("word_edit_single_target"));
            }
            incoming.input.files.clear();
            let instruction = incoming.input.question.as_str();
            let (body, sections) = agent::ReviewSections::prepare(
                instruction,
                body,
                cap.history,
                incoming.edit_material.is_some(),
            )?;
            review_sections = sections;
            incoming.input.question =
                format!("{instruction}\n\n本机读取《{}》正文\n{body}", file.name);
            Some(file)
        } else {
            None
        };
        if incoming.interactive && incoming.tool_owner.as_deref().is_none_or(str::is_empty) {
            return Err(err("sync_account_changed"));
        }
        let agent_enabled = existing_job.as_ref().map_or(
            incoming.interactive
                || incoming.case_agent
                || incoming.workspace_read
                || incoming.wechat != WechatIntent::None
                || review.is_some()
                || requested_expert.is_some(),
            |j| j.agent.is_some(),
        );
        if agent_enabled && incoming.case_id != Uuid::nil().to_string() {
            reader
                .ok_or_else(|| err("agent_case_required"))?
                .check_case(&incoming.case_id)?;
        }
        let expert = delegated
            .as_ref()
            .or_else(|| existing_job.as_ref().and_then(|j| j.active_expert()))
            .map(|r| r.provider.clone());
        let (tx, rx) = watch::channel(false);
        let (id, mut thread) = {
            let mut s = self.lock()?;
            if s.dispatched.contains(&incoming.request_id) {
                return Err(err("model_request_repeated"));
            }
            if s.calls.len() >= 8
                || s.calls.contains_key(&incoming.request_id)
                || s.calls.values().any(|a| {
                    a.scope == scope
                        && ((!a.isolated && !isolated)
                            || incoming.conversation_id.as_ref() == Some(&a.session))
                })
                || s.changing.contains(&scope.provider)
                || (cap.history == HistoryMode::ProviderSession
                    && s.calls.values().any(|a| a.uses(&scope.provider)))
                || expert.as_ref().is_some_and(|id| {
                    s.changing.contains(id) || s.calls.values().any(|a| a.uses(id))
                })
            {
                return Err(err("research_unavailable"));
            }
            let existing = match &incoming.conversation_id {
                Some(id) => match s.threads.get(id) {
                    Some(t) => Some(t.clone()),
                    None if incoming.display.is_some() => self
                        .history
                        .as_ref()
                        .map(|db| db.checkpoint(id, &scope))
                        .transpose()?
                        .flatten(),
                    None => None,
                }
                .filter(|t| t.scope == scope)
                .ok_or_else(|| err("model_thread_changed"))?,
                None => Thread {
                    model: model.map(str::to_owned),
                    scope: scope.clone(),
                    cursor: None,
                    past: incoming.history.clone(),
                    trail: Default::default(),
                    earlier_turns: Some(0),
                    last_usage: None,
                    last_steps: vec![],
                    touched: 0,
                },
            };
            let id = incoming
                .conversation_id
                .clone()
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            s.calls.insert(
                incoming.request_id.clone(),
                Pending {
                    isolated,
                    session: id.clone(),
                    scope,
                    expert,
                    cancel: tx,
                },
            );
            (id, existing)
        };
        let _active = Running(self, &incoming.request_id);
        if let (Some(history), Some(session)) = (&self.history, incoming.conversation_id.as_deref())
        {
            history.check_session_owner(session, incoming.tool_owner.as_deref())?;
        }
        if model.is_some() && model != thread.model.as_deref() {
            return Err(err("model_thread_changed"));
        }
        let access = driver.access_for(thread.model.as_deref()).await?;
        if access.status != "ready" {
            return Err(err("model_connection_required"));
        }
        if access.connection.as_deref() != Some(&incoming.connection) {
            return Err(err("research_endpoint_expired"));
        }
        // Before any externally visible effect, reject a stale resume that
        // raced a commit or a cancellation while checking the connection.
        if let Some(current) = &existing_job {
            let latest = self
                .job(&thread.scope, Some(&id))?
                .filter(|j| j.view.request_id == current.view.request_id)
                .ok_or_else(|| err("model_reply_unavailable"))?;
            if latest.checkpoint != current.checkpoint
                || latest.view.interaction != current.view.interaction
                || latest.agent.as_ref().map(|r| &r.request)
                    != current.agent.as_ref().map(|r| &r.request)
            {
                return Err(err("model_choice_changed"));
            }
        }
        events(Event::Ready)?;
        if *rx.borrow() {
            return Ok(Reply {
                steps: vec![],
                state: Finish::Stopped,
                answer: String::new(),
                conversation_id: None,
                history_saved: None,
                documents: vec![],
                interaction: None,
                suggestions: vec![],
            });
        }
        // The attempt id is new even when collecting a prior request. Only
        // the original request id is used for provider recovery and receipts.
        let round =
            if let Some(history) = self.history.as_ref().filter(|_| incoming.display.is_some()) {
                history.claim_attempt(&incoming, &id)?
            } else {
                None
            };
        {
            let mut s = self.lock()?;
            if s.dispatched.len() >= 256 {
                s.dispatched.pop_front();
            }
            s.dispatched.push_back(incoming.request_id.clone());
        }
        let request = incoming
            .collect_request_id
            .as_ref()
            .unwrap_or(&incoming.request_id);
        // Scheduled and delegated work cannot inherit interactive note sharing.
        let query = incoming
            .display
            .as_ref()
            .map_or(incoming.input.question.as_str(), |d| &d.question);
        let notes = if existing_job.is_none()
            && incoming.case_agent
            && incoming.use_case_notes
            && review.is_none()
            && requested_expert.is_none()
            && incoming.case_id != Uuid::nil().to_string()
        {
            let owner = incoming
                .tool_owner
                .as_deref()
                .ok_or_else(|| err("sync_account_changed"))?;
            self.history()?
                .notes_snapshot(owner, &thread.scope, query)?
        } else {
            memory::Snapshot::default()
        };
        let destination = access
            .model
            .as_deref()
            .or(thread.model.as_deref())
            .unwrap_or_default();
        let (mut discovery, settings) = if incoming.interactive && existing_job.is_none() {
            let owner = incoming
                .tool_owner
                .as_deref()
                .ok_or_else(|| err("sync_account_changed"))?;
            self.discover_draft(
                owner,
                &thread.scope,
                destination,
                query,
                incoming.conversation_id.as_deref(),
                incoming.plan_only,
            )?
        } else {
            (Default::default(), None)
        };
        let mut selected_skill = match incoming.skill.as_ref() {
            Some(skill) if incoming.interactive && existing_job.is_none() => Some(
                self.history()?.selected_skill(
                    incoming
                        .tool_owner
                        .as_deref()
                        .ok_or_else(|| err("sync_account_changed"))?,
                    &thread.scope.case_id,
                    skill,
                    &discovery,
                    incoming.wechat,
                )?,
            ),
            Some(_) => return Err(err("agent_skill_unavailable")),
            None => None,
        };
        let local_guide = attachments::guide(&incoming.local_files, incoming.case_agent)?;
        if !incoming.local_files.is_empty() {
            if !incoming.interactive
                || existing_job.is_some()
                || requested_expert.is_some()
                || review.is_some()
                || incoming.case_id == Uuid::nil().to_string()
                || incoming.local_files.len() + incoming.input.files.len() > 8
            {
                return Err(err("research_attachment_invalid"));
            }
            let source = reader.ok_or_else(|| err("agent_case_required"))?;
            for file in &incoming.local_files {
                if incoming.input.files.iter().any(|f| f.id == file.id) {
                    return Err(err("research_attachment_invalid"));
                }
                source.verify_reference(&incoming.case_id, file)?;
            }
        }
        let ordinary = existing_job.is_none() && review.is_none() && requested_expert.is_none();
        let status = match (
            ordinary && incoming.interactive && !incoming.plan_only,
            incoming.tool_owner.as_deref(),
            incoming.conversation_id.as_deref(),
        ) {
            (true, Some(owner), Some(session)) => {
                self.history()?
                    .action_status(owner, &thread.scope, session)?
            }
            _ => String::new(),
        };
        if let Some(resources::Intent::Browse {
            base,
            query: filter,
        }) = selected_skill
            .as_mut()
            .and_then(|(_, s)| s.resource.as_mut())
        {
            discovery.retain_handles(resources::method_handles(base))?;
            *filter = self.resource_filter(
                incoming
                    .tool_owner
                    .as_deref()
                    .ok_or_else(|| err("sync_account_changed"))?,
                &thread.scope.case_id,
                base,
                query,
            )?;
        }
        let instructions = ordinary.then(|| {
            if incoming.plan_only {
                return context::Instructions::new(String::new(), String::new())
                    .with_transfer(Some(&thread), cap.history);
            }
            agent::capabilities::Scope::new(
                incoming.case_agent,
                incoming.workspace_read,
                incoming.wechat,
            )
            .directory(
                &self.device_features,
                &discovery,
                incoming
                    .interactive
                    .then(|| thread.scope.case_id != Uuid::nil().to_string()),
            )
            .with_status(status)
            .with_transfer(Some(&thread), cap.history)
        });
        let goal = if ordinary && incoming.interactive && !incoming.plan_only {
            let owner = incoming
                .tool_owner
                .as_deref()
                .ok_or_else(|| err("sync_account_changed"))?;
            let existing = if let Some(goal) = round {
                Some(goal)
            } else if incoming.conversation_id.is_some() {
                self.history()?.current_goal(&id, owner)?
            } else {
                None
            };
            if let Some(text) = incoming.goal.as_deref() {
                if existing.is_some()
                    || incoming.display.as_ref().is_none_or(|d| d.question != text)
                {
                    return Err(err("agent_control_changed"));
                }
                Some(controls::Goal::initial(text)?)
            } else {
                existing.filter(|g| g.phase == controls::Phase::Active)
            }
        } else if incoming.goal.is_some() {
            return Err(err("agent_control_invalid"));
        } else {
            None
        };
        let mut job = existing_job.unwrap_or_else(|| jobs::Job {
            contexts: vec![],
            notes,
            continuation_guidance: false,
            projection: Default::default(),
            guidance: String::new(),
            guide: Default::default(),
            include_notes: None,
            tool_owner: incoming.tool_owner.clone(),
            agent: agent_enabled.then(|| {
                let instruction = incoming
                    .display
                    .as_ref()
                    .map_or(incoming.input.question.as_str(), |d| &d.question);
                let mut run = agent::Run::start(
                    request,
                    thread.cursor.clone(),
                    &incoming.input,
                    review,
                    incoming.edit_material.is_some(),
                    incoming.research_first || requested_expert.is_some(),
                    instruction,
                );
                run.allow_case_reads = incoming.case_agent;
                if incoming.interactive {
                    run.enable_interactive(&incoming.input, discovery, destination);
                    if let Some(settings) = settings {
                        run.steps.push(settings.step());
                        run.settings = Some(settings);
                    }
                    if let Some(goal) = goal {
                        run.input.question.insert_str(0, &goal.round_guide(request));
                        run.input.question.insert_str(0, &goal.guidance());
                        run.goal = Some(goal);
                    }
                    run.auto_local = incoming.auto_local
                        && ordinary
                        && !incoming.plan_only
                        && incoming.skill.is_none()
                        && incoming.local_files.is_empty()
                        && incoming.input.files.is_empty();
                }
                if incoming.plan_only {
                    run.plan_only = true;
                    run.input.question.insert_str(0, agent::progress::PREVIEW);
                    return run;
                }
                run.review_sections = review_sections;
                if let Some(route) = delegated {
                    run.delegate(route, &incoming.input);
                }
                run.enable_tools(incoming.workspace_read, incoming.wechat, &incoming.input);
                run.select_references(&incoming.local_files, &local_guide);
                if let Some((prefix, receipt)) = selected_skill {
                    run.mark_skill_selected();
                    run.input.question.insert_str(0, &prefix);
                    run.steps.push(receipt);
                }
                run
            }),
            view: PendingTurn {
                plan: None,
                request_id: request.clone(),
                conversation_id: id.clone(),
                text: incoming
                    .display
                    .as_ref()
                    .map_or(&incoming.input.question, |v| &v.question)
                    .clone(),
                labels: incoming
                    .display
                    .as_ref()
                    .map(|v| v.refs.clone())
                    .unwrap_or_default(),
                interaction: None,
                choices: vec![],
            },
            scope: thread.scope.clone(),
            input: incoming.input.clone(),
            checkpoint: String::new(),
        });
        let measurements = self.history.as_ref().filter(|_| incoming.display.is_some());
        let trace = history::activity::Recorder::begin(measurements, &job);
        let runner = agent::TurnRunner {
            trace: &trace,
            model: destination,
            chat: self,
            driver,
            thread: &thread,
            durable: incoming.display.is_some(),
            events,
            reader,
        };
        let result = runner
            .drive(&mut job, incoming.decision.as_ref(), rx, instructions)
            .await;
        trace.finish(incoming.collect_request_id.is_some(), &result);
        // Local measurement failure cannot change or replay a received response.
        let store_measurements = |job: &jobs::Job| {
            if let Some(history) = measurements {
                let _ = trace.persist(history, job);
            }
        };
        if !matches!(&result,Ok(o) if matches!(o.state,Finish::Complete|Finish::Length)) {
            store_measurements(&job);
        }
        let mut out = match result {
            Ok(o) => o,
            Err(e) => {
                if !cap.collect_reply
                    && cap.history == HistoryMode::Messages
                    && incoming.display.is_some()
                {
                    self.forget_stopped_stream(&job)?;
                }
                if matches!(
                    e.code.as_str(),
                    "model_delivery_absent"
                        | "model_turn_ended"
                        | "model_quota_exhausted"
                        | "agent_lease_changed"
                        | "agent_round_changed"
                ) || ((cap.collect_reply || job.active_expert().is_some())
                    && e.code == "model_action_required")
                {
                    self.finish_job(&id, request)?;
                }
                if cap.history == HistoryMode::ProviderSession && !cap.collect_reply {
                    self.lock()?.threads.remove(&id);
                }
                return Err(e);
            }
        };
        if out.state == Finish::Stopped {
            if !cap.collect_reply
                && cap.history == HistoryMode::Messages
                && incoming.display.is_some()
            {
                self.forget_stopped_stream(&job)?;
            }
            if cap.history == HistoryMode::ProviderSession && !cap.collect_reply {
                self.lock()?.threads.remove(&id);
            }
            return Ok(Reply {
                steps: vec![],
                state: Finish::Stopped,
                answer: out.answer,
                conversation_id: None,
                history_saved: None,
                documents: vec![],
                interaction: None,
                suggestions: vec![],
            });
        }
        if out.state == Finish::Waiting {
            job.checkpoint = out.cursor.ok_or_else(|| err("research_protocol_invalid"))?;
            let interaction = out
                .interaction
                .ok_or_else(|| err("research_protocol_invalid"))?;
            job.view.interaction = Some(interaction.clone());
            self.record_job(&thread, &job, incoming.display.is_some())?;
            return Ok(Reply {
                steps: job
                    .agent
                    .as_ref()
                    .map(|r| r.steps.clone())
                    .unwrap_or_default(),
                state: Finish::Waiting,
                answer: String::new(),
                conversation_id: Some(id),
                history_saved: None,
                interaction: Some(interaction),
                suggestions: vec![],
                documents: vec![],
            });
        }
        if out.answer.trim().is_empty()
            || out.answer.len() > 512 * 1024
            || (cap.history == HistoryMode::ProviderSession
                && out.cursor.as_deref().is_none_or(str::is_empty))
        {
            return Err(err("research_protocol_invalid"));
        }
        let round_commit = controls::RoundCommit::prepare(&mut job, &mut out)?;
        let documents = documents::names(out.documents);
        let report = job.agent.as_ref().and_then(|r| r.research.as_ref());
        let output_cursor = report
            .and_then(|r| r.cursor.clone())
            .or_else(|| out.cursor.clone());
        let output_origin = report.and_then(|r| r.origin.clone());
        let submitted = report.map(|r| r.submitted.clone()).unwrap_or_else(|| {
            job.primary_input(job.contexts.last().is_some_and(|step| step.notes.bytes > 0))
                .into_owned()
                .question
        });
        if cap.history == HistoryMode::Messages {
            // Preserve the user's answers in the same model's history. The
            // displayed question and cross-service handoff remain unchanged.
            if let Some(run) = &job.agent {
                run.append_answers(&mut incoming.input.question);
            }
        }
        let (mut steps, retained) = job
            .agent
            .take()
            .map(|r| (r.steps, r.retained))
            .unwrap_or_default();
        steps.extend(job.view.choices.iter().map(|choice| agent::Step {
            label: "已选研究方向".into(),
            detail: format!("{} · {}", choice.prompt, choice.selected.join("、")),
            ..Default::default()
        }));
        if cap.history == HistoryMode::ProviderSession {
            thread.past.clear();
        }
        thread.cursor = out.cursor;
        thread.last_usage = out.usage;
        thread.last_steps = std::mem::take(&mut job.contexts);
        // Local steps can include paths, previews and drafts that were never sent.
        // Keep only the original submitted input and the response in model history.
        if cap.history == HistoryMode::Messages {
            thread.past.push(Past {
                input: incoming.input,
                answer: out.answer.clone(),
            });
            thread.record_brief(&steps);
            if thread.past.len() > context::HISTORY_TURNS {
                let removed = thread.past.len() - context::HISTORY_TURNS;
                thread.earlier_turns =
                    Some(thread.earlier_turns.unwrap_or(0).saturating_add(removed));
                thread.past.drain(..removed);
            }
        }
        let mut s = self.lock()?;
        s.tick += 1;
        thread.touched = s.tick;
        if s.threads.len() >= 64 && !s.threads.contains_key(&id) {
            if let Some(old) = s
                .threads
                .iter()
                .filter(|(_, t)| !s.calls.values().any(|p| p.scope == t.scope))
                .min_by_key(|(_, t)| t.touched)
                .map(|(k, _)| k.clone())
            {
                s.threads.remove(&old);
            }
        }
        let history_saved = incoming.display.as_ref().map(|display| {
            self.history()
                .and_then(|db| {
                    db.append(
                        &id,
                        &thread,
                        history::CompletedTurn {
                            retained: &retained,
                            round_commit,
                            request,
                            display,
                            answer: &out.answer,
                            state: out.state,
                            submitted: &submitted,
                            output_cursor: output_cursor.as_deref(),
                            output_origin: output_origin.as_ref(),
                            documents: &documents,
                            suggestions: &out.suggestions,
                            steps: &steps,
                        },
                    )
                })
                .is_ok()
        });
        s.threads.insert(id.clone(), thread);
        if history_saved != Some(false) {
            s.jobs.remove(&id);
        }
        drop(s);
        store_measurements(&job);
        Ok(Reply {
            steps,
            state: out.state,
            answer: out.answer,
            conversation_id: Some(id),
            history_saved,
            documents,
            interaction: None,
            suggestions: out.suggestions,
        })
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
fn validate(input: &Input, cap: Capabilities) -> DriverResult<()> {
    if input.plan_only
        && (!input.interactive
            || input.display.is_none()
            || input.collect_request_id.is_some()
            || input.annotate_material.is_some()
            || input.edit_material.is_some()
            || input.research_provider.is_some()
            || input.research_first
            || input.case_agent
            || input.workspace_read
            || input.wechat != WechatIntent::None
            || input.skill.is_some()
            || !input.local_files.is_empty()
            || !input.input.files.is_empty()
            || input.display.as_ref().is_some_and(|d| {
                !d.refs.is_empty() || d.question.trim() != input.input.question.trim()
            }))
    {
        return Err(err("agent_plan_conflict"));
    }
    if let Some(display) = &input.display {
        if display.question.trim().is_empty()
            || display.refs.len() > 8
            || display.refs.iter().any(|s| s.len() > 2048)
        {
            return Err(err("research_arguments_invalid"));
        }
        if display.question.len() > context::API_TEXT_BYTES {
            return Err(err("model_context_too_long"));
        }
    }
    if !cap.installed {
        return Err(err("model_driver_unavailable"));
    }
    if let Some(original) = &input.collect_request_id {
        if Uuid::parse_str(original).is_err()
            || original == &input.request_id
            || !input.history.is_empty()
            || !input.input.files.is_empty()
        {
            return Err(err("model_reply_unavailable"));
        }
    }
    if Uuid::parse_str(&input.request_id).is_err()
        || Uuid::parse_str(&input.case_id).is_err()
        || input.connection.is_empty()
        || input.connection.len() > 160
        || input.input.question.trim().is_empty()
        || input.history.len() > context::HISTORY_TURNS
        || ((input.conversation_id.is_some() || cap.history == HistoryMode::ProviderSession)
            && !input.history.is_empty())
    {
        return Err(err("research_arguments_invalid"));
    }
    if input.input.question.len() > context::API_TEXT_BYTES {
        return Err(err("model_context_too_long"));
    }
    if input
        .history
        .iter()
        .map(|t| t.input.question.len() + t.answer.len())
        .sum::<usize>()
        > context::API_TEXT_BYTES
    {
        return Err(err("research_arguments_invalid"));
    }
    for turn in input
        .history
        .iter()
        .map(|t| &t.input)
        .chain(std::iter::once(&input.input))
    {
        if turn.files.len() > 8
            || (!cap.text_files && !turn.files.is_empty())
            || (!cap.originals && turn.files.iter().any(|f| f.mime != "text/plain"))
        {
            return Err(err("research_attachment_format"));
        }
    }
    Ok(())
}
