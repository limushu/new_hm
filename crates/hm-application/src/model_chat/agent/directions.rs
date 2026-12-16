//! Prioritise user input at model boundaries, before proposed operations.
//! A request already accepted by a provider is collected under that same id.
//! Only the following exchange uses the new direction and a new request id.
use super::{Run, Step, TurnRunner};
use crate::model_chat::{
    controls::{self, Mode, Phase},
    err,
    history::storage,
    jobs::Job,
    Event, Finish, Outcome, Past, Question,
};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, TransactionBehavior};

pub(super) fn stopped() -> Outcome {
    Outcome {
        usage: None,
        state: Finish::Stopped,
        answer: String::new(),
        cursor: None,
        documents: vec![],
        interaction: None,
        suggestions: vec![],
    }
}
impl Job {
    pub(in crate::model_chat) fn can_steer(&self) -> bool {
        self.agent.as_ref().is_some_and(|r| {
            r.interactive.is_some()
                && !r.plan_only
                && r.delegation.is_none()
                && r.review.is_none()
                && !r.at_limit()
        })
    }
    pub(super) fn goal_paused(&self) -> bool {
        self.agent
            .as_ref()
            .and_then(|r| r.goal.as_ref())
            .is_some_and(|g| g.phase == Phase::Paused)
    }
}
impl Run {
    pub(super) fn continuing_objective(&self, original: &str) -> String {
        // Keep both ends of a long question, including final restrictions.
        let text = if original.chars().count() <= 4000 {
            original.to_string()
        } else {
            let head: String = original.chars().take(2400).collect();
            let tail: Vec<_> = original.chars().rev().take(1600).collect();
            format!(
                "{head}\n[中段见本轮最初问题]\n{}",
                tail.into_iter().rev().collect::<String>()
            )
        };
        let mut result = self.goal.as_ref().map(|g| g.guidance()).unwrap_or_default();
        result.push_str(&text);
        for direction in self.steps.iter().filter_map(|s| s.direction.as_deref()) {
            result.push_str("\n当轮用户补充（后续要求优先，未授予权限）\n");
            result.push_str(direction);
        }
        result
    }
}
impl TurnRunner<'_> {
    pub(super) fn respond_to_controls(
        &self,
        job: &mut Job,
        output: Option<&Outcome>,
    ) -> DriverResult<bool> {
        if !self.durable
            || !job.can_steer()
            || (output.is_none()
                && job
                    .agent
                    .as_ref()
                    .is_some_and(|r| r.request == job.view.request_id))
        {
            return Ok(false);
        }
        let owner = job
            .tool_owner
            .as_deref()
            .ok_or_else(|| err("sync_account_changed"))?;
        let view = &job.view;
        let mut db = self.chat.history()?.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let panel = controls::panel(&tx, &view.conversation_id, owner)?;
        let run = job
            .agent
            .as_mut()
            .ok_or_else(|| err("model_turn_pending"))?;
        let msgs = panel
            .messages
            .into_iter()
            .filter(|m| !m.held && m.mode == Mode::Steer && m.request == view.request_id)
            .collect::<Vec<_>>();
        let change = panel.goal.filter(|g| {
            run.goal.as_ref() != Some(g) && (run.goal.is_some() || g.phase == Phase::Active)
        });
        if msgs.is_empty() && change.is_none() {
            return Ok(run.goal.as_ref().is_some_and(|g| g.phase == Phase::Paused));
        }
        let start = run.steps.len();
        if let Some(goal) = change {
            let label = match goal.phase {
                Phase::Active => "已更新会话目标",
                Phase::Paused => "已暂停目标",
                Phase::Complete => "目标已结束",
            };
            run.steps.push(Step {
                label: label.into(),
                detail: goal.text.clone(),
                goal: Some(goal.clone()),
                ..Default::default()
            });
            run.goal = Some(goal);
        }
        for msg in &msgs {
            run.steps.push(Step {
                label: "已收到补充".into(),
                detail: msg.text.clone(),
                direction: Some(msg.text.clone()),
                ..Default::default()
            });
            if tx.execute("DELETE FROM assistant_inbox WHERE id=? AND revision=? AND session=? AND request=? AND owner=?",
                params![msg.id,msg.revision,view.conversation_id,view.request_id,owner]).map_err(storage)?!=1{
                return Err(err("agent_control_changed"))
            }
        }
        // Never widen a prepared location or auto-execute a proposed action
        // after a change of direction. Pending permissions remain separate.
        run.auto_local = false;
        if let Some(out) = output {
            run.past.push(Past {
                input: run.input.clone(),
                answer: out.answer.clone(),
            });
            run.cursor = out.cursor.clone();
            run.request = uuid::Uuid::new_v4().to_string();
            run.input=Question{question:format!("用户已调整当前任务。上次输出尚未执行，请按最新要求继续，已拒绝的权限仍然有效。\n{}",run.continuing_objective(&view.text)),files:vec![]};
        } else {
            // A previous step may have returned observations not yet sent.
            run.input.question.push_str("\n请以最新要求为准。\n");
            run.input
                .question
                .push_str(&run.continuing_objective(&view.text));
        }
        let steps = run.steps[start..].to_vec();
        job.checkpoint.clear();
        let data = serde_json::to_string(job).map_err(storage)?;
        if tx
            .execute(
                "UPDATE assistant_jobs SET data=? WHERE session_id=? AND request_id=?",
                params![data, view.conversation_id, view.request_id],
            )
            .map_err(storage)?
            != 1
        {
            return Err(err("agent_control_changed"));
        }
        tx.commit().map_err(storage)?;
        self.chat
            .lock()?
            .jobs
            .insert(view.conversation_id.clone(), job.clone());
        for step in steps {
            (self.events)(Event::Step(Box::new(step)))?;
        }
        (self.events)(Event::Submitted(view.conversation_id.clone()))?;
        Ok(true)
    }
}
