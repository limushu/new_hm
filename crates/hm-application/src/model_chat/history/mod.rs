use super::{err, Finish, Scope, Thread};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Clone, Deserialize, Serialize)]
pub struct DisplayQuestion {
    pub question: String,
    pub refs: Vec<String>,
}
pub(super) struct CompletedTurn<'a> {
    pub retained: &'a [super::agent::retained::Body],
    pub round_commit: Option<super::controls::RoundCommit>,
    pub request: &'a str,
    pub display: &'a DisplayQuestion,
    pub answer: &'a str,
    pub state: Finish,
    pub submitted: &'a str,
    pub output_cursor: Option<&'a str>,
    pub output_origin: Option<&'a super::agent::ResearchConnection>,
    pub documents: &'a [String],
    pub suggestions: &'a [String],
    pub steps: &'a [super::agent::Step],
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub imported: bool,
    pub archived: bool,
    pub pinned: bool,
    pub revision: Option<String>,
    #[serde(rename = "customTitle")]
    pub custom_title: bool,
    pub id: String,
    pub case_id: String,
    pub provider: String,
    pub connection: String,
    pub title: String,
    pub updated: i64,
}
#[derive(Serialize)]
pub struct SavedTurn {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub imported: Option<import::Mark>,
    #[serde(rename = "requestId")]
    pub request_id: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub steps: Vec<super::agent::Step>,
    pub question: String,
    pub answer: String,
    pub refs: Vec<String>,
    pub state: String,
    pub receipts: std::collections::BTreeMap<String, String>,
    pub documents: Vec<String>,
    #[serde(rename = "verifiedOutputs")]
    pub verified_outputs: bool,
    #[serde(
        rename = "transferTimes",
        skip_serializing_if = "std::collections::BTreeMap::is_empty"
    )]
    pub transfer_times: std::collections::BTreeMap<String, super::documents::TransferTimes>,
    pub suggestions: Vec<String>,
    #[serde(rename = "fileIds")]
    pub file_ids: std::collections::BTreeMap<String, String>,
    #[serde(
        rename = "fileErrors",
        skip_serializing_if = "std::collections::BTreeMap::is_empty"
    )]
    pub file_errors: std::collections::BTreeMap<String, String>,
}
#[derive(Clone)]
pub struct HistoryStore {
    path: PathBuf,
}
pub(super) fn storage<E>(_: E) -> hm_runtime::platform::DriverError {
    err("model_history_unavailable")
}
pub mod activity;
pub mod import;
pub mod organize;
impl HistoryStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }
    pub(super) fn open(&self) -> DriverResult<Connection> {
        let db = Connection::open(&self.path).map_err(storage)?;
        db.execute_batch("PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,case_id TEXT NOT NULL,provider TEXT NOT NULL,connection TEXT NOT NULL,title TEXT NOT NULL,updated INTEGER NOT NULL,checkpoint TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS turns(seq INTEGER PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,request_id TEXT NOT NULL UNIQUE,question TEXT NOT NULL,answer TEXT NOT NULL,refs TEXT NOT NULL,state TEXT NOT NULL,receipts TEXT NOT NULL DEFAULT '{}');
        CREATE INDEX IF NOT EXISTS session_turns ON turns(session_id,seq);
        CREATE TABLE IF NOT EXISTS turn_outputs(seq INTEGER PRIMARY KEY REFERENCES turns(seq) ON DELETE CASCADE,submitted TEXT NOT NULL,documents TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS turn_suggestions(seq INTEGER PRIMARY KEY REFERENCES turns(seq) ON DELETE CASCADE,items TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS turn_agent_steps(seq INTEGER PRIMARY KEY REFERENCES turns(seq) ON DELETE CASCADE,steps TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS output_positions(seq INTEGER PRIMARY KEY REFERENCES turns(seq) ON DELETE CASCADE,cursor TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS turn_routes(seq INTEGER PRIMARY KEY REFERENCES turns(seq) ON DELETE CASCADE,provider TEXT NOT NULL,connection TEXT NOT NULL,cursor TEXT);
        CREATE TABLE IF NOT EXISTS output_origins(seq INTEGER PRIMARY KEY REFERENCES turns(seq) ON DELETE CASCADE,provider TEXT NOT NULL,connection TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS assistant_jobs(session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, request_id TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS assistant_attempts(
            attempt_id TEXT PRIMARY KEY, request_id TEXT NOT NULL, session_id TEXT NOT NULL,
            case_id TEXT NOT NULL, provider TEXT NOT NULL, connection TEXT NOT NULL, owner TEXT);
        CREATE INDEX IF NOT EXISTS attempts_per_request ON assistant_attempts(request_id,session_id);
        CREATE VIEW IF NOT EXISTS session_actors AS
            SELECT t.session_id, a.owner FROM turns t JOIN assistant_attempts a
            ON a.request_id=t.request_id AND a.session_id=t.session_id WHERE a.owner IS NOT NULL
            UNION ALL SELECT j.session_id, a.owner FROM assistant_jobs j JOIN assistant_attempts a
            ON a.request_id=j.request_id AND a.session_id=j.session_id WHERE a.owner IS NOT NULL
            UNION ALL SELECT session_id, json_extract(data,'$.tool_owner') FROM assistant_jobs
            WHERE json_extract(data,'$.tool_owner') IS NOT NULL;
        CREATE TABLE IF NOT EXISTS word_drafts(seq INTEGER NOT NULL REFERENCES turns(seq) ON DELETE CASCADE,name TEXT NOT NULL,digest TEXT NOT NULL,content BLOB NOT NULL,PRIMARY KEY(seq,name));
        CREATE TABLE IF NOT EXISTS output_errors(seq INTEGER NOT NULL REFERENCES turns(seq) ON DELETE CASCADE,name TEXT NOT NULL,code TEXT NOT NULL,PRIMARY KEY(seq,name));
        CREATE TABLE IF NOT EXISTS output_times(seq INTEGER NOT NULL REFERENCES turns(seq) ON DELETE CASCADE,name TEXT NOT NULL,timing TEXT NOT NULL,PRIMARY KEY(seq,name));
        CREATE TABLE IF NOT EXISTS archived_outputs(seq INTEGER NOT NULL REFERENCES turns(seq) ON DELETE CASCADE,name TEXT NOT NULL,material_id TEXT NOT NULL,PRIMARY KEY(seq,name));").map_err(storage)?;
        super::controls::initialize(&db).map_err(storage)?;
        import::initialize(&db).map_err(storage)?;
        super::board::initialize(&db).map_err(storage)?;
        super::connectors::initialize(&db).map_err(storage)?;
        super::panels::initialize(&db).map_err(storage)?;
        super::workspace::initialize(&db).map_err(storage)?;
        super::agent::retained::initialize(&db).map_err(storage)?;
        super::profile::initialize(&db).map_err(storage)?;
        organize::initialize(&db).map_err(storage)?;
        activity::initialize(&db).map_err(storage)?;
        super::grants::initialize(&db).map_err(storage)?;
        super::skills::initialize(&db).map_err(storage)?;
        super::memory::initialize(&db).map_err(storage)?;
        super::agent::evidence::ledger::initialize(&db).map_err(storage)?;
        super::actions::initialize(&db).map_err(storage)?;
        Ok(db)
    }
    /// An interactive route change must never redirect a later scheduled run.
    pub(super) fn route_changed(
        &self,
        session: &str,
        case: &str,
        provider: &str,
        connection: &str,
    ) -> DriverResult<bool> {
        self.open()?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sessions s WHERE s.id=? AND s.case_id=?
             AND (s.provider<>? OR s.connection<>?) AND EXISTS (
             SELECT 1 FROM turns t JOIN turn_routes r USING(seq) WHERE t.session_id=s.id
             AND r.provider=? AND r.connection=?))",
                params![session, case, provider, connection, provider, connection],
                |row| row.get(0),
            )
            .map_err(storage)
    }
    pub(super) fn checkpoint(&self, id: &str, scope: &Scope) -> DriverResult<Option<Thread>> {
        let db = self.open()?;
        let value:Option<String>=db.query_row("SELECT checkpoint FROM sessions WHERE id=? AND case_id=? AND provider=? AND connection=?",params![id,scope.case_id,scope.provider,scope.connection],|r|r.get(0)).optional().map_err(storage)?;
        let Some(value) = value else { return Ok(None) };
        Self::decode_checkpoint(&db, id, &value).map(Some)
    }
    pub(super) fn decode_checkpoint(
        db: &Connection,
        id: &str,
        value: &str,
    ) -> DriverResult<Thread> {
        let mut thread: Thread = serde_json::from_str(value).map_err(storage)?;
        if thread.earlier_turns.is_none() && thread.past.len() == super::context::HISTORY_TURNS {
            let count: i64 = db
                .query_row(
                    "SELECT count(*) FROM turns WHERE session_id=?",
                    [id],
                    |row| row.get(0),
                )
                .map_err(storage)?;
            thread.earlier_turns = Some(
                usize::try_from(count)
                    .map_err(storage)?
                    .saturating_sub(thread.past.len()),
            );
        }
        thread.restore_briefs();
        Ok(thread)
    }
    pub(super) fn append(
        &self,
        id: &str,
        thread: &Thread,
        turn: CompletedTurn<'_>,
    ) -> DriverResult<()> {
        let CompletedTurn {
            retained,
            round_commit,
            request,
            display,
            answer,
            state,
            submitted,
            output_cursor,
            output_origin,
            documents,
            suggestions,
            steps,
        } = turn;
        let mut db = self.open()?;
        let tx = db.transaction().map_err(storage)?;
        let title = display
            .question
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(60)
            .collect::<String>();
        let when = chrono::Utc::now().timestamp_millis();
        tx.execute("INSERT INTO sessions(id,case_id,provider,connection,title,updated,checkpoint) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,checkpoint=excluded.checkpoint",
          params![id,thread.scope.case_id,thread.scope.provider,thread.scope.connection,title,when,serde_json::to_string(thread).map_err(storage)?]).map_err(storage)?;
        tx.execute("INSERT INTO turns(session_id,request_id,question,answer,refs,state) VALUES(?,?,?,?,?,?)",params![id,request,display.question,answer,serde_json::to_string(&display.refs).map_err(storage)?,if state==Finish::Length{"length"}else{"complete"}]).map_err(storage)?;
        let seq = tx.last_insert_rowid();
        for item in retained {
            item.persist(&tx, seq)?;
        }
        if let Some(round) = round_commit {
            round.save(&tx, id)?;
        }
        if let Some(origin) = output_origin.filter(|_| !documents.is_empty()) {
            tx.execute(
                "INSERT INTO output_origins(seq,provider,connection) VALUES(?,?,?)",
                params![seq, origin.provider, origin.connection],
            )
            .map_err(storage)?;
        }
        if !steps.is_empty() {
            tx.execute(
                "INSERT INTO turn_agent_steps(seq,steps) VALUES(?,?)",
                params![seq, serde_json::to_string(steps).map_err(storage)?],
            )
            .map_err(storage)?;
        }
        if let Some(cursor) = output_cursor.filter(|_| !documents.is_empty()) {
            tx.execute(
                "INSERT INTO output_positions(seq,cursor) VALUES(?,?)",
                params![seq, cursor],
            )
            .map_err(storage)?;
        }
        if !suggestions.is_empty() {
            tx.execute(
                "INSERT INTO turn_suggestions(seq,items) VALUES(?,?)",
                params![seq, serde_json::to_string(suggestions).map_err(storage)?],
            )
            .map_err(storage)?;
        }
        tx.execute(
            "INSERT INTO turn_outputs(seq,submitted,documents) VALUES(?,?,?)",
            params![
                seq,
                submitted,
                serde_json::to_string(documents).map_err(storage)?
            ],
        )
        .map_err(storage)?;
        tx.execute(
            "DELETE FROM assistant_inbox WHERE session=? AND id=? AND mode='queue'",
            params![id, request],
        )
        .map_err(storage)?;
        tx.execute(
            "DELETE FROM assistant_jobs WHERE session_id=? AND request_id=?",
            params![id, request],
        )
        .map_err(storage)?;
        tx.commit().map_err(storage)
    }
    /// Only committed turns and live jobs confer ownership. Failed attempts
    /// cannot claim a session. Older unlabelled rows stay in this workspace.
    pub(super) fn check_owner_on(
        db: &Connection,
        id: &str,
        owner: Option<&str>,
    ) -> DriverResult<()> {
        let denied: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM conversation_owners WHERE session_id=? AND owner IS NOT ?)",
                params![id, owner],
                |r| r.get(0),
            )
            .map_err(storage)?;
        if denied {
            return Err(err("sync_account_changed"));
        }
        Ok(())
    }

    pub(super) fn check_session_owner(&self, id: &str, owner: Option<&str>) -> DriverResult<()> {
        Self::check_owner_on(&self.open()?, id, owner)
    }

    pub fn list_for_owner(&self, owner: &str) -> DriverResult<Vec<Session>> {
        let db = self.open()?;
        let mut query=db.prepare("SELECT s.id,s.case_id,s.provider,s.connection,coalesce(p.title,s.title),s.updated,
            p.revision,coalesce(p.pinned,0),coalesce(p.archived,0),p.title IS NOT NULL,
            EXISTS(SELECT 1 FROM imported_conversations i WHERE i.session=s.id) FROM sessions s
            LEFT JOIN assistant_folders p ON p.session=s.id AND p.owner=?1
            WHERE NOT EXISTS(SELECT 1 FROM conversation_owners a WHERE a.session_id=s.id AND a.owner IS NOT ?1)
            ORDER BY s.updated DESC,s.rowid DESC").map_err(storage)?;
        let rows = query
            .query_map([owner], |r| {
                Ok(Session {
                    id: r.get(0)?,
                    case_id: r.get(1)?,
                    provider: r.get(2)?,
                    connection: r.get(3)?,
                    title: super::privacy::display(r.get(4)?),
                    updated: r.get(5)?,
                    revision: r.get(6)?,
                    pinned: r.get(7)?,
                    archived: r.get(8)?,
                    custom_title: r.get(9)?,
                    imported: r.get(10)?,
                })
            })
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }
    pub(super) fn message_draft(
        &self,
        session: &str,
        draft: &str,
    ) -> DriverResult<super::agent::MessageDraft> {
        let db = self.open()?;
        let json: Option<String> = db.query_row("SELECT json_extract(step.value,'$.message') FROM turn_agent_steps a JOIN turns t USING(seq),json_each(a.steps) step WHERE t.session_id=? AND json_extract(step.value,'$.message.id')=? LIMIT 1",
            [session,draft],|r|r.get(0)).optional().map_err(storage)?;
        serde_json::from_str(&json.ok_or_else(|| err("agent_message_missing"))?).map_err(storage)
    }
    /// Use the persisted step at this exact turn. An index miss or a turn
    /// with no steps must not resolve to a later entry in the conversation.
    pub(super) fn case_step(
        &self,
        case: &str,
        session: &str,
        turn: usize,
        step: usize,
    ) -> DriverResult<super::agent::Step> {
        let data: Option<String> = self
            .open()?
            .query_row(
                "SELECT a.steps FROM turns t JOIN sessions s ON s.id=t.session_id
             LEFT JOIN turn_agent_steps a ON a.seq=t.seq
             WHERE s.id=? AND s.case_id=? ORDER BY t.seq LIMIT 1 OFFSET ?",
                params![session, case, i64::try_from(turn).map_err(storage)?],
                |row| row.get(0),
            )
            .optional()
            .map_err(storage)?
            .flatten();
        let missing = || err("model_thread_changed");
        let steps: Vec<super::agent::Step> =
            serde_json::from_str(&data.ok_or_else(missing)?).map_err(storage)?;
        steps.into_iter().nth(step).ok_or_else(missing)
    }

    pub(super) fn turns(&self, id: &str) -> DriverResult<Vec<SavedTurn>> {
        let db = self.open()?;
        let mut query=db.prepare("SELECT question,answer,refs,state,receipts,documents,
            (SELECT json_group_object(a.name,a.material_id) FROM archived_outputs a WHERE a.seq=turns.seq),coalesce((SELECT provider FROM turn_routes WHERE seq=turns.seq),s.provider),
            (SELECT items FROM turn_suggestions WHERE seq=turns.seq),
            (SELECT steps FROM turn_agent_steps WHERE seq=turns.seq),
            (SELECT json_group_object(e.name,e.code) FROM output_errors e WHERE e.seq=turns.seq),
            (SELECT json_group_object(t.name,json(t.timing)) FROM output_times t WHERE t.seq=turns.seq), request_id,
            (SELECT origin FROM imported_turns i WHERE i.seq=turns.seq)
            FROM turns JOIN sessions s ON s.id=turns.session_id LEFT JOIN turn_outputs USING(seq)
            WHERE session_id=? ORDER BY seq").map_err(storage)?;
        let rows = query
            .query_map([id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, Option<String>>(8)?,
                    r.get::<_, Option<String>>(9)?,
                    r.get::<_, String>(10)?,
                    r.get::<_, String>(11)?,
                    r.get::<_, String>(12)?,
                    r.get::<_, Option<String>>(13)?,
                ))
            })
            .map_err(storage)?;
        rows.map(|row| {
            let (
                question,
                answer,
                refs,
                state,
                receipts,
                documents,
                files,
                provider,
                suggestions,
                steps,
                file_errors,
                times,
                request_id,
                imported,
            ) = row.map_err(storage)?;
            let verified_outputs = documents.is_some();
            let documents = match documents {
                Some(json) => serde_json::from_str(&json).map_err(storage)?,
                None if imported.is_none() && provider == "zhihe-main" => {
                    super::documents::legacy_names(&answer)
                }
                None => vec![],
            };
            Ok(SavedTurn {
                imported: imported
                    .map(|json| serde_json::from_str(&json))
                    .transpose()
                    .map_err(storage)?,
                request_id,
                steps: steps
                    .map(|s| serde_json::from_str(&s))
                    .transpose()
                    .map_err(storage)?
                    .unwrap_or_default(),
                question: super::privacy::display(question),
                answer: super::privacy::display(answer),
                refs: serde_json::from_str(&refs).map_err(storage)?,
                state,
                receipts: serde_json::from_str(&receipts).map_err(storage)?,
                documents,
                verified_outputs,
                transfer_times: serde_json::from_str(&times).map_err(storage)?,
                suggestions: suggestions
                    .map(|v| serde_json::from_str(&v))
                    .transpose()
                    .map_err(storage)?
                    .unwrap_or_default(),
                file_ids: serde_json::from_str(&files).map_err(storage)?,
                file_errors: serde_json::from_str(&file_errors).map_err(storage)?,
            })
        })
        .collect()
    }
    pub(super) fn record_output(
        &self,
        session: &str,
        turn: usize,
        name: &str,
        id: &str,
    ) -> DriverResult<String> {
        let mut db = self.open()?;
        let tx = db.transaction().map_err(storage)?;
        let seq: i64 = tx
            .query_row(
                "SELECT seq FROM turns WHERE session_id=? ORDER BY seq LIMIT 1 OFFSET ?",
                params![session, i64::try_from(turn).map_err(storage)?],
                |r| r.get(0),
            )
            .map_err(storage)?;
        let count=tx.execute("INSERT INTO archived_outputs(seq,name,material_id) VALUES(?,?,?) ON CONFLICT(seq,name) DO UPDATE SET material_id=excluded.material_id",params![seq,name,id]).map_err(storage)?;
        if count != 1 {
            return Err(err("model_history_unavailable"));
        }
        tx.execute(
            "DELETE FROM output_errors WHERE seq=? AND name=?",
            params![seq, name],
        )
        .map_err(storage)?;
        tx.commit().map_err(storage)?;
        Ok(id.into())
    }
    pub(super) fn record_output_error(
        &self,
        session: &str,
        turn: usize,
        name: &str,
        code: &str,
    ) -> DriverResult<()> {
        self.open()?.execute("INSERT INTO output_errors(seq,name,code) SELECT seq,?2,?3 FROM (SELECT seq FROM turns WHERE session_id=?1 ORDER BY seq LIMIT 1 OFFSET ?4) t WHERE NOT EXISTS(SELECT 1 FROM archived_outputs a WHERE a.seq=t.seq AND a.name=?2) ON CONFLICT(seq,name) DO UPDATE SET code=excluded.code",params![session,name,code,i64::try_from(turn).map_err(storage)?]).map_err(storage)?;
        Ok(())
    }
    pub(super) fn record_transfer_times(
        &self,
        session: &str,
        turn: usize,
        name: &str,
        times: &super::documents::TransferTimes,
    ) -> DriverResult<()> {
        let data = serde_json::to_string(times).map_err(storage)?;
        self.open()?.execute("INSERT INTO output_times(seq,name,timing) SELECT seq,?2,?3 FROM (SELECT seq FROM turns WHERE session_id=?1 ORDER BY seq LIMIT 1 OFFSET ?4) WHERE true ON CONFLICT(seq,name) DO UPDATE SET timing=excluded.timing", params![session,name,data,i64::try_from(turn).map_err(storage)?]).map_err(storage)?;
        Ok(())
    }
    pub(super) fn source(
        &self,
        case: &str,
        id: &str,
        ordinal: usize,
        name: &str,
    ) -> DriverResult<(super::Thread, super::documents::Source)> {
        let db = self.open()?;
        let row = db.query_row("SELECT s.checkpoint,coalesce(o.submitted,t.question),t.answer,CASE WHEN EXISTS(SELECT 1 FROM imported_turns i WHERE i.seq=t.seq) THEN '[]' ELSE o.documents END,p.cursor,g.provider,g.connection
            FROM turns t JOIN sessions s ON s.id=t.session_id LEFT JOIN turn_outputs o ON o.seq=t.seq
            LEFT JOIN output_positions p ON p.seq=t.seq LEFT JOIN output_origins g ON g.seq=t.seq
            WHERE s.id=? AND s.case_id=? ORDER BY t.seq LIMIT 1 OFFSET ?",params![id,case,i64::try_from(ordinal).map_err(storage)?], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,Option<String>>(3)?,r.get::<_,Option<String>>(4)?,r.get::<_,Option<String>>(5)?,r.get::<_,Option<String>>(6)?))).optional().map_err(storage)?.ok_or_else(||err("model_thread_changed"))?;
        let mut thread: super::Thread = serde_json::from_str(&row.0).map_err(storage)?;
        if let Some((provider, connection, cursor)) = db
            .query_row(
                "SELECT r.provider,r.connection,r.cursor FROM turn_routes r WHERE r.seq=(
             SELECT seq FROM turns WHERE session_id=? ORDER BY seq LIMIT 1 OFFSET ?)",
                params![id, i64::try_from(ordinal).map_err(storage)?],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(storage)?
        {
            thread.scope.provider = provider;
            thread.scope.connection = connection;
            thread.cursor = cursor;
            thread.model = None;
        }
        // Old releases kept the answer but lost the file cards. The driver will additionally
        // verify the card in the original turn before allowing the download.
        let known = match row.3 {
            Some(json) => serde_json::from_str::<Vec<String>>(&json)
                .map_err(storage)?
                .iter()
                .any(|file| file == name),
            None => super::documents::legacy_names(&row.2)
                .iter()
                .any(|file| file == name),
        };
        if thread.scope.case_id != case || !known {
            return Err(err("model_document_missing"));
        }
        let source = super::documents::Source {
            origin: row.5.zip(row.6).map(|(provider, connection)| {
                super::agent::ResearchConnection {
                    provider,
                    connection,
                }
            }),
            case_id: case.into(),
            pinned: row.4.is_some(),
            cursor: row.4.or_else(|| thread.cursor.clone()).unwrap_or_default(),
            question: row.1,
            ordinal,
            name: name.into(),
        };
        Ok((thread, source))
    }
    pub(crate) fn case_session(&self, case: &str, id: &str) -> DriverResult<String> {
        self.open()?
            .query_row(
                "SELECT title FROM sessions WHERE case_id=? AND id=?",
                params![case, id],
                |r| r.get(0),
            )
            .optional()
            .map_err(storage)?
            .ok_or_else(|| err("model_thread_changed"))
    }
    pub(super) fn word_draft(
        &self,
        case: &str,
        id: &str,
        turn: usize,
        name: &str,
    ) -> DriverResult<Option<Vec<u8>>> {
        self.source(case, id, turn, name)?;
        self.open()?.query_row("SELECT content FROM word_drafts WHERE name=? AND seq=(SELECT seq FROM turns WHERE session_id=? ORDER BY seq LIMIT 1 OFFSET ?)", params![name,id,i64::try_from(turn).map_err(storage)?],|r|r.get(0)).optional().map_err(storage)
    }
    pub(super) fn save_word_draft(
        &self,
        case: &str,
        id: &str,
        turn: usize,
        name: &str,
        expected: Option<&str>,
        bytes: &[u8],
    ) -> DriverResult<()> {
        use sha2::{Digest, Sha256};
        self.source(case, id, turn, name)?;
        let db = self.open()?;
        let ordinal = i64::try_from(turn).map_err(storage)?;
        let seq: i64 = db
            .query_row(
                "SELECT seq FROM turns WHERE session_id=? ORDER BY seq LIMIT 1 OFFSET ?",
                params![id, ordinal],
                |r| r.get(0),
            )
            .map_err(storage)?;
        let digest = format!("{:x}", Sha256::digest(bytes));
        if let Some(expected) = expected {
            let n = db
                .execute(
                    "UPDATE word_drafts SET digest=?,content=? WHERE seq=? AND name=? AND digest=?",
                    params![digest, bytes, seq, name, expected],
                )
                .map_err(storage)?;
            if n != 1 {
                return Err(err("word_comment_changed"));
            }
        } else {
            db.execute("INSERT INTO word_drafts(seq,name,digest,content) VALUES(?,?,?,?) ON CONFLICT(seq,name) DO NOTHING",params![seq,name,digest,bytes]).map_err(storage)?;
        }
        Ok(())
    }
    pub(super) fn record_word_edit(&self, id: &str, turn: usize, digest: &str) -> DriverResult<()> {
        let count=self.open()?.execute("UPDATE turns SET receipts=json_set(receipts,'$.word_edit',?) WHERE seq=(SELECT seq FROM turns WHERE session_id=? ORDER BY seq LIMIT 1 OFFSET ?)",params![digest,id,i64::try_from(turn).map_err(storage)?]).map_err(storage)?;
        if count != 1 {
            return Err(err("model_history_unavailable"));
        }
        Ok(())
    }
    pub(super) fn word_decision(
        &self,
        case: &str,
        id: &str,
        turn: usize,
        step: &super::agent::EditProposal,
        confirmation: Option<(&str, &str, &str)>,
    ) -> DriverResult<()> {
        use super::actions::{decide, Consent, WORD};
        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(storage)?;
        let (seq, request): (i64, String) = tx
            .query_row(
                "SELECT t.seq,t.request_id FROM turns t JOIN sessions s ON t.session_id=s.id
             WHERE s.id=?1 AND s.case_id=?2 ORDER BY t.seq LIMIT 1 OFFSET ?3",
                params![id, case, i64::try_from(turn).map_err(storage)?],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(storage)?;
        let (selection, author, expected) = confirmation.unwrap_or_default();
        let consent = if confirmation.is_some() {
            Consent::Confirm
        } else {
            Consent::Reject
        };
        decide(
            &tx,
            WORD,
            &request,
            &[
                case,
                id,
                &step.material,
                &step.digest,
                selection,
                author,
                expected,
            ],
            consent,
        )
        .map_err(|_| err("agent_action_changed"))?;
        let changed = if confirmation.is_some() {
            tx.execute(
            "UPDATE turns SET receipts=json_set(receipts,'$.word_selection',?1,'$.word_author',?2,'$.word_expected',?3)
             WHERE seq=?4 AND json_extract(receipts,'$.word_rejected') IS NULL
               AND (json_extract(receipts,'$.word_selection') IS NULL OR json_extract(receipts,'$.word_selection')=?1)
               AND (json_extract(receipts,'$.word_author') IS NULL OR json_extract(receipts,'$.word_author')=?2)
               AND (json_extract(receipts,'$.word_expected') IS NULL OR json_extract(receipts,'$.word_expected')=?3)",
                params![selection, author, expected, seq],
            )
        } else {
            tx.execute(
                "UPDATE turns SET receipts=json_set(receipts,'$.word_rejected','rejected')
            WHERE seq=? AND json_extract(receipts,'$.word_selection') IS NULL
            AND json_extract(receipts,'$.word_edit') IS NULL",
                [seq],
            )
        }.map_err(storage)?;
        if changed != 1 {
            return Err(err("agent_action_changed"));
        }
        tx.commit().map_err(storage)
    }

    pub(super) fn reject_word_edit(&self, case: &str, id: &str, turn: usize) -> DriverResult<()> {
        self.case_session(case, id)?;
        let turns = self.turns(id)?;
        let proposal = turns
            .get(turn)
            .and_then(|t| t.steps.iter().find_map(|s| s.edit.as_ref()))
            .ok_or_else(|| err("word_edit_anchor"))?;
        self.word_decision(case, id, turn, proposal, None)
    }
}
