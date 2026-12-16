//! A durable pending record precedes a filesystem change. A lost response
//! must never cause an automatic replay or make an unverified write look successful.
use super::*;
use rusqlite::OptionalExtension;

pub(in crate::model_chat) fn initialize(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS workspace_files(
        id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions ON DELETE CASCADE,
        owner TEXT NOT NULL,root TEXT NOT NULL,created INTEGER NOT NULL,
        diff TEXT NOT NULL,state TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS workspace_scope ON workspace_files(session,owner,root);",
    )
}
#[derive(Serialize)]
pub struct Summary {
    id: String,
    path: String,
    destination: Option<String>,
    kind: &'static str,
    turn: Option<i64>,
    state: String,
    created: i64,
    reverses: Option<String>,
}
pub(super) struct Log<'a> {
    db: &'a Connection,
    key: &'a Key,
    root: String,
}
impl<'a> Log<'a> {
    pub(super) fn new(db: &'a Connection, key: &'a Key, folder: &dyn Folder) -> Self {
        Self {
            db,
            key,
            root: digest(format!("{}\0{}", folder.identity(), folder.location())),
        }
    }
    pub(super) fn list(&self) -> DriverResult<Reply> {
        let mut s=self.db.prepare("SELECT id,created,state,json_extract(diff,'$.path'),json_extract(diff,'$.destination'),
            json_extract(diff,'$.turn'),json_extract(diff,'$.reverses'),json_type(diff,'$.before'),json_type(diff,'$.after')
            FROM workspace_files WHERE session=? AND owner=? AND root=? ORDER BY rowid DESC LIMIT 200").map_err(storage)?;
        let rows = s
            .query_map(params![self.key.session, self.key.owner, self.root], |r| {
                let destination: Option<String> = r.get(4)?;
                let kind = if destination.is_some() {
                    "move"
                } else if r.get::<_, String>(7)? == "null" {
                    "create"
                } else if r.get::<_, String>(8)? == "null" {
                    "delete"
                } else {
                    "replace"
                };
                Ok(Summary {
                    id: r.get(0)?,
                    created: r.get(1)?,
                    state: r.get(2)?,
                    path: r.get(3)?,
                    destination,
                    turn: r.get(5)?,
                    reverses: r.get(6)?,
                    kind,
                })
            })
            .map_err(storage)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage)?;
        Ok(Reply::Changes { rows })
    }
    pub(super) fn get(&self, id: &str, undo: bool) -> DriverResult<Diff> {
        let (data,state):(String,String)=self.db.query_row("SELECT diff,state FROM workspace_files WHERE session=? AND owner=? AND root=? AND id=?",
            params![self.key.session,self.key.owner,self.root,id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(storage)?.ok_or_else(denied)?;
        // A pending receipt can be reversed only when the exact after-image is present.
        if undo && !matches!(state.as_str(), "applied" | "pending") {
            return Err(changed());
        }
        serde_json::from_str(&data).map_err(storage)
    }
    pub(super) fn apply(&self, folder: &dyn Folder, diff: Diff) -> DriverResult<Reply> {
        let (path, to) = diff.validate(folder)?;
        let id = ticket();
        self.db
            .execute(
                "INSERT INTO workspace_files VALUES(?,?,?,?,?,?,'pending')",
                params![
                    id,
                    self.key.session,
                    self.key.owner,
                    self.root,
                    chrono::Utc::now().timestamp_millis(),
                    serde_json::to_string(&diff).map_err(storage)?
                ],
            )
            .map_err(storage)?;
        let action = Mutation {
            path: &path,
            destination: to.as_ref(),
            before: diff.before.as_deref().map(str::as_bytes),
            after: diff.after.as_deref().map(str::as_bytes),
        };
        let result = folder.commit(action);
        let expected = if to.is_none() {
            diff.after.as_deref().map(str::as_bytes)
        } else {
            None
        };
        let verified = folder.read(&path)?.as_deref() == expected
            && match &to {
                None => true,
                Some(dest) => {
                    folder.read(dest)?.as_deref() == diff.after.as_deref().map(str::as_bytes)
                }
            };
        if !verified {
            if folder.read(&path)?.as_deref() == diff.before.as_deref().map(str::as_bytes) {
                self.db
                    .execute(
                        "UPDATE workspace_files SET state='failed' WHERE id=?",
                        [&id],
                    )
                    .map_err(storage)?;
            }
            result?;
            return Err(changed());
        }
        result?;
        if self
            .db
            .execute(
                "UPDATE workspace_files SET state='applied' WHERE id=?",
                [&id],
            )
            .map_err(storage)?
            != 1
        {
            return Err(changed());
        }
        Ok(Reply::Applied { id })
    }
}
