//! A model can propose a sequence and revise its analysis. Only the host
//! records effects. A tool response, a draft for review and a committed
//! business change have different meanings across all providers.
use super::{
    progress::{Status, WorkPlan},
    Observation, Run, Step,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    Observed,
    Prepared,
    Review,
    Denied,
    Blocked,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub tool: String,
    pub state: State,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub follow_up: Option<String>,
}

impl Step {
    pub(super) fn record(&mut self, tool: &str, state: State, next: Option<&str>) {
        self.receipt = Some(Receipt {
            tool: tool.into(),
            state,
            follow_up: next.map(str::to_owned),
        });
    }
}

impl Run {
    fn receipts(&self) -> impl Iterator<Item = &Receipt> {
        self.steps.iter().filter_map(|step| step.receipt.as_ref())
    }

    pub(super) fn prepared_for(&self, name: &str) -> bool {
        self.receipts()
            .any(|r| r.state == State::Prepared && r.follow_up.as_deref() == Some(name))
    }

    pub(super) fn check_plan(&self, plan: &WorkPlan) -> Result<(), &'static str> {
        let Some(offers) = self.preview_offers() else {
            return Err("本轮没有可用的工具目录。");
        };
        let mut previous = self
            .latest_plan()
            .into_iter()
            .flat_map(|p| &p.items)
            .filter_map(|item| item.tool.as_deref())
            .peekable();
        let mut facts = self
            .receipts()
            .filter(|r| matches!(r.state, State::Observed | State::Prepared));
        let mut unfinished = false;
        for item in &plan.items {
            let Some(tool) = item.tool.as_deref() else {
                continue;
            };
            if matches!(tool, "plan.update" | "user.ask")
                || !(offers.offered(tool) || super::registry::known(tool))
            {
                return Err("请用已登记的工具标识。纯分析步骤不填写 tool。");
            }
            if previous.peek() == Some(&tool) {
                previous.next();
            }
            if item.state == Status::Completed {
                if unfinished || !facts.any(|r| r.tool == tool) {
                    return Err("尚无对应操作回执。请先执行前置步骤，不能直接标为完成。");
                }
            } else {
                unfinished = true;
            }
        }
        if previous.next().is_some() {
            return Err("前一版的必要操作被移除。请保留依赖顺序，不能办的项标为受阻。");
        }
        Ok(())
    }

    // Match successive operations to distinct, ordered observations. A
    // refusal, cancellation or empty result can never satisfy a prerequisite.
    pub(super) fn next_operation(&self) -> Option<(&str, &str)> {
        if let Some(plan) = self.latest_plan() {
            let mut facts = self
                .receipts()
                .filter(|r| matches!(r.state, State::Observed | State::Prepared));
            for item in &plan.items {
                if let Some(tool) = item.tool.as_deref() {
                    if !facts.any(|r| r.tool == tool) {
                        return Some((tool, &item.text));
                    }
                }
            }
        }
        self.receipts().find_map(|r| {
            r.follow_up
                .as_deref()
                .map(|tool| (tool, "使用已准备的资料完成下一步"))
        })
    }

    pub(super) fn ready_for_review(&self, tool: &str) -> bool {
        if self
            .receipts()
            .filter_map(|r| r.follow_up.as_deref())
            .any(|next| next != tool)
        {
            return false;
        }
        self.next_operation()
            .is_none_or(|(required, _)| required == tool)
    }

    pub(super) fn next_required(&self) -> Option<String> {
        let (tool, text) = self.next_operation()?;
        Some(format!("「{text}」仍缺 {tool} 的实际回执。"))
    }

    pub(super) fn recover(
        &mut self,
        cursor: Option<String>,
        original: &str,
        reason: &str,
    ) -> hm_runtime::platform::DriverResult<Option<Step>> {
        if self.at_limit() || self.recovery_rounds >= 2 {
            return Ok(None);
        }
        self.recovery_rounds += 1;
        let obs = Observation::notice("核对未完成事项", &format!("{reason}请按原委托继续，若缺少必要信息请询问。不要声称已保存或反复请求被拒绝的操作。"));
        self.accept_observation("请求结束本轮".into(), obs, cursor, original)
            .map(Some)
    }
}
