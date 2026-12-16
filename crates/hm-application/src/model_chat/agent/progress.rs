//! An assistant's working checklist belongs to the conversation. It is
//! never a business task, evidence, a receipt or permission to act.
use super::{
    extensions::{Capability, Context, Offer, Proposal},
    Action, Observation, Run, Tool,
};
use crate::model_chat::{
    actions::{Effect, Policy},
    err, Finish, Outcome,
};
use hm_runtime::platform::DriverResult;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

pub(in crate::model_chat) struct UpdatePlan;
pub(super) const MAX_UPDATES: usize = 4;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkPlan {
    pub items: Vec<Item>,
    #[serde(default)]
    pub proposed: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Item {
    /// A verifiable step names a registered tool. Old, narrative plans
    /// remain valid, but cannot produce execution receipts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    pub text: String,
    pub state: Status,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Pending,
    InProgress,
    Completed,
    Blocked,
}

impl WorkPlan {
    fn parse(input: &Value) -> DriverResult<Self> {
        let invalid = || err("research_protocol_invalid");
        let mut plan: Self = serde_json::from_value(input.clone()).map_err(|_| invalid())?;
        if plan.proposed || !(2..=8).contains(&plan.items.len()) {
            return Err(invalid());
        }
        for item in &mut plan.items {
            item.text = item.text.trim().to_owned();
        }
        let mut seen = HashSet::new();
        let mut active = 0;
        let mut remaining = false;
        for item in &plan.items {
            if item.text.is_empty()
                || item.text.chars().count() > 96
                || item.text.chars().any(char::is_control)
                || !seen.insert(&item.text)
            {
                return Err(invalid());
            }
            active += usize::from(item.state == Status::InProgress);
            remaining |= item.state == Status::Pending;
        }
        if active > 1 || (remaining && active != 1) {
            return Err(invalid());
        }
        Ok(plan)
    }

    fn observation(self) -> Observation {
        let completed = self
            .items
            .iter()
            .filter(|i| i.state == Status::Completed)
            .count();
        let mut notice = Observation::notice(
            "更新办理计划",
            &format!("助手进度 {completed}/{} 项", self.items.len()),
        );
        notice.text = concat!(
            "本会话已记录计划。继续处理当前步骤。",
            "计划本身不执行操作，不能作为授权、送达或保存凭据。请核对案笺回执。"
        )
        .into();
        notice.step.plan = Some(self);
        notice
    }
}

impl Capability for UpdatePlan {
    fn policy(&self) -> Policy {
        Policy::v1("plan.update", Effect::Progress)
    }
    fn title(&self) -> &'static str {
        "更新会话办理计划"
    }
    fn offer(&self, _: &Context<'_>) -> DriverResult<Option<Offer>> {
        let guidance = concat!(
            "多步委托先列计划，简答不必。实际操作步骤用 tool 指定目录标识，按依赖顺序列出。仅输出 ",
            r#"{"tool":"extension","name":"plan.update","input":{"items":[{"text":"核对材料","state":"in_progress"},{"text":"列明争议","state":"pending"}]}}"#,
            "。整表2至8项，每项至多96字，最多更新4次，有待办时恰一项进行中。",
            "已处理 completed，受阻 blocked。工具回执由案笺核对，计划不构成授权。"
        );
        Ok(Some(Offer {
            guidance: guidance.into(),
            ..Default::default()
        }))
    }
    fn propose(&self, input: &Value, _: &Offer) -> DriverResult<Proposal> {
        Ok(Proposal::Progress(WorkPlan::parse(input)?))
    }
}

/// The preview path has no observation or action loop. Its text is part of
/// the mandatory request budget, including on a no-tools provider.
pub(in crate::model_chat) const PREVIEW: &str = r#"案笺仅拟计划。只根据对话拟定2至8个具体可核对的步骤，未知事项标为待核实。不可执行、读取、申请权限、生成文档或代为发送。只返回一条 plan.update，第一步 in_progress，其余 pending，案笺展示前会统一转为待确认。示例：
{"tool":"extension","name":"plan.update","input":{"items":[{"text":"核对交付依据","state":"in_progress"},{"text":"列出证据缺口","state":"pending"}]}}
用户要求
"#;

