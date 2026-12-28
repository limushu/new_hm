//! Local task identity and receipts. One request survives multiple attempts.
//! Content lives exclusively in turns and assistant_jobs. Never infer a result
//! from the last reply in a session or from a driver's transient UI state.
use crate::model_chat::{err, history::HistoryStore, Finish, Input, Reply};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, Connection, OptionalExtension};

impl HistoryStore {
    pub(in crate::model_chat) fn claim_attempt(
        &self,
        input: &Input,
        session: &str,
    ) -> DriverResult<Option<crate::model_chat::controls::Goal>> {
        let mut connection = self.open()?;
        let db = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(crate::model_chat::history::storage)?;
        let round = crate::model_chat::controls::check_queue(&db, input, session)?;
        // The SELECT and INSERT are one SQLite write. Older clients have
        // receipts but no attempt rows. A pending receipt is not a new turn.
        let inserted = db.execute(
            "INSERT INTO assistant_attempts(attempt_id, request_id, session_id, case_id, provider, connection, owner)
             SELECT ?1, COALESCE(?2,?1), ?3, ?4, ?5, ?6, ?7
             WHERE NOT EXISTS(SELECT 1 FROM turns WHERE request_id=?1)
               AND NOT EXISTS(SELECT 1 FROM assistant_jobs WHERE request_id=?1)
               AND (?2 IS NULL OR EXISTS(
                    SELECT 1 FROM assistant_jobs WHERE request_id=?2 AND session_id=?3))
             ON CONFLICT(attempt_id) DO NOTHING",
            params![input.request_id, input.collect_request_id, session, input.case_id,
                input.provider, input.connection, input.tool_owner],
        ).map_err(|_| err("model_history_unavailable"))?;
        if inserted != 1 {
            return Err(err("model_request_repeated"));
        }
        db.commit().map_err(crate::model_chat::history::storage)?;
        Ok(round)
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Progress {
    Waiting,
    Receiving,
    Complete,
    Length,
}
impl Progress {
    /// A successful model response alone does not prove that a user can
    /// resume the conversation or access the result.
    pub(crate) fn from_reply(reply: &Reply) -> DriverResult<Option<Self>> {
        let progress = match reply.state {
            Finish::Complete => Self::Complete,
            Finish::Length => Self::Length,
            Finish::Waiting => Self::Waiting,
            Finish::Stopped => return Ok(None),
        };
        if reply.conversation_id.as_deref().is_none_or(str::is_empty)
            || reply.history_saved == Some(false)
            || (reply.state != Finish::Waiting && reply.history_saved != Some(true))
        {
            return Err(err("model_history_unavailable"));
        }
        Ok(Some(progress))
    }

    pub(crate) fn key(self) -> &'static str {
        match self {
            Self::Waiting => "waiting",
            Self::Receiving => "receiving",
            Self::Complete => "complete",
            Self::Length => "length",
        }
    }
}

pub(crate) struct Receipt {
    pub session: String,
    pub progress: Progress,
}

#[derive(Clone, Copy)]
pub(crate) struct RequestScope<'a> {
    pub id: &'a str,
    pub owner: &'a str,
    pub case_id: &'a str,
    pub provider: &'a str,
    pub connection: &'a str,
    pub session: Option<&'a str>,
}

/// A single connection for a batch of receipt lookups. No prompts, document
/// bodies, provider cursors or credentials cross the scheduler boundary.
pub(crate) struct Receipts(Connection);
impl HistoryStore {
    pub(crate) fn receipts(&self) -> DriverResult<Receipts> {
        self.open().map(Receipts)
    }
}
impl Receipts {
    pub(crate) fn get(&self, scope: RequestScope<'_>) -> rusqlite::Result<Option<Receipt>> {
        Self::get_on(&self.0, scope)
    }
    pub(in crate::model_chat) fn get_on(
        db: &Connection,
        scope: RequestScope<'_>,
    ) -> rusqlite::Result<Option<Receipt>> {
        let mut stmt = db.prepare_cached(
            "WITH evidence(session, phase, seq) AS (
               SELECT session_id, state, seq FROM turns WHERE request_id=?1
               UNION ALL
               SELECT session_id, CASE WHEN json_extract(data,'$.view.interaction') IS NULL
                        THEN 'receiving' ELSE 'waiting' END, NULL
               FROM assistant_jobs WHERE request_id=?1 AND json_extract(data,'$.tool_owner')=?2
             )
             SELECT s.id, e.phase FROM evidence e JOIN sessions s ON s.id=e.session
             LEFT JOIN turn_routes r ON r.seq=e.seq
             LEFT JOIN assistant_attempts a ON a.attempt_id=?1
             WHERE s.case_id=?3 AND COALESCE(r.provider,s.provider)=?4 AND COALESCE(r.connection,s.connection)=?5
               AND (?6 IS NULL OR s.id=?6)
               AND ((a.request_id=?1 AND a.owner=?2 AND a.session_id=s.id
                     AND a.case_id=?3 AND a.provider=?4 AND a.connection=?5)
                 OR (a.attempt_id IS NULL AND s.id=?6))",
        )?;
        stmt.query_row(
            params![
                scope.id,
                scope.owner,
                scope.case_id,
                scope.provider,
                scope.connection,
                scope.session
            ],
            |row| {
                let raw: String = row.get(1)?;
                let progress = match raw.as_str() {
                    "complete" => Progress::Complete,
                    "length" => Progress::Length,
                    "receiving" => Progress::Receiving,
                    "waiting" => Progress::Waiting,
                    _ => return Err(rusqlite::Error::InvalidQuery),
                };
                Ok(Receipt {
                    session: row.get(0)?,
                    progress,
                })
            },
        )
        .optional()
    }
}
