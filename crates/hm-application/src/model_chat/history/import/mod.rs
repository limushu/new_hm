//! Import personal exports as local text only. Explicitly quoting a passage
//! is separate from loading history, sharing it, or granting an operation.
mod format;

use super::{storage, HistoryStore};
use crate::model_chat::{err, ModelChat, Scope, Thread};
use hm_runtime::platform::{Document, DocumentDriver, DriverResult};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    io::Read,
    time::{Duration, Instant},
};
use uuid::Uuid;

const MAX_FILE: u64 = 32 * 1024 * 1024;
pub(super) fn initialize(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS imported_conversations(
       session TEXT PRIMARY KEY REFERENCES sessions ON DELETE CASCADE,
       owner TEXT NOT NULL, case_id TEXT NOT NULL, fingerprint TEXT NOT NULL, digest TEXT NOT NULL,
       UNIQUE(owner,case_id,fingerprint));
       CREATE TABLE IF NOT EXISTS imported_turns(
         seq INTEGER PRIMARY KEY REFERENCES turns ON DELETE CASCADE,origin TEXT NOT NULL);
       CREATE VIEW IF NOT EXISTS conversation_owners AS
          SELECT session_id,owner FROM assistant_session_owners UNION ALL SELECT session,owner FROM imported_conversations;")
}
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Origin {
    Deepseek,
    Messages,
}
#[derive(Serialize, Deserialize)]
pub struct Mark {
    pub kind: Origin,
    pub at: Option<String>,
    pub digest: String,
}
#[derive(Serialize)]
struct Pair {
    question: String,
    answer: String,
    at: Option<String>,
}
struct Import {
    title: String,
    origin: Origin,
    omitted: usize,
    pairs: Vec<Pair>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub title: String,
    pub kind: Origin,
    pub turns: usize,
    pub omitted: usize,
    pub question: String,
    pub ending: String,
    pub date: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub ticket: String,
    pub file: String,
    pub digest: String,
    pub bytes: usize,
    pub expanded: u64,
    pub sessions: Vec<Item>,
    pub skipped: usize,
}
pub(in crate::model_chat) struct Staged {
    owner: String,
    scope: Scope,
    start: Instant,
    ticket: String,
    document: Box<dyn Document>,
    digest: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Confirm {
    pub ticket: String,
    pub provider: String,
    pub connection: String,
    pub selected: Vec<usize>,
}
#[derive(Serialize)]
pub struct Imported {
    pub added: usize,
    pub duplicates: usize,
}

fn stale() -> hm_runtime::platform::DriverError {
    err("chat_import_changed")
}
fn read(file: &mut dyn Document) -> DriverResult<(Vec<u8>, String)> {
    let mut bytes = vec![];
    file.open()?
        .take(MAX_FILE + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| err("document_read_failed"))?;
    if bytes.len() as u64 > MAX_FILE {
        return Err(err("chat_import_size"));
    }
    let digest = format!("{:x}", Sha256::digest(&bytes));
    Ok((bytes, digest))
}

impl ModelChat {
    pub fn preview_archive(
        &self,
        owner: &str,
        case: &str,
        provider: &str,
        connection: &str,
        driver: &dyn DocumentDriver,
        verify: impl FnOnce() -> DriverResult<()>,
    ) -> DriverResult<Option<Preview>> {
        if owner.is_empty()
            || Uuid::parse_str(case).is_err()
            || connection.is_empty()
            || connection.len() > 512
            || !self.driver(provider)?.capabilities().installed
        {
            return Err(stale());
        }
        let Some(mut files) = driver.pick("选择会话导出包", false)? else {
            return Ok(None);
        };
        if files.len() != 1 {
            return Err(err("chat_import_invalid"));
        }
        let mut document = files.pop().ok_or_else(stale)?;
        let (bytes, digest) = read(document.as_mut())?;
        let file = document
            .name()
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or("")
            .to_owned();
        let parsed = format::parse(&file, &bytes)?;
        let items = parsed
            .sessions
            .iter()
            .map(|s| {
                let last = s
                    .pairs
                    .last()
                    .expect("parsed conversations have text pairs");
                let ending = last
                    .answer
                    .chars()
                    .rev()
                    .take(150)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect();
                Item {
                    title: s.title.clone(),
                    kind: s.origin,
                    turns: s.pairs.len(),
                    omitted: s.omitted,
                    question: s.pairs[0].question.chars().take(150).collect(),
                    ending,
                    date: last.at.clone(),
                }
            })
            .collect();
        let ticket = Uuid::new_v4().to_string();
        verify()?;
        let scope = Scope {
            case_id: case.into(),
            provider: provider.into(),
            connection: connection.into(),
        };
        *self.archive.lock().map_err(storage)? = Some(Staged {
            ticket: ticket.clone(),
            scope,
            owner: owner.into(),
            start: Instant::now(),
            document,
            digest: digest.clone(),
        });
        Ok(Some(Preview {
            ticket,
            file,
            digest,
            bytes: bytes.len(),
            expanded: parsed.expanded,
            sessions: items,
            skipped: parsed.skipped,
        }))
    }
    pub fn release_archive(&self, owner: &str, case: &str, ticket: &str) -> DriverResult<()> {
        let mut current = self.archive.lock().map_err(storage)?;
        if current
            .as_ref()
            .is_some_and(|s| s.owner == owner && s.scope.case_id == case && s.ticket == ticket)
        {
            current.take();
        }
        Ok(())
    }
    pub fn import_archive(
        &self,
        owner: &str,
        case: &str,
        request: Confirm,
        verify: impl FnOnce() -> DriverResult<()>,
    ) -> DriverResult<Imported> {
        let mut guard = self.archive.lock().map_err(storage)?;
        let stage = guard
            .as_mut()
            .filter(|s| {
                s.ticket == request.ticket
                    && s.owner == owner
                    && s.scope.case_id == case
                    && s.scope.provider == request.provider
                    && s.scope.connection == request.connection
            })
            .ok_or_else(stale)?;
        if stage.start.elapsed() > Duration::from_secs(1200) {
            guard.take();
            return Err(stale());
        }
        let (bytes, digest) = read(stage.document.as_mut())?;
        if digest != stage.digest {
            guard.take();
            return Err(stale());
        }
        let parsed = format::parse(stage.document.name(), &bytes)?;
        let indices = request.selected.iter().copied().collect::<BTreeSet<_>>();
        if indices.is_empty()
            || indices.len() != request.selected.len()
            || indices.iter().any(|&index| index >= parsed.sessions.len())
        {
            return Err(stale());
        }
        verify()?;
        let result = self
            .history()?
            .commit_import(stage, &parsed.sessions, &indices)?;
        guard.take();
        Ok(result)
    }
}
impl HistoryStore {
    fn commit_import(
        &self,
        stage: &Staged,
        sessions: &[Import],
        selected: &BTreeSet<usize>,
    ) -> DriverResult<Imported> {
        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let mut added = 0;
        let now = chrono::Utc::now().timestamp_millis();
        let scope = &stage.scope;
        for &index in selected {
            let s = &sessions[index];
            let fingerprint = format!(
                "{:x}",
                Sha256::digest(serde_json::to_vec(&s.pairs).map_err(storage)?)
            );
            if tx.query_row("SELECT EXISTS(SELECT 1 FROM imported_conversations WHERE owner=? AND case_id=? AND fingerprint=?)",
                params![stage.owner,scope.case_id,fingerprint],|r|r.get::<_,bool>(0)).map_err(storage)?{continue}
            let session = Uuid::new_v4().to_string();
            // Imported pairs are local. They do not seed the model's past,
            // automatic summaries, grants, credentials or server cursor.
            let thread = Thread {
                model: None,
                scope: scope.clone(),
                cursor: None,
                past: vec![],
                trail: Default::default(),
                earlier_turns: Some(s.pairs.len()),
                last_usage: None,
                last_steps: vec![],
                touched: 0,
            };
            tx.execute("INSERT INTO sessions(id,case_id,provider,connection,title,updated,checkpoint) VALUES(?,?,?,?,?,?,?)",
                params![session,scope.case_id,scope.provider,scope.connection,s.title,now-index as i64,serde_json::to_string(&thread).map_err(storage)?]).map_err(storage)?;
            tx.execute(
                "INSERT INTO imported_conversations VALUES(?,?,?,?,?)",
                params![
                    session,
                    stage.owner,
                    scope.case_id,
                    fingerprint,
                    stage.digest
                ],
            )
            .map_err(storage)?;
            for pair in &s.pairs {
                tx.execute("INSERT INTO turns(session_id,request_id,question,answer,refs,state) VALUES(?,?,?,?,'[]','complete')",
                   params![session,Uuid::new_v4().to_string(),pair.question,pair.answer]).map_err(storage)?;
                let seq = tx.last_insert_rowid();
                let mark = Mark {
                    kind: s.origin,
                    at: pair.at.clone(),
                    digest: stage.digest.chars().take(12).collect(),
                };
                tx.execute(
                    "INSERT INTO imported_turns VALUES(?,?)",
                    params![seq, serde_json::to_string(&mark).map_err(storage)?],
                )
                .map_err(storage)?;
            }
            added += 1;
        }
        tx.commit().map_err(storage)?;
        Ok(Imported {
            added,
            duplicates: selected.len() - added,
        })
    }
}
