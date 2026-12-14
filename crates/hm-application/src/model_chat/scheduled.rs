use super::{
    agent::CaseReader, err, history::DisplayQuestion, HistoryMode, Input, ModelChat, Question,
    Reply, Sink,
};
use crate::automations::agent_tasks::Claim;
use hm_runtime::platform::DriverResult;

impl ModelChat {
    pub fn scheduled_providers(&self) -> Vec<&'static str> {
        self.catalog()
            .into_iter()
            .filter_map(|(id, cap)| {
                (cap.installed && cap.history == HistoryMode::Messages).then_some(id)
            })
            .collect()
    }

    pub async fn check_scheduled_connection(
        &self,
        provider: &str,
        connection: &str,
    ) -> DriverResult<()> {
        if !self.scheduled_providers().contains(&provider) {
            return Err(err("automation_model_unsupported"));
        }
        let access = self.access(provider).await?;
        if access.status != "ready" || access.connection.as_deref() != Some(connection) {
            return Err(err("model_connection_required"));
        }
        Ok(())
    }

    /// Scheduled and interactive turns share tool permissions, history and the provider connection.
    pub async fn run_scheduled(
        &self,
        claim: &Claim,
        reader: &dyn CaseReader,
        events: &Sink<'_>,
    ) -> DriverResult<Reply> {
        let spec = &claim.spec;
        // Profiles can change between creating a schedule and its wake-up.
        self.check_scheduled_connection(&spec.provider, &spec.connection)
            .await?;
        let request = Input {
            case_id: spec.case_id.to_string(),
            case_agent: !spec.case_id.is_nil(),
            provider: spec.provider.clone(),
            connection: spec.connection.clone(),
            request_id: claim.id.clone(),
            conversation_id: claim.session.clone(),
            input: Question {
                question: spec.prompt.clone(),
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
            collect_request_id: None,
            decision: None,
        };
        self.send_with_reader(request, events, Some(reader)).await
    }
}
