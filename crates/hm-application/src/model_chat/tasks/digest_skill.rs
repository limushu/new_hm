use crate::automations::personal::{Delivery, Planner};
use crate::model_chat::{err, Exchange, Finish, HistoryMode, ModelChat, ModelDriver, Question};
use hm_runtime::platform::DriverResult;
use serde::Deserialize;

/// A zero-argument skill. Both the recipient and the text are resolved from the authorized local task.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SkillCall {
    tool: String,
}
fn requests_delivery(answer: &str) -> bool {
    let txt = answer.trim();
    let json = txt
        .strip_prefix("```json")
        .or_else(|| txt.strip_prefix("```"))
        .and_then(|s| s.strip_suffix("```"))
        .unwrap_or(txt)
        .trim();
    serde_json::from_str::<SkillCall>(json)
        .is_ok_and(|c| c.tool == "send_daily_digest_to_my_wechat")
}
fn supports_digest(caps: crate::model_chat::Capabilities) -> bool {
    caps.installed && caps.background_tasks && caps.history == HistoryMode::Messages
}
impl ModelChat {
    pub fn digest_providers(&self) -> Vec<&'static str> {
        self.catalog()
            .into_iter()
            .filter_map(|(id, caps)| supports_digest(caps).then_some(id))
            .collect()
    }

    pub async fn digest_planner(&self, route: &Planner) -> DriverResult<&dyn ModelDriver> {
        let driver = self.driver(&route.provider)?;
        let caps = driver.capabilities();
        if !supports_digest(caps) {
            return Err(err("personal_model_unavailable"));
        }
        let access = driver.scheduled_access(route.model.as_deref()).await?;
        if access.status != "ready" || access.connection.as_ref() != Some(&route.connection) {
            return Err(err("personal_model_unavailable"));
        }
        Ok(driver)
    }

    /// A scheduled run only receives the date and aggregate counts for the authorized local task.
    pub async fn request_digest_skill(&self, job: &Delivery) -> DriverResult<()> {
        let Some(route) = &job.planner else {
            return Ok(());
        };
        let driver = self.digest_planner(route).await?;
        let input = Question {
            question: format!(
                concat!(
                    "用户已授权到点将以下每日摘要发送到本人绑定的微信。",
                    "可用本地技能 send_daily_digest_to_my_wechat 没有参数，内容和收件人由案笺核对。",
                    "请仅返回 {{\"tool\":\"send_daily_digest_to_my_wechat\"}} 申请执行。\n{}"
                ),
                job.text()
            ),
            files: vec![],
        };
        let case = uuid::Uuid::nil().to_string();
        let exchange = Exchange {
            model: route.model.as_deref(),
            request_id: &job.id,
            case_id: &case,
            connection: &route.connection,
            cursor: None,
            input: &input,
            past: &[],
            checkpoint: None,
            decision: None,
            record: &|_, _| Ok(()),
        };
        let (_stop, cancel) = tokio::sync::watch::channel(false);
        let reply = driver.run(exchange, cancel, &|_| Ok(())).await?;
        if reply.state != Finish::Complete || !requests_delivery(&reply.answer) {
            return Err(err("personal_model_invalid"));
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_model_can_only_request_the_authorized_zero_argument_skill() {
        assert!(requests_delivery(
            r#"{"tool":"send_daily_digest_to_my_wechat"}"#
        ));
        assert!(!requests_delivery(
            r#"{"tool":"send_daily_digest_to_my_wechat","to":"other"}"#
        ));
        assert!(!requests_delivery("已经发送了。"));
    }
    #[tokio::test]
    async fn configured_model_is_invoked_with_only_authorized_counts() {
        use crate::automations::{personal::Planner, Counts};
        use crate::model_chat::*;
        use std::sync::Arc;
        struct Model;
        impl ModelDriver for Model {
            fn id(&self) -> &'static str {
                "test"
            }
            fn capabilities(&self) -> Capabilities {
                Capabilities {
                    installed: true,
                    history: HistoryMode::Messages,
                    background_tasks: true,
                    research_expert: None,
                    text_files: false,
                    originals: false,
                    original_limit_bytes: 0,
                    original_extensions: &[],
                    streaming: false,
                    collect_reply: false,
                }
            }
            fn access(&self) -> Async<'_, Access> {
                Box::pin(async {
                    Ok(Access {
                        status: "ready",
                        connection: Some("mine".into()),
                        model: None,
                        reasoning_efforts: Vec::new(),
                        window_tokens: None,
                    })
                })
            }
            fn connect(&self) -> Async<'_, ()> {
                Box::pin(async { Ok(()) })
            }
            fn disconnect(&self) -> Async<'_, ()> {
                Box::pin(async { Ok(()) })
            }
            fn run<'a>(
                &'a self,
                turn: Exchange<'a>,
                _: tokio::sync::watch::Receiver<bool>,
                _: &'a Sink<'a>,
            ) -> Async<'a, Outcome> {
                Box::pin(async move {
                    assert!(turn.input.files.is_empty() && turn.past.is_empty());
                    assert!(turn.input.question.contains("今天 3 项"));
                    assert!(!turn.input.question.contains("private-binding"));
                    Ok(Outcome {
                        answer: r#"{"tool":"send_daily_digest_to_my_wechat"}"#.into(),
                        state: Finish::Complete,
                        cursor: None,
                        documents: vec![],
                        suggestions: vec![],
                        usage: None,
                        interaction: None,
                    })
                })
            }
        }
        let chat = ModelChat::new([Arc::new(Model) as Arc<dyn ModelDriver>]);
        let mut job = Delivery {
            id: uuid::Uuid::new_v4().to_string(),
            day: "2026-12-14".into(),
            binding: "private-binding".into(),
            counts: Counts {
                overdue: 1,
                today: 3,
                upcoming: 5,
                undated: 0,
            },
            planner: Some(Planner {
                model: None,
                provider: "test".into(),
                connection: "mine".into(),
            }),
        };
        chat.request_digest_skill(&job).await.unwrap();
        job.planner.as_mut().unwrap().connection = "another".into();
        assert!(chat.request_digest_skill(&job).await.is_err());
    }
}
