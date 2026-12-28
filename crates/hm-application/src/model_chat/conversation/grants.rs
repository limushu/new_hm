//! Short-lived, local read leases. The renderer can inspect and revoke them,
//! but only an accepted host interaction can create one.
use crate::model_chat::{
    err,
    history::{storage, HistoryStore},
    Scope,
};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub(in crate::model_chat) const MINUTES: u16 = 30;
const LIFETIME_MS: i64 = MINUTES as i64 * 60_000;

pub(in crate::model_chat) fn initialize(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS assistant_read_leases(
            id TEXT PRIMARY KEY, owner TEXT NOT NULL, session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            binding TEXT NOT NULL UNIQUE, operation TEXT NOT NULL, target TEXT NOT NULL,
            provider TEXT NOT NULL, model TEXT NOT NULL, issued INTEGER NOT NULL, expires INTEGER NOT NULL);
         CREATE INDEX IF NOT EXISTS leases_by_owner ON assistant_read_leases(owner,expires);"
    )
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadLease {
    id: String,
    pub operation: String,
    pub target: String,
    pub provider: String,
    pub model: String,
    pub expires: i64,
    pub session: String,
    pub title: String,
}
impl ReadLease {
    pub fn id(&self) -> &str {
        &self.id
    }
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Manage {
    List,
    Revoke { id: String },
}
pub(in crate::model_chat) struct Binding<'a> {
    pub owner: &'a str,
    pub session: &'a str,
    pub scope: &'a Scope,
    pub model: &'a str,
    pub capability: &'a str,
    pub version: u16,
    pub arguments: &'a str,
}
impl Binding<'_> {
    fn digest(&self) -> DriverResult<String> {
        let fields = (
            self.owner,
            self.session,
            self.scope,
            self.model,
            self.capability,
            self.version,
            self.arguments,
        );
        Ok(format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&fields).map_err(storage)?)
        ))
    }
}
fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

impl HistoryStore {
    pub fn read_leases(&self, owner: &str, action: Manage) -> DriverResult<Vec<ReadLease>> {
        if owner.is_empty() {
            return Err(err("sync_account_changed"));
        }
        let db = self.open()?;
        if let Manage::Revoke { id } = action {
            db.execute(
                "DELETE FROM assistant_read_leases WHERE id=? AND owner=?",
                params![id, owner],
            )
            .map_err(storage)?;
        }
        let mut q = db
            .prepare(
                "SELECT l.id,l.operation,l.target,l.provider,l.model,l.expires,l.session,s.title
            FROM assistant_read_leases l JOIN sessions s ON l.session=s.id
            WHERE l.owner=?1 AND l.issued<=?2 AND l.expires>?2 ORDER BY l.expires DESC",
            )
            .map_err(storage)?;
        let rows = q
            .query_map(params![owner, now()], |r| {
                Ok(ReadLease {
                    id: r.get(0)?,
                    operation: r.get(1)?,
                    target: r.get(2)?,
                    provider: r.get(3)?,
                    model: r.get(4)?,
                    expires: r.get(5)?,
                    session: r.get(6)?,
                    title: r.get(7)?,
                })
            })
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(storage)
    }
    pub(in crate::model_chat) fn remember_read(
        &self,
        b: &Binding<'_>,
        operation: &str,
        target: &str,
    ) -> DriverResult<String> {
        if b.owner.is_empty()
            || b.model.trim().is_empty()
            || b.session.is_empty()
            || b.scope.connection.is_empty()
        {
            return Err(err("permission_denied"));
        }
        let issued = now();
        let id = Uuid::new_v4().to_string();
        let mut db = self.open()?;
        let tx = db.transaction().map_err(storage)?;
        tx.execute(
            "DELETE FROM assistant_read_leases WHERE expires<=?1 OR issued>?1",
            [issued],
        )
        .map_err(storage)?;
        tx.execute("INSERT INTO assistant_read_leases(id,owner,session,binding,operation,target,provider,model,issued,expires)
            VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(binding) DO NOTHING",
            params![id,b.owner,b.session,b.digest()?,operation,target,b.scope.provider,b.model,issued,issued+LIFETIME_MS]).map_err(storage)?;
        tx.commit().map_err(storage)?;
        self.find_read(b)?.ok_or_else(|| err("permission_denied"))
    }

    pub(in crate::model_chat) fn find_read(&self, b: &Binding<'_>) -> DriverResult<Option<String>> {
        let t = now();
        self.open()?.query_row("SELECT id FROM assistant_read_leases WHERE binding=?1 AND owner=?2 AND session=?3 AND issued<=?4 AND expires>?4",
            params![b.digest()?,b.owner,b.session,t],|r|r.get(0)).optional().map_err(storage)
    }
    pub(in crate::model_chat) fn lease_current(
        &self,
        owner: &str,
        session: &str,
        id: &str,
    ) -> DriverResult<bool> {
        self.open()?.query_row("SELECT EXISTS(SELECT 1 FROM assistant_read_leases WHERE id=?1 AND owner=?2 AND session=?3 AND issued<=?4 AND expires>?4)",
            params![id,owner,session,now()],|r|r.get(0)).map_err(storage)
    }
}
