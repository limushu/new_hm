//! Task changes can only address a pending task actually observed in this turn.
//! Never trust a model-supplied id, previous title, or completion flag.
use super::*;
use crate::model_chat::agent::{extensions::Handle, Observation};
use hm_core::task_change::PendingTask;
use serde_json::json;

const CAPABILITY: &str = "case.task.change.draft";

pub(in crate::model_chat) fn reference_tasks(
    tasks: Vec<PendingTask>,
    result: &mut Observation,
) -> DriverResult<Vec<Value>> {
    tasks
        .into_iter()
        .map(|task| {
            if task.ambiguous {
                return Ok(json!({"title":task.title, "due":task.due, "ambiguous":true}));
            }
            let key = format!("T{}", &Uuid::new_v4().simple().to_string()[..12]);
            let row = json!({"reference":key,"title":task.title,"due":task.due});
            result.handles.push(Handle {
                capability: CAPABILITY,
                key,
                value: serde_json::to_value(task).map_err(storage)?,
            });
            Ok(row)
        })
        .collect()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Change {
    pub before: PendingTask,
    pub complete: bool,
}
impl Change {
    pub(super) fn validate(&self, body: &str, due: Option<&str>) -> DriverResult<()> {
        let unchanged = body == self.before.title && due == self.before.due.as_deref();
        if self.before.ambiguous
            || self.complete != unchanged
            || body.is_empty()
            || body.chars().count() > 500
            || body.contains('\0')
        {
            return Err(err("agent_work_change_invalid"));
        }
        if let Some(date) = due {
            if date.len() != 10
                || !chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
                    .is_ok_and(|d| d.to_string() == date)
            {
                return Err(err("agent_work_date"));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_unknown_handles_noop_conflict_and_direct_identifiers() {
        let task = PendingTask {
            id: Uuid::new_v4().to_string(),
            title: "校验原件".into(),
            due: Some("2026-12-29".into()),
            ambiguous: false,
            revision: "current".into(),
        };
        let offer = Offer {
            private: json!({"this_turn":task}),
            ..Default::default()
        };
        for input in [
            json!({"action":"complete","reference":task.id}),
            json!({"action":"complete","reference":"previous_turn"}),
            json!({"action":"complete","reference":"this_turn","body":"另一个标题"}),
            json!({"action":"revise","reference":"this_turn","id":task.id,"body":"其他"}),
            json!({"action":"revise","reference":"this_turn","due":task.due}),
            json!({"action":"revise","reference":"this_turn","clear_due":true,"due":"2026-12-28"}),
            json!({"action":"revise","reference":"this_turn","body":"   "}),
        ] {
            assert!(Amend.propose(&input, &offer).is_err());
        }
        assert!(Amend
            .propose(
                &json!({"action":"revise","reference":"this_turn","clear_due":true}),
                &offer
            )
            .is_ok());
        let mut result = Observation::notice("待办", "");
        let data = reference_tasks(
            vec![PendingTask {
                ambiguous: true,
                ..task
            }],
            &mut result,
        )
        .unwrap();
        assert!(result.handles.is_empty() && data[0].get("reference").is_none());
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Input {
    Complete {
        reference: String,
    },
    Revise {
        reference: String,
        body: Option<String>,
        due: Option<String>,
        #[serde(default)]
        clear_due: bool,
    },
}

pub(super) struct Amend;
impl Capability for Amend {
    fn policy(&self) -> Policy {
        Policy::v1(CAPABILITY, Effect::Propose)
    }
    fn title(&self) -> &'static str {
        "拟修改或完成待办"
    }
    fn offer(&self, ctx: &Context<'_>) -> DriverResult<Option<Offer>> {
        if ctx.case == Uuid::nil().to_string() {
            return Ok(None);
        }
        Ok(Some(Offer {
            guidance: r#"修改或完成已有待办，必须先调用 {"tool":"tasks","offset":0} 获取本轮 reference。目标不明先问。ambiguous 为 true 的同名同日项请用户在本案待办区分后再试。仅用户明确要求时只输出 {"tool":"extension","name":"case.task.change.draft","input":{"action":"complete","reference":"本轮编号"}}。改名或调整计划日期用 action 为 revise，只加要改的 body 或 due（YYYY-MM-DD），移除日期用 clear_due 为 true。不能推算法定期限。用户确认后才生效。"#.into(),
            private: json!({}),
            ..Default::default()
        }))
    }
    fn propose(&self, input: &Value, offer: &Offer) -> DriverResult<Proposal> {
        let invalid = || err("agent_work_change_invalid");
        let action: Input = serde_json::from_value(input.clone()).map_err(|_| invalid())?;
        let reference = match &action {
            Input::Complete { reference } | Input::Revise { reference, .. } => reference,
        };
        let before: PendingTask =
            serde_json::from_value(offer.private.get(reference).cloned().ok_or_else(invalid)?)
                .map_err(|_| invalid())?;
        let (body, due, complete) = match action {
            Input::Complete { .. } => (before.title.clone(), before.due.clone(), true),
            Input::Revise {
                body,
                due,
                clear_due,
                ..
            } => {
                if clear_due && due.is_some() {
                    return Err(invalid());
                }
                let due = if clear_due {
                    None
                } else {
                    due.or_else(|| before.due.clone())
                };
                (
                    body.map(|s| s.trim().to_owned())
                        .unwrap_or_else(|| before.title.clone()),
                    due,
                    false,
                )
            }
        };
        let change = Change { before, complete };
        change.validate(&body, due.as_deref())?;
        Ok(Proposal::Draft(Box::new(Step {
            label: self.title().into(),
            detail: if complete {
                "请核对要标记为完成的原待办。"
            } else {
                "请核对原待办和拟变更的内容。"
            }
            .into(),
            work: Some(Draft {
                kind: Kind::Task,
                body,
                due,
                schedule: None,
                proposal_id: Uuid::new_v4(),
                change: Some(change),
            }),
            ..Default::default()
        })))
    }
}
