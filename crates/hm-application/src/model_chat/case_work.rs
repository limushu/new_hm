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
mod task;
use crate::errors::core_error;
use hm_core::{CalendarEvent, RecordInput, Store, Task};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
pub(super) use task::reference_tasks;
pub use task::Change;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Task,
    Record,
    Event,
}

/// A proposal cannot select an account, a calendar, a reminder or a case.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Schedule {
    pub start_date: String,
    pub end_date: String,
    pub start_time: Option<String>,
    pub end_time: Option<String>,
    #[serde(default)]
    pub location: String,
}
impl Schedule {
    fn event(&self, title: &str) -> CalendarEvent {
        CalendarEvent {
            id: String::new(),
            case_id: None,
            title: title.trim().into(),
            start_date: self.start_date.clone(),
            end_date: self.end_date.clone(),
            start_time: self.start_time.clone(),
            end_time: self.end_time.clone(),
            location: self.location.trim().into(),
            notes: String::new(),
            reminder_minutes: None,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Content {
    body: String,
    due: Option<String>,
    schedule: Option<Schedule>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub kind: Kind,
    pub body: String,
    pub due: Option<String>,
    #[serde(default)]
    pub schedule: Option<Schedule>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub change: Option<Change>,
    /// Native proposal identity. Content may change in the review editor.
    pub proposal_id: Uuid,
}

pub(super) fn register(registry: &mut Registry) {
    registry.install(Kind::Task);
    registry.install(task::Amend);
    registry.install(Kind::Record);
    registry.install(Kind::Event);
}
impl Kind {
    fn key(self) -> &'static str {
        match self {
            Self::Task => "task",
            Self::Record => "record",
            Self::Event => "event",
        }
    }
    fn validate(
        self,
        body: &str,
        due: Option<&str>,
        schedule: Option<&Schedule>,
    ) -> DriverResult<()> {
        let max = if self == Self::Record { 20_000 } else { 200 };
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
        match (self, schedule) {
            (Self::Event, Some(s)) if !s.location.contains('\0') => s
                .event(body)
                .validate_details()
                .map_err(|_| err("agent_work_schedule")),
            (Self::Task | Self::Record, None) => Ok(()),
            _ => Err(err("agent_work_schedule")),
        }
    }
    fn commit(
        self,
        store: &Store,
        case: &str,
        id: String,
        body: &str,
        due: Option<String>,
        schedule: Option<&Schedule>,
    ) -> DriverResult<()> {
        match self {
            Self::Event => {
                let mut event = schedule
                    .ok_or_else(|| err("agent_work_schedule"))?
                    .event(body);
                event.id = id;
                event.case_id = Some(case.to_owned());
                store.create_event_once(event)
            }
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
                Self::Event => "case.event.draft",
            },
            Effect::Propose,
        )
    }
    fn title(&self) -> &'static str {
        match self {
            Self::Task => "拟建本案待办",
            Self::Record => "拟写工作记录",
            Self::Event => "拟建本案日程",
        }
    }
    fn offer(&self, ctx: &Context<'_>) -> DriverResult<Option<Offer>> {
        if ctx.case == Uuid::nil().to_string() {
            return Ok(None);
        }
        let guidance = match self {
            Self::Event => {
                r#"用户要求新建本案日程且日期明确时，只输出 {"tool":"extension","name":"case.event.draft","input":{"body":"日程名称","schedule":{"startDate":"YYYY-MM-DD","endDate":"YYYY-MM-DD","startTime":"HH:MM","endTime":"HH:MM","location":"地点"}}}。时间须成对，全天省略时间，地点可省略。不推算期限，缺日期或起止时刻不明先澄清。须用户确认保存。"#
            }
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
        self.validate(
            &content.body,
            content.due.as_deref(),
            content.schedule.as_ref(),
        )?;
        Ok(Proposal::Draft(Box::new(Step {
            label: self.title().into(),
            detail: match self {
                Self::Event => "已拟好一项日程，请核对日期、时间和地点。",
                Self::Task => "已拟好一项待办，请核对内容和日期。",
                Self::Record => "已拟好一条工作记录，请核对事实。",
            }
            .into(),
            work: Some(Draft {
                kind: *self,
                change: None,
                body: content.body.trim().into(),
                due: content.due,
                schedule: content.schedule,
                proposal_id: Uuid::new_v4(),
            }),
            ..Default::default()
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
    #[serde(default)]
    pub schedule: Option<Schedule>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub label: String,
    pub id: Option<String>,
    pub body: Option<String>,
    pub due: Option<String>,
    #[serde(default)]
    pub schedule: Option<Schedule>,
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
            || ((rejected || kind == Kind::Event) && draft.is_none())
        {
            return Err(changed());
        }
        let body = if rejected { "" } else { review.body.trim() };
        let due = if rejected { None } else { review.due };
        let schedule = if rejected { None } else { review.schedule };
        let change = draft.as_ref().and_then(|d| d.change.as_ref());
        if let Some(change) = change {
            if kind != Kind::Task || schedule.is_some() {
                return Err(changed());
            }
            if !rejected {
                change.validate(body, due.as_deref())?;
            }
        } else if !rejected {
            kind.validate(body, due.as_deref(), schedule.as_ref())?;
        }
        let name = match kind {
            Kind::Event => "case.event.create",
            Kind::Task if change.is_some() => "case.task.change",
            Kind::Task => "case.task.create",
            Kind::Record => "case.record.create",
        };
        let proposal = review
            .proposal_id
            .map(|p| p.to_string())
            .unwrap_or_default();
        let mut scope = vec![
            owner,
            case,
            session,
            &proposal,
            body,
            due.as_deref().unwrap_or_default(),
        ];
        let target;
        if let Some(change) = change {
            target = serde_json::to_string(change).map_err(storage)?;
            scope.push(&target);
        }
        let serialized;
        if let Some(event) = schedule.as_ref() {
            serialized = serde_json::to_string(event).map_err(storage)?;
            scope.push(&serialized);
        }
        decide(
            &tx,
            Policy::v1(name, Effect::Write),
            &request,
            &scope,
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
        if change.is_none() && rejected && store.contains_work_id(&id).map_err(core_error)? {
            return Err(changed());
        }
        let receipt = Receipt {
            label: match (kind, rejected) {
                (_, true) => "已拒绝，未保存",
                (Kind::Event, false) => "已添加到本案日程",
                (Kind::Task, false) if change.is_some_and(|c| c.complete) => "已完成本案待办",
                (Kind::Task, false) if change.is_some() => "已更新本案待办",
                (Kind::Task, false) => "已添加到本案待办",
                (Kind::Record, false) => "已存为工作记录",
            }
            .into(),
            id: (!rejected).then(|| change.map_or_else(|| id.clone(), |c| c.before.id.clone())),
            body: (!rejected).then(|| body.into()),
            due: due.clone(),
            schedule: schedule.clone(),
        };
        map.insert(kind.key().into(), receipt.label.clone());
        map.insert(detail, serde_json::to_string(&receipt).map_err(storage)?);
        tx.execute(
            "UPDATE turns SET receipts=? WHERE seq=?",
            params![serde_json::to_string(&map).map_err(storage)?, seq],
        )
        .map_err(storage)?;
        if let Some(change) = change {
            let task = (!rejected).then(|| Task {
                id: change.before.id.clone(),
                case_id: case.into(),
                title: body.into(),
                due_date: due.clone(),
                completed: change.complete,
            });
            store
                .review_pending_task(&id, case, &change.before, task.as_ref())
                .map_err(core_error)?;
        } else if !rejected {
            kind.commit(store, case, id, body, due, schedule.as_ref())?;
        }
        tx.commit().map_err(storage)?;
        Ok(receipt)
    }
}
