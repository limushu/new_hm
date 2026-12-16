//! Case operations exposed through the interactive capability registry. The
//! model can only return content. Identity and consent come from the host.
use super::{
    actions::{decide, Consent, Effect, Policy},
    agent::{
        extensions::{Capability, Context, Offer, Proposal, Registry},
        Step,
    },
    err,
    history::{storage, HistoryStore},
};
use crate::errors::core_error;
use hm_core::{RecordInput, Store, Task};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Task,
    Record,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Content {
    body: String,
    due: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub kind: Kind,
    pub body: String,
    pub due: Option<String>,
    /// Native proposal identity. Content may change in the review editor.
    pub proposal_id: Uuid,
}

pub(super) fn register(registry: &mut Registry) {
    registry.install(Kind::Task);
    registry.install(Kind::Record);
}
impl Kind {
    fn key(self) -> &'static str {
        match self {
            Self::Task => "task",
            Self::Record => "record",
        }
    }
    fn validate(self, body: &str, due: Option<&str>) -> DriverResult<()> {
        let max = if self == Self::Task { 200 } else { 20_000 };
        if body.trim().is_empty() || body.contains('\0') || body.trim().chars().count() > max {
            return Err(err("agent_work_invalid"));
        }
        if let Some(d) = due {
            if self != Self::Task
                || d.len() != 10
                || !chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d")
                    .is_ok_and(|date| date.to_string() == d)
            {
                return Err(err("agent_work_date"));
            }
        }
        Ok(())
    }
    fn commit(
        self,
        store: &Store,
        case: &str,
        id: String,
        body: &str,
        due: Option<String>,
    ) -> DriverResult<()> {
        match self {
            Self::Task => store.create_task_once(Task {
                id,
                case_id: case.to_owned(),
                title: body.to_owned(),
                due_date: due,
                completed: false,
            }),
            Self::Record => store.create_record_once(RecordInput {
                id,
                case_id: case.to_owned(),
                body: body.to_owned(),
            }),
        }
        .map_err(core_error)
    }
}
impl Capability for Kind {
    fn policy(&self) -> Policy {
        Policy::v1(
            match self {
                Self::Task => "case.task.draft",
                Self::Record => "case.record.draft",
            },
            Effect::Propose,
        )
    }
    fn title(&self) -> &'static str {
        match self {
            Self::Task => "拟建本案待办",
            Self::Record => "拟写工作记录",
        }
    }
    fn offer(&self, ctx: &Context<'_>) -> DriverResult<Option<Offer>> {
        if ctx.case == Uuid::nil().to_string() {
            return Ok(None);
        }
        let guidance = match self {
            Self::Task => {
                r#"用户要求新建本案待办时，只输出 {"tool":"extension","name":"case.task.draft","input":{"body":"待办内容"}}。仅用户明确日期可加 due（YYYY-MM-DD）。不推定法定期限。须用户确认保存。"#
            }
            Self::Record => {
                r#"用户要求记入本案工作记录时，只输出 {"tool":"extension","name":"case.record.draft","input":{"body":"已确认的工作事实"}}。须用户确认保存。"#
            }
        };
        Ok(Some(Offer {
            guidance: guidance.into(),
            ..Default::default()
        }))
    }
    fn propose(&self, input: &Value, _: &Offer) -> DriverResult<Proposal> {
        let content: Content =
            serde_json::from_value(input.clone()).map_err(|_| err("agent_work_invalid"))?;
        self.validate(&content.body, content.due.as_deref())?;
        Ok(Proposal::Draft(Box::new(Step {
            label: self.title().into(),
            detail: match self {
                Self::Task => "已拟好一项待办，请核对内容和日期。",
                Self::Record => "已拟好一条工作记录，请核对事实。",
            }
            .into(),
            work: Some(Draft {
                kind: *self,
                body: content.body.trim().into(),
                due: content.due,
                proposal_id: Uuid::new_v4(),
            }),
            source: None,
            edit: None,
            message: None,
            skill: None,
        })))
    }
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Decision {
    Confirm,
    Reject,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Review {
    pub request_id: String,
    pub kind: Kind,
    pub decision: Decision,
    pub proposal_id: Option<Uuid>,
    pub body: String,
    pub due: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub label: String,
    pub id: Option<String>,
    pub body: Option<String>,
    pub due: Option<String>,
}

impl HistoryStore {
    pub(super) fn review_work(
        &self,
        store: &Store,
        owner: &str,
        case: &str,
        session: &str,
        turn: usize,
        review: Review,
    ) -> DriverResult<Receipt> {
        let changed = || err("agent_action_changed");
        if case == Uuid::nil().to_string() || owner.is_empty() || review.request_id.is_empty() {
            return Err(changed());
        }
        store.case_header(case).map_err(core_error)?;
        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        Self::check_owner_on(&tx, session, Some(owner))?;
        let (seq,request,state,steps,receipts):(i64,String,String,Option<String>,String)=tx.query_row(
            "SELECT t.seq,t.request_id,t.state,a.steps,t.receipts FROM turns t JOIN sessions s ON t.session_id=s.id
             LEFT JOIN turn_agent_steps a ON a.seq=t.seq
             WHERE s.id=? AND s.case_id=? ORDER BY t.seq LIMIT 1 OFFSET ?",
            params![session,case,i64::try_from(turn).map_err(storage)?],
            |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))
        ).optional().map_err(storage)?.ok_or_else(changed)?;
        if request != review.request_id || state != "complete" {
            return Err(changed());
        }
        let steps: Vec<Step> =
            serde_json::from_str(steps.as_deref().unwrap_or("[]")).map_err(storage)?;
        let kind = review.kind;
        let draft = steps
            .into_iter()
            .filter_map(|s| s.work)
            .find(|d| d.kind == kind);
        let rejected = review.decision == Decision::Reject;
        if draft.as_ref().map(|d| d.proposal_id) != review.proposal_id
            || (rejected && draft.is_none())
        {
            return Err(changed());
        }
        let body = if rejected { "" } else { review.body.trim() };
        let due = if rejected { None } else { review.due };
        if !rejected {
            kind.validate(body, due.as_deref())?;
        }
        let name = match kind {
            Kind::Task => "case.task.create",
            Kind::Record => "case.record.create",
        };
        let proposal = review
            .proposal_id
            .map(|p| p.to_string())
            .unwrap_or_default();
        decide(
            &tx,
            Policy::v1(name, Effect::Write),
            &request,
            &[
                owner,
                case,
                session,
                &proposal,
                body,
                due.as_deref().unwrap_or_default(),
            ],
            if rejected {
                Consent::Reject
            } else {
                Consent::Confirm
            },
        )
        .map_err(core_error)?;
        let mut map: std::collections::BTreeMap<String, String> =
            serde_json::from_str(&receipts).map_err(storage)?;
        let detail = format!("{}_receipt", kind.key());
        if map.contains_key(kind.key()) {
            // A legacy label is not proof this particular payload was saved.
            return serde_json::from_str(map.get(&detail).ok_or_else(changed)?).map_err(storage);
        }
        // Separate local history and synchronized workspace. The same request
        // always addresses the same object, including a crash between commits.
        let digest =
            Sha256::digest(serde_json::to_vec(&(case, session, &request, name)).map_err(storage)?);
        let mut bytes = [0u8; 16];
        bytes.copy_from_slice(&digest[..16]);
        let id = Uuid::from_bytes(bytes).to_string();
        let receipt = Receipt {
            label: match (kind, rejected) {
                (_, true) => "已拒绝，未保存",
                (Kind::Task, false) => "已添加到本案待办",
                (Kind::Record, false) => "已存为工作记录",
            }
            .into(),
            id: (!rejected).then(|| id.clone()),
            body: (!rejected).then(|| body.into()),
            due: due.clone(),
        };
        map.insert(kind.key().into(), receipt.label.clone());
        map.insert(detail, serde_json::to_string(&receipt).map_err(storage)?);
        tx.execute(
            "UPDATE turns SET receipts=? WHERE seq=?",
            params![serde_json::to_string(&map).map_err(storage)?, seq],
        )
        .map_err(storage)?;
        if !rejected {
            kind.commit(store, case, id, body, due)?;
        }
        tx.commit().map_err(storage)?;
        Ok(receipt)
    }
}
