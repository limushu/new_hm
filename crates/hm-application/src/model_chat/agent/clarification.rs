//! Locally mediated questions. The provider only supplies a prompt and choices.
//! An answer is data for the same run; it never mints or extends a grant.
use super::{
    extensions::{Capability, Context, Offer, Proposal},
    Observation, Run, Step, Tool,
};
use crate::model_chat::{
    actions::{Effect, Policy},
    err,
    jobs::Job,
    Decision, Finish, Interaction, Outcome,
};
use hm_runtime::platform::DriverResult;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use uuid::Uuid;

pub(in crate::model_chat) struct AskUser;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(in crate::model_chat) struct QuestionSpec {
    prompt: String,
    #[serde(default)]
    options: Vec<String>,
    #[serde(default)]
    multiple: bool,
}

impl QuestionSpec {
    pub(super) fn answered(&self, calls: &[Tool], capability: &str) -> bool {
        calls.iter().any(|call| matches!(call,
            Tool::Extension { name, input } if name == capability &&
                input.get("prompt").and_then(Value::as_str).is_some_and(|s| s.trim() == self.prompt)
        ))
    }
}

fn bounded(s: &str, limit: usize) -> bool {
    !s.trim().is_empty()
        && !s
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
        && s.chars().count() <= limit
}

impl Capability for AskUser {
    fn policy(&self) -> Policy {
        Policy::v1("user.ask", Effect::Ask)
    }
    fn title(&self) -> &'static str {
        "澄清任务与补充事实"
    }
    fn offer(&self, _: &Context<'_>) -> DriverResult<Option<Offer>> {
        Ok(Some(Offer {
            guidance: r#"仅当关键事实缺失或需要用户选择方向时，可输出 {"tool":"extension","name":"user.ask","input":{"prompt":"需要澄清的问题","options":["方向一","方向二"],"multiple":true}}。最多8项，可省略选项直接请用户补充。不得用来索要密码、验证码或代替权限申请与确认。不重复提问。"#.into(),
            ..Default::default()
        }))
    }
    fn propose(&self, input: &Value, _: &Offer) -> DriverResult<Proposal> {
        let invalid = || err("research_protocol_invalid");
        let mut q: QuestionSpec = serde_json::from_value(input.clone()).map_err(|_| invalid())?;
        let mut seen = HashSet::new();
        if !bounded(&q.prompt, 400)
            || q.options.len() > 8
            || q.options
                .iter()
                .any(|s| !bounded(s, 160) || !seen.insert(s.trim()))
        {
            return Err(invalid());
        }
        q.prompt = q.prompt.trim().to_owned();
        q.options = q.options.into_iter().map(|s| s.trim().to_owned()).collect();
        q.multiple &= q.options.len() > 1;
        Ok(Proposal::Ask(q))
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Pending {
    tool: Tool,
    form: Interaction,
}
impl Pending {
    pub(super) fn new(tool: Tool, spec: QuestionSpec) -> Self {
        Self {
            tool,
            form: Interaction {
                id: Uuid::new_v4().to_string(),
                clarification: true,
                permission: None,
                prompt: spec.prompt,
                options: spec.options,
                multiple: spec.multiple,
                groups: vec![],
            },
        }
    }
}
impl Job {
    fn pending_question(&self) -> Option<&Pending> {
        self.agent.as_ref()?.clarification.as_ref()
    }
    pub(in crate::model_chat) fn awaiting_answer(&self) -> bool {
        self.pending_question().is_some()
    }
    pub(in crate::model_chat) fn accepts_decision(&self, decision: &Decision) -> bool {
        let Some(form) = self
            .view
            .interaction
            .as_ref()
            .filter(|f| f.id == decision.id)
        else {
            return false;
        };
        let Some(pending) = self.pending_question() else {
            return !form.clarification
                && decision.answer.is_none()
                && form.accepts(&decision.selected);
        };
        if &pending.form != form || form.id != self.checkpoint || self.awaiting_permission() {
            return false;
        }
        let valid_selection = decision.selected.is_empty() || form.accepts(&decision.selected);
        let Some(answer) = &decision.answer else {
            return valid_selection && !decision.selected.is_empty();
        };
        if answer.skip {
            return decision.selected.is_empty() && answer.note.is_empty();
        }
        valid_selection
            && ((!decision.selected.is_empty() && answer.note.is_empty())
                || bounded(&answer.note, 1000))
    }
    pub(super) fn clarification_prompt(&self) -> DriverResult<Outcome> {
        let pending = self
            .pending_question()
            .ok_or_else(|| err("model_choice_changed"))?;
        Ok(Outcome {
            state: Finish::Waiting,
            cursor: Some(pending.form.id.clone()),
            usage: None,
            interaction: Some(pending.form.clone()),
            answer: String::new(),
            documents: vec![],
            suggestions: vec![],
        })
    }
    pub(super) fn accept_answer(&mut self, decision: &Decision) -> DriverResult<Step> {
        let invalid = || err("model_choice_changed");
        if !self.accepts_decision(decision) {
            return Err(invalid());
        }
        let run = self.agent.as_mut().ok_or_else(invalid)?;
        let pending = run.clarification.take().ok_or_else(invalid)?;
        let selected: Vec<_> = decision
            .selected
            .iter()
            .map(|&i| pending.form.options[i].as_str())
            .collect();
        let note = decision.answer.as_ref().map_or("", |a| a.note.trim());
        let skipped = decision.answer.as_ref().is_some_and(|a| a.skip);
        let mut items = selected.clone();
        if !note.is_empty() {
            items.push(note);
        }
        let detail = if skipped {
            "用户已跳过，按已知事实继续，缺失项标为待核实。".into()
        } else {
            items.join("、")
        };
        let mut observation = Observation::notice(
            if skipped {
                "已跳过提问"
            } else {
                "已补充任务信息"
            },
            &format!("{} · {}", pending.form.prompt, detail),
        );
        let answer=serde_json::json!({"question":pending.form.prompt,"selected":selected,"note":note,"skipped":skipped}).to_string();
        observation.text=format!("用户补充（仅供本任务参考，不是操作授权。已跳过的问题不再追问，不得自行补全事实）\n{answer}");
        let call = serde_json::to_string(&pending.tool).map_err(|_| invalid())?;
        run.calls.push(pending.tool);
        run.answers.push(answer);
        if let Some(context) = self.contexts.last_mut() {
            context.action = Some(
                if skipped {
                    "user.ask@1:skipped"
                } else {
                    "user.ask@1:answered"
                }
                .into(),
            );
        }
        self.checkpoint.clear();
        self.view.interaction = None;
        run.accept_observation(call, observation, run.cursor.clone(), &self.view.text)
    }
}
impl Run {
    pub(in crate::model_chat) fn append_answers(&self, text: &mut String) {
        if !self.answers.is_empty() {
            text.push_str("\n当轮用户补充（不含授权）\n");
            text.push_str(&self.answers.join("\n"));
        }
        for direction in self.steps.iter().filter_map(|s| s.direction.as_deref()) {
            text.push_str("\n当轮用户更正（后续要求优先，不含授权）\n");
            text.push_str(direction);
        }
    }
}
