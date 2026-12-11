//! Ordinary text conversations through a signed-in, user-visible provider page.
//! Provider session material never crosses the page boundary.
use super::error;
pub const WEB_HOME: &str = "https://www.zhiexa.com/agents/home";
use hm_runtime::platform::DriverResult;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone)]
struct Thread {
    handle: String,
    case_id: String,
    remote: String,
    round: String,
    count: usize,
    question: String,
}
#[derive(Default)]
pub struct Conversation {
    active: Option<Thread>,
    pending: Option<PendingReply>,
}
struct PendingReply {
    request_id: String,
    case_id: String,
    handle: Option<String>,
    question: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    pub conversation_id: String,
    pub answer: String,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Readout {
    pub state: String,
    pub cid: String,
    pub round: String,
    pub count: usize,
    pub answer: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target<'a> {
    pub cid: Option<&'a str>,
    pub round: Option<&'a str>,
    pub count: usize,
    pub previous_question: Option<&'a str>,
    pub question: &'a str,
}
/// The driver operates only the normal text composer and the submitted turn.
#[allow(async_fn_in_trait)]
pub trait Page {
    async fn prepare(&self, target: &Target<'_>) -> DriverResult<()>;
    async fn submit(&self, target: &Target<'_>) -> DriverResult<()>;
    async fn receive(&self, target: &Target<'_>) -> DriverResult<Readout>;
}
impl Conversation {
    pub async fn send(
        &mut self,
        page: &impl Page,
        case_id: &str,
        handle: Option<&str>,
        text: &str,
        request_id: &str,
    ) -> DriverResult<Reply> {
        let question = text.trim();
        if Uuid::parse_str(case_id).is_err() || question.is_empty() || question.len() > 32_768 {
            return Err(error("research_arguments_invalid"));
        }
        if self.pending.is_some() {
            return Err(error("main_chat_uncertain"));
        }
        let target = Self::target(self.active.as_ref(), case_id, handle, question)?;
        page.prepare(&target).await?;
        // Keep the original identity even if navigation, cancellation or a late reply interrupts collection.
        self.pending = Some(PendingReply {
            request_id: request_id.into(),
            case_id: case_id.into(),
            handle: handle.map(str::to_owned),
            question: question.into(),
        });
        page.submit(&target).await?;
        self.collect(page, case_id, request_id).await
    }
    fn target<'a>(
        active: Option<&'a Thread>,
        case_id: &str,
        handle: Option<&str>,
        question: &'a str,
    ) -> DriverResult<Target<'a>> {
        let previous = handle
            .map(|id| {
                active
                    .filter(|t| t.handle == id && t.case_id == case_id)
                    .ok_or_else(|| error("main_chat_changed"))
            })
            .transpose()?;
        Ok(Target {
            cid: previous.map(|p| p.remote.as_str()),
            round: previous.map(|p| p.round.as_str()),
            count: previous.map_or(0, |p| p.count),
            previous_question: previous.map(|p| p.question.as_str()),
            question,
        })
    }
    pub async fn collect(
        &mut self,
        page: &impl Page,
        case_id: &str,
        request_id: &str,
    ) -> DriverResult<Reply> {
        let pending = self
            .pending
            .as_ref()
            .filter(|p| p.case_id == case_id && p.request_id == request_id)
            .ok_or_else(|| error("model_reply_unavailable"))?;
        let target = Self::target(
            self.active.as_ref(),
            case_id,
            pending.handle.as_deref(),
            &pending.question,
        )?;
        let r = page.receive(&target).await?;
        let valid = |s: &str| {
            !s.is_empty()
                && s.len() <= 200
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        };
        if r.state != "done"
            || !valid(&r.cid)
            || !valid(&r.round)
            || target.cid.is_some_and(|v| v != r.cid)
            || target.round == Some(r.round.as_str())
            || r.count != target.count + 1
            || r.answer.trim().is_empty()
            || r.answer.len() > 256 * 1024
        {
            return Err(error("main_chat_uncertain"));
        }
        let id = pending
            .handle
            .clone()
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        self.active = Some(Thread {
            handle: id.clone(),
            case_id: case_id.into(),
            remote: r.cid,
            round: r.round,
            count: r.count,
            question: pending.question.clone(),
        });
        self.pending = None;
        Ok(Reply {
            conversation_id: id,
            answer: r.answer,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    const CASE: &str = "11111111-1111-4111-8111-111111111111";
    #[derive(Default)]
    struct Fixture {
        clicks: Cell<usize>,
        fail: Cell<bool>,
    }
    impl Page for Fixture {
        async fn prepare(&self, _: &Target<'_>) -> DriverResult<()> {
            Ok(())
        }
        async fn submit(&self, _: &Target<'_>) -> DriverResult<()> {
            self.clicks.set(self.clicks.get() + 1);
            Ok(())
        }
        async fn receive(&self, t: &Target<'_>) -> DriverResult<Readout> {
            if self.fail.get() {
                return Err(error("main_chat_uncertain"));
            }
            if t.count > 0 {
                assert_eq!((t.cid, t.round), (Some("thread"), Some("r1")));
            }
            Ok(Readout {
                state: "done".into(),
                cid: "thread".into(),
                round: format!("r{}", t.count + 1),
                count: t.count + 1,
                answer: t.question.into(),
            })
        }
    }
    #[tokio::test]
    async fn second_turn_is_bound_to_case_and_previous_round() {
        let (mut s, p) = (Conversation::default(), Fixture::default());
        let one = s.send(&p, CASE, None, "first", "one").await.unwrap();
        assert!(s
            .send(
                &p,
                "22222222-2222-4222-8222-222222222222",
                Some(&one.conversation_id),
                "foreign",
                "foreign"
            )
            .await
            .is_err());
        assert_eq!(p.clicks.get(), 1);
        let two = s
            .send(&p, CASE, Some(&one.conversation_id), "second", "two")
            .await
            .unwrap();
        assert_eq!(one.conversation_id, two.conversation_id);
        assert_eq!(two.answer, "second");
    }
    #[tokio::test]
    async fn uncertain_delivery_never_clicks_again() {
        let (mut s, p) = (Conversation::default(), Fixture::default());
        p.fail.set(true);
        assert!(s.send(&p, CASE, None, "single click", "one").await.is_err());
        assert!(s
            .send(&p, CASE, None, "single click", "another")
            .await
            .is_err());
        assert!(s.collect(&p, CASE, "unknown").await.is_err());
        assert!(s.collect(&p, "other", "one").await.is_err());
        p.fail.set(false);
        assert_eq!(
            s.collect(&p, CASE, "one").await.unwrap().answer,
            "single click"
        );
        assert!(s.collect(&p, CASE, "one").await.is_err());
        assert_eq!(p.clicks.get(), 1);
    }
}
