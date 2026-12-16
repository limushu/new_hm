//! Owner-local organization and response corrections. Neither layer is part
//! of the provider conversation, an instruction, a case note or an approval.
use super::{storage, HistoryStore};
use crate::model_chat::err;
use hm_runtime::platform::DriverResult;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};

pub(super) fn initialize(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS assistant_folders(
        session TEXT NOT NULL REFERENCES sessions ON DELETE CASCADE, owner TEXT NOT NULL,
        revision TEXT NOT NULL, title TEXT, archived INTEGER NOT NULL, pinned INTEGER NOT NULL,
        PRIMARY KEY(session,owner));
        CREATE TABLE IF NOT EXISTS answer_feedback(
        seq INTEGER NOT NULL REFERENCES turns ON DELETE CASCADE,owner TEXT NOT NULL,
        revision TEXT NOT NULL, updated INTEGER NOT NULL, response TEXT,
        PRIMARY KEY(seq,owner));",
    )
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Topic {
    Accurate,
    Useful,
    Facts,
    Source,
    Scope,
    Clarity,
    Other,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Response {
    pub helpful: bool,
    pub topic: Topic,
    pub detail: String,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Rename {
        revision: Option<String>,
        title: Option<String>,
    },
    Archive {
        revision: Option<String>,
        enabled: bool,
    },
    Pin {
        revision: Option<String>,
        enabled: bool,
    },
    Feedback {
        request: String,
        revision: Option<String>,
        response: Option<Response>,
    },
    Inspect,
}

#[derive(Serialize, Debug)]
pub struct Feedback {
    pub request: String,
    pub revision: String,
    pub updated: i64,
    pub response: Option<Response>,
}
#[derive(Serialize, Debug)]
pub struct View {
    pub revision: Option<String>,
    pub title: Option<String>,
    pub archived: bool,
    pub pinned: bool,
    pub feedback: Vec<Feedback>,
}
fn changed() -> hm_runtime::platform::DriverError {
    err("agent_session_changed")
}
fn invalid() -> hm_runtime::platform::DriverError {
    err("agent_session_invalid")
}
fn view(db: &Connection, owner: &str, case: &str, session: &str) -> DriverResult<View> {
    let mut result = db
        .query_row(
            "SELECT p.revision,p.title,coalesce(p.archived,0),coalesce(p.pinned,0)
        FROM sessions s LEFT JOIN assistant_folders p ON p.session=s.id AND p.owner=?
        WHERE s.id=? AND s.case_id=?",
            params![owner, session, case],
            |r| {
                Ok(View {
                    revision: r.get(0)?,
                    title: r.get(1)?,
                    archived: r.get(2)?,
                    pinned: r.get(3)?,
                    feedback: vec![],
                })
            },
        )
        .optional()
        .map_err(storage)?
        .ok_or_else(changed)?;
    let mut q = db
        .prepare(
            "SELECT t.request_id,f.revision,f.updated,f.response FROM answer_feedback f
        JOIN turns t USING(seq) WHERE f.owner=? AND t.session_id=? ORDER BY t.seq",
        )
        .map_err(storage)?;
    let mut rows = q.query(params![owner, session]).map_err(storage)?;
    while let Some(row) = rows.next().map_err(storage)? {
        let text: Option<String> = row.get(3).map_err(storage)?;
        result.feedback.push(Feedback {
            request: row.get(0).map_err(storage)?,
            revision: row.get(1).map_err(storage)?,
            updated: row.get(2).map_err(storage)?,
            response: text
                .map(|s| serde_json::from_str(&s))
                .transpose()
                .map_err(storage)?,
        });
    }
    Ok(result)
}

impl HistoryStore {
    pub fn organize(
        &self,
        owner: &str,
        case: &str,
        session: &str,
        command: Command,
    ) -> DriverResult<View> {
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
        Self::check_owner_on(&tx, session, Some(owner))?;
        let mut current = view(&tx, owner, case, session)?;
        let next = uuid::Uuid::new_v4().to_string();
        match command {
            Command::Inspect => return Ok(current),
            Command::Feedback {
                request,
                revision,
                mut response,
            } => {
                if current
                    .feedback
                    .iter()
                    .find(|v| v.request == request)
                    .map(|v| &v.revision)
                    != revision.as_ref()
                {
                    return Err(changed());
                }
                if let Some(reply) = response.as_mut() {
                    crate::model_chat::privacy::check(&reply.detail)?;
                    reply.detail = reply.detail.trim().to_string();
                    if reply.detail.chars().count() > 2000 || reply.detail.contains('\0') {
                        return Err(invalid());
                    }
                }
                let value = response
                    .map(|item| serde_json::to_string(&item))
                    .transpose()
                    .map_err(storage)?;
                let seq:i64=tx.query_row("SELECT seq FROM turns WHERE request_id=? AND session_id=? AND state='complete'",params![request,session],|r|r.get(0)).optional().map_err(storage)?.ok_or_else(changed)?;
                tx.execute("INSERT INTO answer_feedback(seq,owner,revision,updated,response) VALUES(?,?,?,?,?)
                    ON CONFLICT(seq,owner) DO UPDATE SET revision=excluded.revision,updated=excluded.updated,response=excluded.response",
                    params![seq,owner,next,chrono::Utc::now().timestamp_millis(),value]).map_err(storage)?;
            }
            action => {
                let expected = match action {
                    Command::Rename { revision, title } => {
                        if let Some(value) = &title {
                            crate::model_chat::privacy::check(value)?;
                        }
                        current.title = title.map(|s| s.trim().to_owned());
                        if current.title.as_ref().is_some_and(|s| {
                            s.is_empty()
                                || s.chars().count() > 100
                                || s.chars().any(char::is_control)
                        }) {
                            return Err(invalid());
                        }
                        revision
                    }
                    Command::Archive { revision, enabled } => {
                        if enabled && tx.query_row("SELECT EXISTS(SELECT 1 FROM assistant_jobs WHERE session_id=?1)
                            OR EXISTS(SELECT 1 FROM assistant_inbox WHERE session=?1)
                            OR EXISTS(SELECT 1 FROM assistant_goals WHERE session=?1 AND json_extract(body,'$.rounds.ticket') IS NOT NULL
                                AND NOT EXISTS(SELECT 1 FROM assistant_attempts WHERE attempt_id=json_extract(body,'$.rounds.ticket')))",
                            [session],|r|r.get::<_,bool>(0)).map_err(storage)?{return Err(err("agent_session_busy"))}
                        current.archived = enabled;
                        revision
                    }
                    Command::Pin { revision, enabled } => {
                        current.pinned = enabled;
                        revision
                    }
                    _ => unreachable!(),
                };
                if expected != current.revision {
                    return Err(changed());
                }
                tx.execute("INSERT INTO assistant_folders(session,owner,revision,title,archived,pinned) VALUES(?,?,?,?,?,?)
                    ON CONFLICT(session,owner) DO UPDATE SET revision=excluded.revision,title=excluded.title,archived=excluded.archived,pinned=excluded.pinned",
                    params![session,owner,next,current.title,current.archived,current.pinned]).map_err(storage)?;
            }
        }
        let result = view(&tx, owner, case, session)?;
        tx.commit().map_err(storage)?;
        Ok(result)
    }
}
