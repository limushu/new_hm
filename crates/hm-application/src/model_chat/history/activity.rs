//! Optional, local, bounded measurements. Credentials, business identifiers,
//! arguments, paths, approval targets, free text and actual model names are
//! deliberately absent. The same projection powers the inspector and export.
use super::{storage, HistoryStore};
use crate::model_chat::{agent::goal::State, context::ModelUsage, err, jobs::Job, Finish, Outcome};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::{sync::Mutex, time::Instant};

const LIMIT: i64 = 1000;
pub(super) fn initialize(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS measure_settings(
        session TEXT NOT NULL REFERENCES sessions ON DELETE CASCADE,owner TEXT NOT NULL, enabled INTEGER NOT NULL,
        version INTEGER NOT NULL, PRIMARY KEY(session,owner));
        CREATE TABLE IF NOT EXISTS measure_events(
        id INTEGER PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions ON DELETE CASCADE,
        owner TEXT NOT NULL, request TEXT NOT NULL, value TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS measures_by_session ON measure_events(session,owner,id);")
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Runtime,
    Model,
    Tool,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Complete,
    Length,
    Waiting,
    Stopped,
    Failed,
    Blocked,
    Denied,
    Prepared,
    Review,
}
impl From<Finish> for Status {
    fn from(v: Finish) -> Self {
        match v {
            Finish::Complete => Self::Complete,
            Finish::Length => Self::Length,
            Finish::Waiting => Self::Waiting,
            Finish::Stopped => Self::Stopped,
        }
    }
}
impl From<State> for Status {
    fn from(v: State) -> Self {
        match v {
            State::Observed => Self::Complete,
            State::Blocked => Self::Blocked,
            State::Denied => Self::Denied,
            State::Prepared => Self::Prepared,
            State::Review => Self::Review,
        }
    }
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Authorization {
    Once,
    Denied,
    Selected,
    Remembered,
    Local,
    Timed,
    Scope,
    Review,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Entry {
    pub kind: Kind,
    pub label: String,
    pub status: Status,
    pub elapsed_ms: u64,
    pub authorization: Option<Authorization>,
    pub retries: Option<u8>,
    pub usage: Option<ModelUsage>,
}
fn label(kind: Kind, name: &str) -> String {
    // Never pass through an extension alias, URL, profile or raw database value.
    match (kind, name) {
        (Kind::Runtime, "resume" | "turn")
        | (Kind::Model, "deepseek" | "openai" | "compatible" | "chatgpt" | "zhihe-main")
        | (
            Kind::Tool,
            "register.active"
            | "inbox.draft"
            | "user.ask"
            | "plan.update"
            | "skill.draft"
            | "skill.load"
            | "result.read"
            | "resource.read"
            | "resource.inventory"
            | "resource.collect"
            | "resource.compose"
            | "resource.create"
            | "source.wikisource"
            | "case.history.search"
            | "case.overview"
            | "case.materials"
            | "case.find"
            | "case.read"
            | "case.page"
            | "case.timeline"
            | "case.parties"
            | "case.evidence.compare"
            | "case.tasks"
            | "case.record.draft"
            | "case.task.draft"
            | "case.event.draft"
            | "case.task.change.draft",
        ) => name,
        _ => "other",
    }
    .into()
}
impl Entry {
    fn new(kind: Kind, name: &str, start: Instant, status: Status) -> Self {
        Self {
            kind,
            label: label(kind, name),
            elapsed_ms: start.elapsed().as_millis().try_into().unwrap_or(u64::MAX),
            status,
            authorization: None,
            retries: None,
            usage: None,
        }
    }
}
#[derive(Default)]
pub(in crate::model_chat) struct Recorder {
    start: Option<(i64, Instant)>,
    entries: Mutex<Vec<Entry>>,
}
fn settings(db: &Connection, session: &str, owner: &str) -> DriverResult<(bool, i64)> {
    Ok(db
        .query_row(
            "SELECT enabled,version FROM measure_settings WHERE session=? AND owner=?",
            params![session, owner],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(storage)?
        .unwrap_or((true, 0)))
}
impl Recorder {
    pub(in crate::model_chat) fn begin(history: Option<&HistoryStore>, job: &Job) -> Self {
        let Some((true, version)) = history.and_then(|h| {
            settings(
                &h.open().ok()?,
                &job.view.conversation_id,
                job.tool_owner.as_deref()?,
            )
            .ok()
        }) else {
            return Self::default();
        };
        Self {
            start: Some((version, Instant::now())),
            entries: Mutex::default(),
        }
    }
    fn push(&self, e: Entry) {
        if self.start.is_some() {
            if let Ok(mut items) = self.entries.lock() {
                items.push(e)
            }
        }
    }
    pub(in crate::model_chat) fn tool(
        &self,
        name: &str,
        start: Instant,
        status: Status,
        auth: Authorization,
    ) {
        let mut e = Entry::new(Kind::Tool, name, start, status);
        e.authorization = Some(auth);
        self.push(e);
    }
    pub(in crate::model_chat) fn model(
        &self,
        name: &str,
        start: Instant,
        status: Status,
        retries: u8,
        usage: Option<ModelUsage>,
    ) {
        let mut e = Entry::new(Kind::Model, name, start, status);
        e.retries = Some(retries);
        e.usage = usage;
        self.push(e);
    }
    pub(in crate::model_chat) fn finish(&self, resume: bool, result: &DriverResult<Outcome>) {
        let Some((_, start)) = self.start else { return };
        let status = result.as_ref().map_or(Status::Failed, |o| o.state.into());
        self.push(Entry::new(
            Kind::Runtime,
            if resume { "resume" } else { "turn" },
            start,
            status,
        ));
    }
    pub(in crate::model_chat) fn persist(
        &self,
        history: &HistoryStore,
        job: &Job,
    ) -> DriverResult<()> {
        let Some((version, _)) = self.start else {
            return Ok(());
        };
        let Some(owner) = job.tool_owner.as_deref() else {
            return Ok(());
        };
        let id = &job.view.conversation_id;
        let mut db = history.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        if settings(&tx, id, owner)? != (true, version) {
            return Ok(());
        }
        HistoryStore::check_owner_on(&tx, id, Some(owner))?;
        for row in self.entries.lock().map_err(storage)?.iter() {
            tx.execute(
                "INSERT INTO measure_events(session,owner,request,value)
               SELECT id,?1,?2,?3 FROM sessions WHERE id=?4 AND case_id=?5",
                params![
                    owner,
                    job.view.request_id,
                    serde_json::to_string(row).map_err(storage)?,
                    id,
                    job.scope.case_id
                ],
            )
            .map_err(storage)?;
        }
        tx.execute("DELETE FROM measure_events WHERE session=?1 AND owner=?2 AND id<=(
            SELECT id FROM measure_events WHERE session=?1 AND owner=?2 ORDER BY id DESC LIMIT 1 OFFSET ?3)",
            params![id,owner,LIMIT]).map_err(storage)?;
        tx.commit().map_err(storage)
    }
}

#[derive(Serialize, Debug)]
pub struct Sample {
    pub turn: Option<i64>,
    #[serde(flatten)]
    pub measurement: Entry,
}
#[derive(Serialize, Debug)]
pub struct Report {
    pub digest: String,
    pub enabled: bool,
    pub version: i64,
    pub limit: i64,
    pub entries: Vec<Sample>,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Inspect,
    Set { version: i64, enabled: bool },
    Clear { version: i64 },
}
impl HistoryStore {
    pub fn activity(
        &self,
        owner: &str,
        case: &str,
        id: &str,
        command: Command,
    ) -> DriverResult<Report> {
        if owner.is_empty() {
            return Err(err("sync_account_changed"));
        }
        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(if matches!(command, Command::Inspect) {
                TransactionBehavior::Deferred
            } else {
                TransactionBehavior::Immediate
            })
            .map_err(storage)?;
        Self::check_owner_on(&tx, id, Some(owner))?;
        if !tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=? AND case_id=?)",
                params![id, case],
                |r| r.get::<_, bool>(0),
            )
            .map_err(storage)?
        {
            return Err(err("agent_session_changed"));
        }
        let (mut enabled, mut version) = settings(&tx, id, owner)?;
        if let Command::Clear { version: expected }
        | Command::Set {
            version: expected, ..
        } = command
        {
            if expected != version {
                return Err(err("agent_session_changed"));
            }
            version = version
                .checked_add(1)
                .ok_or_else(|| err("agent_session_changed"))?;
            if let Command::Set { enabled: value, .. } = command {
                enabled = value;
            } else {
                tx.execute(
                    "DELETE FROM measure_events WHERE session=? AND owner=?",
                    params![id, owner],
                )
                .map_err(storage)?;
            }
            tx.execute("INSERT INTO measure_settings VALUES(?,?,?,?) ON CONFLICT(session,owner) DO UPDATE SET enabled=excluded.enabled,version=excluded.version",params![id,owner,enabled,version]).map_err(storage)?;
        }
        let mut entries = vec![];
        {
            let mut stmt=tx.prepare("WITH ordinals AS (SELECT request_id,row_number() OVER (ORDER BY seq) AS n FROM turns WHERE session_id=?1)
                SELECT n,value FROM measure_events e LEFT JOIN ordinals ON e.request=ordinals.request_id
                WHERE e.session=?1 AND e.owner=?2 ORDER BY e.id").map_err(storage)?;
            let mut rows = stmt.query([id, owner]).map_err(storage)?;
            while let Some(row) = rows.next().map_err(storage)? {
                let text: String = row.get(1).map_err(storage)?;
                let mut item: Entry = serde_json::from_str(&text).map_err(storage)?;
                item.label = label(item.kind, &item.label);
                entries.push(Sample {
                    turn: row.get(0).map_err(storage)?,
                    measurement: item,
                });
            }
        }
        tx.commit().map_err(storage)?;
        use sha2::{Digest, Sha256};
        let digest = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec_pretty(&entries).map_err(storage)?)
        );
        Ok(Report {
            digest,
            enabled,
            version,
            limit: LIMIT,
            entries,
        })
    }
}
impl Report {
    pub fn exported(&self, expected: &str) -> DriverResult<Vec<u8>> {
        if expected != self.digest || self.entries.is_empty() {
            return Err(err("agent_session_changed"));
        }
        serde_json::to_vec_pretty(&self.entries).map_err(storage)
    }
}
