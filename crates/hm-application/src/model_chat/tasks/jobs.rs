use crate::model_chat::{
    err, history::DisplayQuestion, Interaction, ModelChat, Question, Scope, Thread,
};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingTurn {
    /// Computed from the last durable step only when returning a pending job.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<crate::model_chat::agent::progress::WorkPlan>,
    pub request_id: String,
    pub conversation_id: String,
    pub text: String,
    pub labels: Vec<String>,
    pub interaction: Option<Interaction>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<ChoiceReceipt>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ChoiceReceipt {
    pub id: String,
    pub prompt: String,
    pub selected: Vec<String>,
}

// Only the presentation data above is available to the renderer. An adapter's
// checkpoint and the exact approved input stay in the device's history store.
#[derive(Clone, Serialize, Deserialize)]
pub(in crate::model_chat) struct Job {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub contexts: Vec<crate::model_chat::context::StepContext>,
    /// Persist the exact guidance used on submission. Old receipts are never
    /// retrofitted with a newer directory when resuming a provider session.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub guidance: String,
    #[serde(default)]
    pub guide: crate::model_chat::context::Selection,
    #[serde(default)]
    pub include_notes: Option<bool>,
    #[serde(default)]
    pub continuation_guidance: bool,
    #[serde(default)]
    pub projection: crate::model_chat::compaction::Projection,
    #[serde(default)]
    pub notes: crate::model_chat::memory::Snapshot,
    #[serde(default)]
    pub tool_owner: Option<String>,
    #[serde(default)]
    pub agent: Option<crate::model_chat::agent::Run>,
    pub view: PendingTurn,
    pub scope: Scope,
    pub input: Question,
    pub checkpoint: String,
}

// A local dispatch marker for a non-resumable stream is not a provider
// receipt. Startup must never send such an exchange a second time.
pub(in crate::model_chat) const LIVE_STREAM: &str = "local/streaming-without-replay/v1";
impl Job {
    fn into_view(mut self) -> PendingTurn {
        self.view.plan = self
            .agent
            .as_ref()
            .and_then(|run| run.latest_plan())
            .cloned();
        self.view
    }
}

impl ModelChat {
    /// Bind new case turns to this workspace, including selected-only turns that
    /// may later become a note source. A suspended turn keeps its original scope.
    pub fn prepare_interactive(&self, input: &mut crate::model_chat::Input) -> DriverResult<bool> {
        input.interactive = input.display.is_some()
            && input.collect_request_id.is_none()
            && input.annotate_material.is_none()
            && input.edit_material.is_none()
            && input.research_provider.is_none();
        if input.collect_request_id.is_some() {
            input.use_case_notes = false;
            return Ok(true);
        }
        let case_bound = input.case_id != uuid::Uuid::nil().to_string();
        input.use_case_notes = case_bound && input.case_agent;
        Ok(input.display.is_some()
            || input.conversation_id.is_some()
            || case_bound
            || input.annotate_material.is_some()
            || input.edit_material.is_some()
            || input.wechat == crate::model_chat::WechatIntent::Draft
            || input.workspace_read)
    }

    /// Adopt only the immediate successor of a verified local checkpoint.
    /// This is a read-only recovery for sessions created by older releases.
    pub async fn recover_next(
        &self,
        case: &str,
        provider: &str,
        connection: &str,
        id: &str,
        owner: &str,
    ) -> DriverResult<Option<PendingTurn>> {
        let scope = Scope {
            case_id: case.into(),
            provider: provider.into(),
            connection: connection.into(),
        };
        let request = uuid::Uuid::new_v4().to_string();
        {
            let mut state = self.lock()?;
            if state
                .calls
                .values()
                .any(|p| p.scope == scope || p.expert.as_deref() == Some(provider))
                || state.changing.contains(provider)
            {
                return Err(err("research_unavailable"));
            }
            let (cancel, _) = tokio::sync::watch::channel(false);
            state.calls.insert(
                request.clone(),
                crate::model_chat::Pending {
                    isolated: false,
                    session: id.into(),
                    scope: scope.clone(),
                    expert: None,
                    cancel,
                },
            );
        }
        let _active = crate::model_chat::Running(self, &request);
        self.history()?.check_session_owner(id, Some(owner))?;
        if let Some(job) = self.job(&scope, Some(id))? {
            if job.tool_owner.as_deref().is_some_and(|v| v != owner) {
                return Err(err("sync_account_changed"));
            }
            return Ok(Some(job.into_view()));
        }
        let driver = self.driver(provider)?;
        let access = driver.access().await?;
        if access.status != "ready" || access.connection.as_deref() != Some(connection) {
            return Err(err("model_connection_required"));
        }
        let thread = self
            .history()?
            .checkpoint(id, &scope)?
            .ok_or_else(|| err("model_thread_changed"))?;
        let Some(cursor) = thread.cursor.as_deref() else {
            return Ok(None);
        };
        let Some((input, checkpoint)) = driver.next(case, cursor, &request).await? else {
            return Ok(None);
        };
        let job = Job {
            contexts: vec![],
            notes: Default::default(),
            guidance: String::new(),
            guide: Default::default(),
            include_notes: None,
            continuation_guidance: false,
            projection: Default::default(),
            tool_owner: Some(owner.to_owned()),
            agent: None,
            view: PendingTurn {
                plan: None,
                request_id: request.clone(),
                conversation_id: id.into(),
                text: input.question.clone(),
                labels: vec![],
                interaction: None,
                choices: vec![],
            },
            scope,
            input,
            checkpoint,
        };
        self.record_job(&thread, &job, true)?;
        Ok(Some(job.into_view()))
    }
    pub(in crate::model_chat) fn job(
        &self,
        scope: &Scope,
        session: Option<&str>,
    ) -> DriverResult<Option<Job>> {
        self.find_job(scope, session, None)
    }

    fn find_job(
        &self,
        scope: &Scope,
        session: Option<&str>,
        discover_for: Option<&str>,
    ) -> DriverResult<Option<Job>> {
        if let Some(history) = &self.history {
            let db = history.open()?;
            let json: Option<String> = db.query_row(
                "SELECT j.data FROM assistant_jobs j JOIN sessions s ON s.id=j.session_id
                 WHERE s.case_id=?1 AND s.provider=?2 AND s.connection=?3 AND (?4 IS NULL OR s.id=?4)
                 AND (?5 IS NULL OR NOT EXISTS(SELECT 1 FROM conversation_owners a WHERE a.session_id=s.id AND a.owner IS NOT ?5))
                 ORDER BY s.updated DESC, s.rowid DESC LIMIT 1",
                params![scope.case_id, scope.provider, scope.connection, session, discover_for], |r| r.get(0),
            ).optional().map_err(|_| err("model_history_unavailable"))?;
            if let Some(json) = json {
                let mut job: Job =
                    serde_json::from_str(&json).map_err(|_| err("model_history_unavailable"))?;
                if let Some(form) = job
                    .view
                    .interaction
                    .as_ref()
                    .filter(|form| form.permission.is_none() && !form.clarification)
                {
                    if self
                        .driver(job.active_expert().map_or(&scope.provider, |r| &r.provider))?
                        .committed_choice(&job.checkpoint)
                        .as_deref()
                        == Some(form.id.as_str())
                    {
                        job.view.interaction = None;
                    }
                }
                return Ok(Some(job));
            }
        }
        Ok(self
            .lock()?
            .jobs
            .values()
            .find(|job| {
                &job.scope == scope
                    && session.is_none_or(|id| id == job.view.conversation_id)
                    && discover_for.is_none_or(|actor| {
                        job.tool_owner
                            .as_deref()
                            .is_none_or(|expected| expected == actor)
                    })
            })
            .cloned())
    }

    /// A staged result may contain material not yet shared, so validate
    /// the signed-in owner before it reaches any renderer, even on recovery.
    pub fn pending_for_owner(
        &self,
        case: String,
        provider: String,
        connection: String,
        session: Option<&str>,
        owner: impl FnOnce() -> DriverResult<String>,
    ) -> DriverResult<Option<PendingTurn>> {
        let actor = owner()?;
        let Some(job) = self.find_job(
            &Scope {
                case_id: case,
                provider,
                connection,
            },
            session,
            session.is_none().then_some(actor.as_str()),
        )?
        else {
            return Ok(None);
        };
        if let Some(history) = &self.history {
            history.check_session_owner(&job.view.conversation_id, Some(&actor))?;
        }
        if let Some(expected) = job.tool_owner.as_deref() {
            if expected != actor {
                return Err(err("sync_account_changed"));
            }
        }
        Ok(Some(job.into_view()))
    }

    pub(in crate::model_chat) fn record_job(
        &self,
        thread: &Thread,
        job: &Job,
        durable: bool,
    ) -> DriverResult<()> {
        if let Some(history) = self.history.as_ref().filter(|_| durable) {
            let fail = |_| err("model_history_unavailable");
            let mut db = history.open()?;
            let tx = db.transaction().map_err(fail)?;
            let view = &job.view;
            let title = view
                .text
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(60)
                .collect::<String>();
            let now = chrono::Utc::now().timestamp_millis();
            tx.execute(
                "INSERT INTO sessions(id,case_id,provider,connection,title,updated,checkpoint)
                VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated",
                params![
                    view.conversation_id,
                    job.scope.case_id,
                    job.scope.provider,
                    job.scope.connection,
                    title,
                    now,
                    serde_json::to_string(thread).map_err(|_| err("model_history_unavailable"))?
                ],
            )
            .map_err(fail)?;
            let count=tx.execute("INSERT INTO assistant_jobs(session_id,request_id,data) VALUES(?,?,?)
                ON CONFLICT(session_id) DO UPDATE SET data=excluded.data WHERE assistant_jobs.request_id=excluded.request_id",
                params![view.conversation_id,view.request_id,serde_json::to_string(job).map_err(|_| err("model_history_unavailable"))?]).map_err(fail)?;
            if count != 1 {
                return Err(err("model_turn_pending"));
            }
            crate::model_chat::controls::checkpoint(&tx, job)?;
            tx.commit().map_err(fail)?;
        }
        let mut state = self.lock()?;
        state
            .threads
            .insert(job.view.conversation_id.clone(), thread.clone());
        state
            .jobs
            .insert(job.view.conversation_id.clone(), job.clone());
        Ok(())
    }

    pub(in crate::model_chat) fn forget_stopped_stream(&self, job: &Job) -> DriverResult<()> {
        if let Some(pending) = self.job(&job.scope, Some(&job.view.conversation_id))? {
            if pending.view.request_id == job.view.request_id && pending.checkpoint == LIVE_STREAM {
                self.finish_job(&job.view.conversation_id, &job.view.request_id)?;
            }
        }
        Ok(())
    }

    pub(in crate::model_chat) fn finish_job(&self, id: &str, request: &str) -> DriverResult<()> {
        if let Some(history) = &self.history {
            let mut db = history.open()?;
            let fail = |_| err("model_history_unavailable");
            let tx = db.transaction().map_err(fail)?;
            let removed = tx
                .execute(
                    "DELETE FROM assistant_jobs WHERE session_id=? AND request_id=?",
                    params![id, request],
                )
                .map_err(fail)?;
            if removed == 1 {
                tx.execute("DELETE FROM sessions WHERE id=?1 AND NOT EXISTS(SELECT 1 FROM turns WHERE session_id=?1) AND NOT EXISTS(SELECT 1 FROM assistant_jobs WHERE session_id=?1) AND NOT EXISTS(SELECT 1 FROM conversation_owners WHERE session_id=?1)",[id]).map_err(fail)?;
            }
            tx.commit().map_err(fail)?;
        }
        self.lock()?.jobs.remove(id);
        Ok(())
    }
}
impl Job {
    pub(in crate::model_chat) fn primary_input(
        &self,
        include_notes: bool,
    ) -> std::borrow::Cow<'_, Question> {
        let mut input = self.guided_question();
        if let Some(settings) = self.active_settings() {
            input.to_mut().question.insert_str(0, &settings.prefix);
        }
        if include_notes {
            input.to_mut().question.insert_str(0, &self.notes.prefix);
        }
        if !self.projection.text.is_empty() {
            input.to_mut().question.insert_str(0, &self.projection.text);
        }
        input
    }
    fn guided_question(&self) -> std::borrow::Cow<'_, Question> {
        use std::borrow::Cow;
        let input = self.agent.as_ref().map_or(&self.input, |r| &r.input);
        if self.guidance.is_empty()
            || (!self.continuation_guidance
                && self
                    .agent
                    .as_ref()
                    .is_some_and(|r| r.request != self.view.request_id))
        {
            return Cow::Borrowed(input);
        }
        Cow::Owned(Question {
            question: format!("{}{}", self.guidance, input.question),
            files: input.files.clone(),
        })
    }

    pub(in crate::model_chat) fn active_expert(
        &self,
    ) -> Option<&crate::model_chat::agent::ResearchConnection> {
        self.agent.as_ref()?.active_delegation().map(|d| &d.route)
    }
    pub fn display(&self) -> DisplayQuestion {
        DisplayQuestion {
            question: self.view.text.clone(),
            refs: self.view.labels.clone(),
        }
    }
}
