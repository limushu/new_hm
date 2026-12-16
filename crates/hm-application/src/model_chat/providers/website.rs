//! Ordinary conversations on the authenticated page. Device history owns pending
//! turns. The adapter stores only the visible conversation and message identity.
use super::error;
use crate::model_chat::context::WEB_TEXT_BYTES;
use crate::model_chat::{CheckpointAction, ChoiceGroup, Decision, Interaction};
use hm_runtime::platform::DriverResult;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;
pub const WEB_HOME: &str = "https://www.zhiexa.com/agents/home";

#[derive(Clone, Serialize, Deserialize)]
struct Thread {
    handle: String,
    case_id: String,
    remote: String,
    round: String,
    count: usize,
    question: String,
}
#[derive(Serialize, Deserialize)]
struct Delivery {
    request: String,
    case_id: String,
    previous: Option<Thread>,
    question: String,
    remote: Option<String>,
    #[serde(default)]
    decision_sent: Option<String>,
    #[serde(default)]
    allowance_requested: bool,
}
pub struct Conversation;
pub struct Reply {
    pub cursor: String,
    pub answer: String,
    pub documents: Vec<String>,
    pub suggestions: Vec<String>,
    pub interaction: Option<Interaction>,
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
    pub suggestions: Vec<String>,
    pub prompt: String,
    pub options: Vec<String>,
    pub multiple: bool,
    pub groups: Vec<ChoiceGroup>,
    pub pending_index: Option<usize>,
    pub question: String,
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
#[allow(async_fn_in_trait)]
pub trait Page {
    fn owns_unanchored(&self, request: &str) -> bool;
    async fn prepare(&mut self, t: &Target<'_>) -> DriverResult<()>;
    async fn submit(&self, t: &Target<'_>) -> DriverResult<()>;
    async fn anchor(&self, t: &Target<'_>) -> DriverResult<Readout>;
    async fn claim_daily_allowance(&self, _t: &Target<'_>) -> DriverResult<()> {
        Err(error("model_action_required"))
    }
    async fn resume(&self, t: &Target<'_>) -> DriverResult<()>;
    async fn receive(&self, t: &Target<'_>) -> DriverResult<Readout>;
    async fn prepare_choice(
        &self,
        t: &Target<'_>,
        interaction: &Interaction,
        decision: &Decision,
    ) -> DriverResult<()>;
    async fn choose(
        &self,
        t: &Target<'_>,
        interaction: &Interaction,
        decision: &Decision,
    ) -> DriverResult<()>;
    async fn next(&self, t: &Target<'_>) -> DriverResult<Readout>;
}
fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 200
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}
impl Delivery {
    fn target(&self) -> Target<'_> {
        let p = self.previous.as_ref();
        Target {
            cid: self
                .remote
                .as_deref()
                .or_else(|| p.map(|p| p.remote.as_str())),
            round: p.map(|p| p.round.as_str()),
            count: p.map_or(0, |p| p.count),
            previous_question: p.map(|p| p.question.as_str()),
            question: &self.question,
        }
    }
    fn encode(&self) -> DriverResult<String> {
        serde_json::to_string(self).map_err(|_| error("research_protocol_invalid"))
    }
    async fn bind_first_receipt(
        &mut self,
        page: &impl Page,
        exchange: &crate::model_chat::Exchange<'_>,
    ) -> DriverResult<()> {
        let mut anchor = page.anchor(&self.target()).await?;
        if anchor.state == "dailyAllowance" {
            if self.allowance_requested {
                return Err(error("model_reply_pending"));
            }
            self.allowance_requested = true;
            (exchange.record)(&self.encode()?, CheckpointAction::Progress)?;
            page.claim_daily_allowance(&self.target()).await?;
            anchor = page.anchor(&self.target()).await?;
        }
        if anchor.state != "anchored"
            || !valid_id(&anchor.cid)
            || self.target().cid.is_some_and(|cid| cid != anchor.cid)
            || anchor.count != self.target().count + 1
        {
            return Err(error("model_reply_pending"));
        }
        self.remote = Some(anchor.cid);
        (exchange.record)(&self.encode()?, CheckpointAction::Progress)
    }
}
impl Conversation {
    pub fn committed_choice(checkpoint: &str) -> Option<String> {
        serde_json::from_str::<Delivery>(checkpoint)
            .ok()?
            .decision_sent
    }
    pub async fn next(
        page: &impl Page,
        case: &str,
        cursor: &str,
        request: &str,
    ) -> DriverResult<Option<(crate::model_chat::Question, String)>> {
        let Some(thread) = Self::previous(Some(cursor), case)? else {
            return Ok(None);
        };
        let mut d = Delivery {
            request: request.into(),
            case_id: case.into(),
            remote: Some(thread.remote.clone()),
            previous: Some(thread),
            question: String::new(),
            decision_sent: None,
            allowance_requested: false,
        };
        let r = page.next(&d.target()).await?;
        if r.state == "current" {
            return Ok(None);
        }
        if r.state != "next"
            || d.target().cid != Some(r.cid.as_str())
            || !valid_id(&r.round)
            || r.count != d.target().count + 1
            || r.question.trim().is_empty()
            || r.question.len() > WEB_TEXT_BYTES
        {
            return Err(error("model_conversation_changed"));
        }
        d.question = r.question;
        Ok(Some((
            crate::model_chat::Question {
                question: d.question.clone(),
                files: vec![],
            },
            d.encode()?,
        )))
    }
    fn previous(handle: Option<&str>, case_id: &str) -> DriverResult<Option<Thread>> {
        handle
            .map(|h| {
                serde_json::from_str::<Thread>(h)
                    .ok()
                    .filter(|p| p.case_id == case_id && valid_id(&p.remote) && valid_id(&p.round))
                    .ok_or_else(|| error("model_conversation_changed"))
            })
            .transpose()
    }
    pub fn document_target(
        source: &super::super::documents::Source,
    ) -> DriverResult<(String, usize, &str)> {
        let p = Self::previous(Some(&source.cursor), &source.case_id)?
            .filter(|p| p.count > 0 && (source.pinned || source.ordinal < p.count))
            .ok_or_else(|| error("model_conversation_changed"))?;
        Ok((
            p.remote,
            if source.pinned {
                p.count - 1
            } else {
                source.ordinal
            },
            &source.question,
        ))
    }
    pub async fn run(
        page: &mut impl Page,
        t: &crate::model_chat::Exchange<'_>,
    ) -> DriverResult<Reply> {
        let question = t.input.question.trim();
        if Uuid::parse_str(t.case_id).is_err()
            || question.is_empty()
            || question.len() > WEB_TEXT_BYTES
        {
            return Err(error("research_arguments_invalid"));
        }
        let previous = Self::previous(t.cursor, t.case_id)?;
        let mut delivery = if let Some(stored) = t.checkpoint {
            let d: Delivery =
                serde_json::from_str(stored).map_err(|_| error("model_reply_unavailable"))?;
            if d.case_id != t.case_id
                || d.request != t.request_id
                || d.question != question
                || d.previous.as_ref().map(|p| (&p.handle, p.count))
                    != previous.as_ref().map(|p| (&p.handle, p.count))
            {
                return Err(error("model_reply_unavailable"));
            }
            // A new topic has no other stable identity until its first acknowledgement.
            if d.target().cid.is_some() {
                page.resume(&d.target()).await?;
                d
            } else {
                if !page.owns_unanchored(t.request_id) {
                    return Err(error("model_anchor_unknown"));
                }
                let mut anchored = d;
                anchored.bind_first_receipt(page, t).await?;
                anchored
            }
        } else {
            let mut d = Delivery {
                request: t.request_id.into(),
                case_id: t.case_id.into(),
                previous,
                question: question.into(),
                remote: None,
                decision_sent: None,
                allowance_requested: false,
            };
            page.prepare(&d.target()).await?;
            (t.record)(&d.encode()?, CheckpointAction::Progress)?;
            page.submit(&d.target()).await?;
            d.bind_first_receipt(page, t).await?;
            d
        };
        let mut r = page.receive(&delivery.target()).await?;
        if r.state == "choice" {
            let mut interaction = Self::interaction(&delivery, &r)?;
            if let Some(decision) = t.decision.filter(|d| {
                d.id == interaction.id && delivery.decision_sent.as_ref() != Some(&d.id)
            }) {
                if !interaction.accepts(&decision.selected) {
                    return Err(error("model_choice_changed"));
                }
                // Editing the visible form is retryable. Only the final submit can send an answer.
                page.prepare_choice(&delivery.target(), &interaction, decision)
                    .await?;
                delivery.decision_sent = Some(decision.id.clone());
                (t.record)(&delivery.encode()?, CheckpointAction::CommitChoice)?;
                if let Err(e) = page
                    .choose(&delivery.target(), &interaction, decision)
                    .await
                {
                    if e.code == "model_choice_changed" {
                        // The page explicitly reported that it did not click submit.
                        delivery.decision_sent = None;
                        (t.record)(&delivery.encode()?, CheckpointAction::ChoiceNotSent)?;
                    }
                    return Err(e);
                }
                r = page.receive(&delivery.target()).await?;
                if r.state == "choice" {
                    interaction = Self::interaction(&delivery, &r)?;
                }
            }
            if r.state == "choice" {
                if delivery.decision_sent.as_ref() == Some(&interaction.id) {
                    return Err(error("model_choice_processing"));
                }
                return Ok(Reply {
                    cursor: delivery.encode()?,
                    answer: String::new(),
                    documents: vec![],
                    suggestions: vec![],
                    interaction: Some(interaction),
                });
            }
        }
        let target = delivery.target();
        if r.state != "done"
            || !valid_id(&r.cid)
            || !valid_id(&r.round)
            || target.cid != Some(r.cid.as_str())
            || r.count != target.count + 1
            || r.answer.trim().is_empty()
            || r.answer.len() > 256 * 1024
        {
            return Err(error("model_reply_pending"));
        }
        let checkpoint = Thread {
            handle: delivery
                .previous
                .map(|p| p.handle)
                .unwrap_or_else(|| Uuid::new_v4().to_string()),
            case_id: t.case_id.into(),
            remote: r.cid,
            round: r.round,
            count: r.count,
            question: delivery.question,
        };
        Ok(Reply {
            cursor: serde_json::to_string(&checkpoint)
                .map_err(|_| error("research_protocol_invalid"))?,
            answer: r.answer,
            documents: r.documents,
            suggestions: r
                .suggestions
                .into_iter()
                .filter(|s| !s.trim().is_empty() && s.len() <= 1024)
                .take(8)
                .collect(),
            interaction: None,
        })
    }
    fn interaction(d: &Delivery, r: &Readout) -> DriverResult<Interaction> {
        if d.target().cid != Some(r.cid.as_str())
            || !valid_id(&r.round)
            || r.count != d.target().count + 1
            || r.prompt.len() > 8192
            || r.options.is_empty()
            || r.options.len() > 24
            || r.options
                .iter()
                .any(|s| s.trim().is_empty() || s.len() > 2048)
        {
            return Err(error("research_protocol_invalid"));
        }
        let mut start = 0;
        for g in &r.groups {
            if g.start != start
                || g.count == 0
                || g.count > r.options.len() - start
                || g.prompt.len() > 2048
            {
                return Err(error("research_protocol_invalid"));
            }
            start += g.count;
        }
        if !r.groups.is_empty() && start != r.options.len() {
            return Err(error("research_protocol_invalid"));
        }
        let data = serde_json::to_vec(&(
            &d.request, &r.cid, r.count, &r.prompt, &r.options, r.multiple, &r.groups,
        ))
        .map_err(|_| error("research_protocol_invalid"))?;
        Ok(Interaction {
            clarification: false,
            permission: None,
            id: format!("{:x}", Sha256::digest(data)),
            prompt: r.prompt.clone(),
            options: r.options.clone(),
            multiple: r.multiple,
            groups: r.groups.clone(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model_chat::{Exchange, Question};
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex,
    };
    #[derive(Default)]
    struct Site {
        clicks: AtomicUsize,
        offer_choices: bool,
        preparations: AtomicUsize,
        confirmations: AtomicUsize,
        needs_allowance: bool,
        claims: AtomicUsize,
    }
    impl Page for Site {
        fn owns_unanchored(&self, _: &str) -> bool {
            true
        }
        async fn prepare(&mut self, _: &Target<'_>) -> DriverResult<()> {
            Ok(())
        }
        async fn submit(&self, _: &Target<'_>) -> DriverResult<()> {
            self.clicks.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
        async fn anchor(&self, t: &Target<'_>) -> DriverResult<Readout> {
            if self.needs_allowance && self.claims.load(Ordering::SeqCst) == 0 {
                return Ok(Readout {
                    state: "dailyAllowance".into(),
                    ..Default::default()
                });
            }
            Ok(Readout {
                state: "anchored".into(),
                cid: "thread".into(),
                round: format!("r{}", t.count + 1),
                count: t.count + 1,
                ..Default::default()
            })
        }
        async fn claim_daily_allowance(&self, _: &Target<'_>) -> DriverResult<()> {
            self.claims.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
        async fn resume(&self, t: &Target<'_>) -> DriverResult<()> {
            assert_eq!(t.cid, Some("thread"));
            Ok(())
        }
        async fn receive(&self, t: &Target<'_>) -> DriverResult<Readout> {
            if self.offer_choices {
                return Ok(Readout {
                    state: "choice".into(),
                    options: vec!["合同".into(), "收据".into()],
                    multiple: true,
                    ..self.anchor(t).await?
                });
            }
            Ok(Readout {
                state: "done".into(),
                answer: t.question.into(),
                ..self.anchor(t).await?
            })
        }
        async fn next(&self, t: &Target<'_>) -> DriverResult<Readout> {
            Ok(Readout {
                state: "next".into(),
                question: "website follow-up".into(),
                ..self.anchor(t).await?
            })
        }
        async fn prepare_choice(
            &self,
            _: &Target<'_>,
            _: &Interaction,
            _: &Decision,
        ) -> DriverResult<()> {
            assert!(self.offer_choices);
            if self.preparations.fetch_add(1, Ordering::SeqCst) == 0 {
                return Err(error("model_choice_not_ready"));
            }
            Ok(())
        }
        async fn choose(&self, _: &Target<'_>, _: &Interaction, _: &Decision) -> DriverResult<()> {
            assert!(self.offer_choices);
            self.confirmations.fetch_add(1, Ordering::SeqCst);
            Err(error("main_chat_window")) // The submit callback was lost.
        }
    }
    #[tokio::test]
    async fn editing_choices_can_retry_but_a_lost_submit_callback_cannot_repeat_delivery() {
        let mut site = Site {
            offer_choices: true,
            ..Default::default()
        };
        let saved = Mutex::new(String::new());
        let record = |cursor: &str, _: CheckpointAction| {
            *saved.lock().unwrap() = cursor.into();
            Ok(())
        };
        let question = Question {
            question: "检索".into(),
            files: vec![],
        };
        let start = Exchange {
            request_id: "choice-test",
            case_id: "8d87d04e-ceba-471f-a107-44d0c72c2109",
            connection: "test",
            model: None,
            input: &question,
            past: &[],
            cursor: None,
            checkpoint: None,
            record: &record,
            decision: None,
        };
        let question = Conversation::run(&mut site, &start)
            .await
            .unwrap()
            .interaction
            .unwrap();
        let decision = Decision {
            answer: None,
            id: question.id,
            selected: vec![0, 1],
        };
        for expected in [
            "model_choice_not_ready",
            "main_chat_window",
            "model_choice_processing",
        ] {
            let checkpoint = saved.lock().unwrap().clone();
            let exchange = Exchange {
                checkpoint: Some(&checkpoint),
                decision: Some(&decision),
                ..start
            };
            assert!(
                matches!(Conversation::run(&mut site, &exchange).await, Err(e) if e.code == expected)
            );
        }
        assert_eq!(site.confirmations.load(Ordering::SeqCst), 1);
        assert_eq!(site.clicks.load(Ordering::SeqCst), 1);
    }
    #[tokio::test]
    async fn observed_successor_and_late_delivery_never_send_again_or_cross_cases() {
        let mut site = Site {
            needs_allowance: true,
            ..Default::default()
        };
        let case = Uuid::new_v4().to_string();
        let persisted = Mutex::new(String::new());
        let write = |v: &str, _: CheckpointAction| {
            *persisted.lock().unwrap() = v.into();
            Ok(())
        };
        let question = Question {
            question: "first".into(),
            files: vec![],
        };
        let mut t = Exchange {
            request_id: "one",
            case_id: &case,
            connection: "test",
            model: None,
            input: &question,
            past: &[],
            cursor: None,
            checkpoint: None,
            record: &write,
            decision: None,
        };
        let first = Conversation::run(&mut site, &t).await.unwrap();
        assert_eq!(site.claims.load(Ordering::SeqCst), 1);
        let stored = persisted.lock().unwrap().clone();
        t.checkpoint = Some(&stored);
        assert_eq!(
            Conversation::run(&mut site, &t).await.unwrap().answer,
            "first"
        );
        assert!(
            Conversation::next(&site, &Uuid::new_v4().to_string(), &first.cursor, "next")
                .await
                .is_err()
        );
        let (q, recovered) = Conversation::next(&site, &case, &first.cursor, "next")
            .await
            .unwrap()
            .unwrap();
        let next = Exchange {
            request_id: "next",
            input: &q,
            cursor: Some(&first.cursor),
            checkpoint: Some(&recovered),
            ..t
        };
        let reply = Conversation::run(&mut site, &next).await.unwrap();
        assert_eq!(reply.answer, "website follow-up");
        assert_eq!(
            Conversation::previous(Some(&reply.cursor), &case)
                .unwrap()
                .unwrap()
                .count,
            2
        );
        assert_eq!(site.clicks.load(Ordering::SeqCst), 1);
    }
}
