//! Ordinary text conversations through a signed-in, user-visible provider page.
//! Provider session material never crosses the page boundary.
use super::error;
pub const WEB_HOME: &str = "https://www.zhiexa.com/agents/home";
use hm_runtime::platform::DriverResult;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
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
    pub documents: Vec<String>,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Readout {
    pub state: String,
    pub cid: String,
    pub round: String,
    pub count: usize,
    pub answer: String,
    pub documents: Vec<String>,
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
    pub fn document_target<'a>(
        source: &'a super::super::documents::Source,
    ) -> DriverResult<(String, usize, &'a str)> {
        let thread = Self::previous(Some(&source.cursor), &source.case_id)?
            .ok_or_else(|| error("main_chat_changed"))?;
        if source.ordinal >= thread.count {
            return Err(error("main_chat_changed"));
        }
        Ok((thread.remote, source.ordinal, &source.question))
    }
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
        let previous = Self::previous(handle, case_id)?;
        let target = Self::target(previous.as_ref(), question);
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
    // This driver checkpoint stays inside the native history store. The renderer only sees its local session UUID.
    fn previous(handle: Option<&str>, case_id: &str) -> DriverResult<Option<Thread>> {
        handle
            .map(|value| {
                serde_json::from_str::<Thread>(value)
                    .ok()
                    .filter(|t| t.case_id == case_id)
                    .ok_or_else(|| error("main_chat_changed"))
            })
            .transpose()
    }
    fn target<'a>(previous: Option<&'a Thread>, question: &'a str) -> Target<'a> {
        Target {
            cid: previous.map(|p| p.remote.as_str()),
            round: previous.map(|p| p.round.as_str()),
            count: previous.map_or(0, |p| p.count),
            previous_question: previous.map(|p| p.question.as_str()),
            question,
        }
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
        let previous = Self::previous(pending.handle.as_deref(), case_id)?;
        let target = Self::target(previous.as_ref(), &pending.question);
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
        let id = previous
            .map(|t| t.handle)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let checkpoint = serde_json::to_string(&Thread {
            handle: id,
            case_id: case_id.into(),
            remote: r.cid,
            round: r.round,
            count: r.count,
            question: pending.question.clone(),
        })
        .map_err(|_| error("research_protocol_invalid"))?;
        self.pending = None;
        Ok(Reply {
            conversation_id: checkpoint,
            answer: r.answer,
            documents: r.documents,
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
                documents: vec![],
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
        let two = Conversation::default()
            .send(&p, CASE, Some(&one.conversation_id), "second", "two")
            .await
            .unwrap();
        assert_eq!(
            Conversation::previous(Some(&one.conversation_id), CASE)
                .unwrap()
                .unwrap()
                .handle,
            Conversation::previous(Some(&two.conversation_id), CASE)
                .unwrap()
                .unwrap()
                .handle
        );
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