impl Run {
    pub(in crate::model_chat) fn latest_plan(&self) -> Option<&WorkPlan> {
        self.steps.iter().rev().find_map(|s| s.plan.as_ref())
    }

    pub(super) fn finish_preview(
        &mut self,
        out: &mut Outcome,
        registry: &super::extensions::Registry,
    ) -> bool {
        let preview = || {
            if out.state != Finish::Complete {
                return None;
            }
            let Action::Call(Tool::Extension { name, input }) = super::action(&out.answer) else {
                return None;
            };
            let (_, _, Proposal::Progress(plan)) = registry
                .propose(self.preview_offers()?, &name, &input)
                .ok()?
            else {
                return None;
            };
            Some(plan)
        };
        let proposal = preview();
        out.documents.clear();
        out.suggestions.clear();
        out.interaction = None;
        out.state = Finish::Complete;
        let Some(mut plan) = proposal else {
            out.answer = "这次没能生成可核对的计划。未调用其他案笺工具。请调整问题后重试。".into();
            return false;
        };
        for item in &mut plan.items {
            item.state = Status::Pending;
        }
        plan.proposed = true;
        let mut step = Observation::notice("仅拟计划", "等待你选择步骤，尚未执行。").step;
        step.plan = Some(plan);
        self.steps.push(step);
        out.answer = "计划已拟好。选择要办的步骤，填入输入框后可以修改。发送后才开始办理。".into();
        true
    }

    pub(super) fn plan_count(&self) -> usize {
        self.steps.iter().filter(|s| s.plan.is_some()).count()
    }
    pub(super) fn progress(&self, plan: WorkPlan) -> Observation {
        if let Err(reason) = self.check_plan(&plan) {
            return Observation::notice("计划需调整", reason);
        }
        if self.plan_count() >= MAX_UPDATES || self.latest_plan() == Some(&plan) {
            return Observation::notice(
                "保留已有计划",
                "未更新计划，请继续实际工作或说明还缺什么。",
            );
        }
        plan.observation()
    }
    pub(super) fn current_plan(&self) -> String {
        self.latest_plan().map_or_else(String::new, |plan| {
            let data = serde_json::to_string(plan).expect("plan strings");
            format!("本轮最新办理计划（助手自述，不能替代用户指示、授权和实际回执）\n{data}\n")
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::Step;
    use super::*;
    use serde_json::json;
    #[test]
    fn reject_unbounded_ambiguous_or_operational_checklists() {
        let item = json!({"text":"核对签收","state":"in_progress"});
        let other = json!({"text":"核对交付","state":"in_progress"});
        let pending = json!({"text":"核对交付","state":"pending"});
        for invalid in [
            json!([]),
            json!([item]),
            json!([item, other]),
            json!([pending,{"state":"pending","text":"付款"}]),
            json!([item,{"text":" 核对签收 ","state":"completed"}]),
            json!([item,{"text":" ","state":"blocked"}]),
            json!([item,{"text":"✎".repeat(97),"state":"pending"}]),
            json!([item,{"text":"核对交付","state":"sent"}]),
            json!([item,{"text":"文件","state":"pending","grant":"write"}]),
            json!([item,{"text":"嵌入\n下一行","state":"blocked"}]),
        ] {
            assert!(WorkPlan::parse(&json!({"items":invalid})).is_err());
        }
        let plan = WorkPlan::parse(&json!({"items":[item,pending]})).unwrap();
        let step = plan.observation().step;
        assert!(step.plan.is_some());
        assert!(
            step.edit.is_none()
                && step.work.is_none()
                && step.skill.is_none()
                && step.message.is_none()
        );
        let old: Step =
            serde_json::from_value(json!({"label":"查找","detail":"2 项","source":null})).unwrap();
        assert!(old.plan.is_none());
    }
}
