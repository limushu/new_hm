use super::{err, Finish, Scope, Thread};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Clone, Deserialize)]
pub struct DisplayQuestion {
    pub question: String,
    pub refs: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub case_id: String,
    pub provider: String,
    pub connection: String,
    pub title: String,
    pub updated: i64,
}
#[derive(Serialize)]
pub struct SavedTurn {
    pub question: String,
    pub answer: String,
    pub refs: Vec<String>,
    pub state: String,
    pub receipts: std::collections::BTreeMap<String, String>,
}
pub struct HistoryStore {
    path: PathBuf,
}
fn storage<E>(_: E) -> hm_runtime::platform::DriverError {
    err("model_history_unavailable")
}
impl HistoryStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }
    fn open(&self) -> DriverResult<Connection> {
        let db = Connection::open(&self.path).map_err(storage)?;
        db.execute_batch("PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,case_id TEXT NOT NULL,provider TEXT NOT NULL,connection TEXT NOT NULL,title TEXT NOT NULL,updated INTEGER NOT NULL,checkpoint TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS turns(seq INTEGER PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,request_id TEXT NOT NULL UNIQUE,question TEXT NOT NULL,answer TEXT NOT NULL,refs TEXT NOT NULL,state TEXT NOT NULL,receipts TEXT NOT NULL DEFAULT '{}');
        CREATE INDEX IF NOT EXISTS session_turns ON turns(session_id,seq);").map_err(storage)?;
        Ok(db)
    }
    pub(super) fn checkpoint(&self, id: &str, scope: &Scope) -> DriverResult<Option<Thread>> {
        let value:Option<String>=self.open()?.query_row("SELECT checkpoint FROM sessions WHERE id=? AND case_id=? AND provider=? AND connection=?",params![id,scope.case_id,scope.provider,scope.connection],|r|r.get(0)).optional().map_err(storage)?;
        value
            .map(|s| serde_json::from_str(&s).map_err(storage))
            .transpose()
    }
    pub(super) fn contains_request(&self, id: &str) -> DriverResult<bool> {
        self.open()?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM turns WHERE request_id=?)",
                [id],
                |row| row.get(0),
            )
            .map_err(storage)
    }
    pub(super) fn append(
        &self,
        id: &str,
        thread: &Thread,
        request: &str,
        display: &DisplayQuestion,
        answer: &str,
        state: Finish,
    ) -> DriverResult<()> {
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
        tx.commit().map_err(storage)
    }
    pub fn list(&self) -> DriverResult<Vec<Session>> {
        let db = self.open()?;
        let mut query=db.prepare("SELECT id,case_id,provider,connection,title,updated FROM sessions ORDER BY updated DESC,rowid DESC").map_err(storage)?;
        let rows = query
            .query_map([], |r| {
                Ok(Session {
                    id: r.get(0)?,
                    case_id: r.get(1)?,
                    provider: r.get(2)?,
                    connection: r.get(3)?,
                    title: r.get(4)?,
                    updated: r.get(5)?,
                })
            })
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }
    pub fn turns(&self, id: &str) -> DriverResult<Vec<SavedTurn>> {
        let db = self.open()?;
        let mut query=db.prepare("SELECT question,answer,refs,state,receipts FROM turns WHERE session_id=? ORDER BY seq").map_err(storage)?;
        let rows = query
            .query_map([id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get(1)?,
                    r.get::<_, String>(2)?,
                    r.get(3)?,
                    r.get::<_, String>(4)?,
                ))
            })
            .map_err(storage)?;
        rows.map(|row| {
            let (question, answer, refs, state, receipts) = row.map_err(storage)?;
            Ok(SavedTurn {
                question,
                answer,
                refs: serde_json::from_str(&refs).map_err(storage)?,
                state,
                receipts: serde_json::from_str(&receipts).map_err(storage)?,
            })
        })
        .collect()
    }
    pub fn receipt(&self, id: &str, turn: usize, kind: &str) -> DriverResult<()> {
        let (path, label) = match kind {
            "task" => ("$.task", "已添加到本案待办"),
            "record" => ("$.record", "已存为工作记录"),
            _ => return Err(err("research_arguments_invalid")),
        };
        let changed=self.open()?.execute("UPDATE turns SET receipts=json_set(receipts,?,?) WHERE seq=(SELECT seq FROM turns WHERE session_id=? ORDER BY seq LIMIT 1 OFFSET ?)",params![path,label,id,i64::try_from(turn).map_err(storage)?]).map_err(storage)?;
        if changed == 0 {
            return Err(err("model_history_unavailable"));
        }
        Ok(())
    }
}
