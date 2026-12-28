use crate::automations::agent_tasks::{Claim, Definition};
use crate::model_chat::{
    agent::CaseReader, err, history::DisplayQuestion, Input, ModelChat, Question, Reply, Sink,
};
use hm_runtime::platform::DriverResult;

impl ModelChat {
    pub fn scheduled_providers(&self) -> Vec<&'static str> {
        self.catalog()
            .into_iter()
            .filter_map(|(id, cap)| (cap.installed && cap.background_tasks).then_some(id))
            .collect()
    }

    pub async fn validate_scheduled_task(
        &self,
        spec: &Definition,
        reader: &dyn CaseReader,
    ) -> DriverResult<()> {
        if !spec.case_id.is_nil() {
            reader.check_case(&spec.case_id.to_string())?;
        }
        self.check_scheduled_connection(&spec.provider, &spec.connection, spec.model.as_deref())
            .await
    }

    async fn check_scheduled_connection(
        &self,
        provider: &str,
        connection: &str,
        model: Option<&str>,
    ) -> DriverResult<()> {
        let driver = self.driver(provider)?;
        let caps = driver.capabilities();
        if !caps.installed || !caps.background_tasks {
            return Err(err("automation_model_unsupported"));
        }
        let access = driver.scheduled_access(model).await?;
        if access.status != "ready" || access.connection.as_deref() != Some(connection) {
            return Err(err("model_connection_required"));
        }
        Ok(())
    }

    /// Scheduled and interactive turns share tool permissions, history and the provider connection.
    pub async fn run_scheduled(
        &self,
        claim: &Claim,
        owner: &str,
        reader: &dyn CaseReader,
        events: &Sink<'_>,
    ) -> DriverResult<Reply> {
        let spec = &claim.spec;
        // Profiles can change between creating a schedule and its wake-up.
        self.check_scheduled_connection(&spec.provider, &spec.connection, spec.model.as_deref())
            .await?;
        let mut conversation_id = claim.session.clone();
        if let (Some(session), Some(history)) = (&conversation_id, &self.history) {
            if history.route_changed(
                session,
                &spec.case_id.to_string(),
                &spec.provider,
                &spec.connection,
            )? {
                conversation_id = None;
            }
        }
        let request = Input {
            local_files: vec![],
            skill: None,
            interactive: false,
            auto_local: false,
            plan_only: false,
            tool_owner: Some(owner.to_owned()),
            workspace_read: spec.workspace_read,
            wechat: crate::model_chat::WechatIntent::None,
            case_id: spec.case_id.to_string(),
            use_case_notes: false,
            case_agent: !spec.case_id.is_nil(),
            provider: spec.provider.clone(),
            connection: spec.connection.clone(),
            request_id: claim.id.clone(),
            conversation_id,
            input: Question {
                question: if spec.wechat_binding.is_some() {
                    format!("本任务已授权将最终答复发送到本人微信。请生成可直接发送的正文，由案笺办理投递。\n{}",spec.prompt)
                } else {
                    spec.prompt.clone()
                },
                files: vec![],
            },
            display: Some(DisplayQuestion {
                question: spec.prompt.clone(),
                refs: vec![],
            }),
            history: vec![],
            research_provider: None,
            research_first: false,
            annotate_material: None,
            edit_material: None,
            queue_revision: None,
            goal: None,
            collect_request_id: None,
            decision: None,
        };
        self.send_with_model(request, events, Some(reader), spec.model.as_deref(), false)
            .await
    }
}
