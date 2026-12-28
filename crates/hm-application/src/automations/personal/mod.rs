//! A user grants one local skill permission to send today's counts to their paired inbox.
//! Credentials, QR protocols and model transports belong to drivers, never to a task record.
use super::{Counts, Digest, Result, ScheduledTasks};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub(super) fn initialize(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS personal_inbox(
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), binding TEXT NOT NULL, owner TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0, planner TEXT);
      CREATE TABLE IF NOT EXISTS personal_delivery(
      id TEXT PRIMARY KEY,binding TEXT NOT NULL,day TEXT NOT NULL,counts TEXT NOT NULL,state TEXT NOT NULL,
      UNIQUE(binding,day));
      CREATE TABLE IF NOT EXISTS personal_messages(
        id TEXT PRIMARY KEY,owner TEXT NOT NULL,binding TEXT,state TEXT NOT NULL);")?;
    crate::model_chat::actions::initialize(db)?;
    Ok(())
}
pub(super) fn pause(db: &Connection) -> Result<()> {
    db.execute("UPDATE personal_delivery SET state='canceled' WHERE state IN ('queued','activate','planning')", [])?;
    Ok(())
}
pub(super) fn enqueue(db: &Connection, digest: &Digest, owner: Option<&str>) -> Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO personal_delivery(id,binding,day,counts,state)
      SELECT ?1,binding,?2,?3,'queued' FROM personal_inbox WHERE enabled=1 AND owner=?4",
        params![
            Uuid::new_v4().to_string(),
            digest.day,
            serde_json::to_string(&Counts::from(digest))?,
            owner
        ],
    )?;
    db.execute(
        "DELETE FROM personal_delivery WHERE day < date(?1,'-14 days')",
        [&digest.day],
    )?;
    Ok(())
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Planner {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub provider: String,
    pub connection: String,
}
pub struct Inbox {
    pub binding: String,
    pub owner: String,
    pub enabled: bool,
    pub planner: Option<Planner>,
}
#[derive(Serialize)]
pub struct Receipt {
    pub day: String,
    pub state: String,
}
pub struct Delivery {
    pub id: String,
    pub binding: String,
    pub day: String,
    pub counts: Counts,
    pub planner: Option<Planner>,
}
impl Delivery {
    pub fn text(&self) -> String {
        let c = &self.counts;
        format!(
            "案笺每日待办 · {}\n逾期 {} 项，今天 {} 项，以后 {} 项，未定日期 {} 项。",
            self.day, c.overdue, c.today, c.upcoming, c.undated
        )
    }
}
#[derive(PartialEq, Eq, Debug)]
pub enum SendResult {
    Accepted,
    Activate,
    Reconnect,
    Failed,
    Unconfirmed,
}
impl SendResult {
    pub fn key(&self) -> &'static str {
        match self {
            Self::Accepted => "accepted",
            Self::Activate => "activate",
            Self::Reconnect => "reconnect",
            Self::Failed => "failed",
            Self::Unconfirmed => "unconfirmed",
        }
    }
}
/// Implementations resolve the opaque binding to an owner-verified inbox in private storage.
pub trait PersonalMessageDriver: Send + Sync {
    fn send_to_self(&self, binding: &str, id: &str, text: &str) -> SendResult;
}

#[derive(Serialize)]
#[serde(tag = "stage", rename_all = "snake_case")]
pub enum Pairing {
    Scan { id: String, content: String },
    Waiting,
    Scanned,
    Pin,
    Expired,
    Connected,
}
/// Pairing challenges are device-local, short-lived and invalidated on cancel or owner change.
pub trait PersonalInboxDriver: PersonalMessageDriver {
    fn start(&self, owner: &str) -> std::result::Result<Pairing, String>;
    fn poll(
        &self,
        owner: &str,
        id: &str,
        pin: Option<&str>,
    ) -> std::result::Result<(Pairing, Option<Uuid>), String>;
    fn cancel(&self, id: &str);
    fn active(&self, binding: &str) -> std::result::Result<bool, String>;
    /// Returns true only when an incoming private message renews the paired owner's session.
    fn refresh(&self, binding: &str) -> std::result::Result<bool, String>;
    fn forget(&self, binding: &str) -> std::result::Result<(), String>;
}
impl ScheduledTasks {
    pub fn inbox(&self) -> Result<Option<Inbox>> {
        let row = self
            .0
            .query_row(
                "SELECT binding,owner,enabled,planner FROM personal_inbox",
                [],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get::<_, Option<String>>(3)?,
                    ))
                },
            )
            .optional()?;
        let Some((binding, owner, enabled, raw)) = row else {
            return Ok(None);
        };
        Ok(Some(Inbox {
            binding,
            owner,
            enabled,
            planner: raw.map(|s| serde_json::from_str(&s)).transpose()?,
        }))
    }
    pub fn pair_inbox(&mut self, owner: &str, binding: Uuid) -> Result<()> {
        let tx = self.0.transaction()?;
        pause(&tx)?;
        tx.execute(
            "INSERT OR REPLACE INTO personal_inbox VALUES(1,?1,?2,0,NULL)",
            params![binding.to_string(), owner],
        )?;
        tx.commit()?;
        Ok(())
    }
    pub fn forget_inbox(&mut self) -> Result<()> {
        let tx = self.0.transaction()?;
        pause(&tx)?;
        tx.execute("DELETE FROM personal_inbox", [])?;
        tx.commit()?;
        Ok(())
    }
    pub fn authorize_inbox(
        &mut self,
        owner: &str,
        binding: &str,
        enabled: bool,
        planner: Option<&Planner>,
    ) -> Result<()> {
        let tx = self.0.transaction()?;
        // A model selected for this schedule is part of the grant. Cancel its in-flight plan when the route changes.
        tx.execute("UPDATE personal_delivery SET state='canceled' WHERE state='planning' AND binding=?1
          AND EXISTS(SELECT 1 FROM personal_inbox WHERE binding=?1 AND owner=?2 AND planner IS NOT ?3)",
          params![binding,owner,planner.map(serde_json::to_string).transpose()?])?;
        let changed = tx.execute(
            "UPDATE personal_inbox SET enabled=?3,planner=?4 WHERE owner=?1 AND binding=?2",
            params![
                owner,
                binding,
                enabled,
                planner.map(serde_json::to_string).transpose()?
            ],
        )?;
        if changed != 1 {
            return Err(hm_core::Error::Validation(
                "personal_binding_changed".into(),
            ));
        }
        if !enabled {
            pause(&tx)?;
        }
        tx.commit()?;
        Ok(())
    }
    pub fn personal_receipts(&self, binding: &str) -> Result<Vec<Receipt>> {
        let mut q = self.0.prepare(
            "SELECT day,state FROM personal_delivery WHERE binding=?1 ORDER BY day DESC LIMIT 14",
        )?;
        let rows = q.query_map([binding], |r| {
            Ok(Receipt {
                day: r.get(0)?,
                state: r.get(1)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
    /// Only planning can be replayed after restart. An interrupted network write has an unknown outcome.
    pub fn recover_personal(&self) -> Result<()> {
        self.0.execute_batch(
            "UPDATE personal_delivery SET state='unconfirmed' WHERE state='sending';
            UPDATE personal_delivery SET state='queued' WHERE state='planning';
            UPDATE personal_messages SET state='unconfirmed' WHERE state='sending';",
        )?;
        Ok(())
    }
    pub fn activate_inbox(&self, binding: &str, day: &str) -> Result<()> {
        self.0.execute("UPDATE personal_delivery SET state='queued' WHERE binding=?1 AND day=?2 AND state='activate'",params![binding,day])?;
        Ok(())
    }
    pub fn claim_personal(
        &mut self,
        owner: &str,
        day: &str,
        active: bool,
    ) -> Result<Option<Delivery>> {
        let Some(inbox) = self.inbox()?.filter(|i| i.owner == owner && i.enabled) else {
            return Ok(None);
        };
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        tx.execute("UPDATE personal_delivery SET state='expired' WHERE day<>?1 AND state IN ('queued','activate')",[day])?;
        let row=tx.query_row("SELECT id,counts FROM personal_delivery WHERE binding=?1 AND day=?2 AND state='queued'",
          params![inbox.binding,day],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional()?;
        let Some((id, raw)) = row else {
            tx.commit()?;
            return Ok(None);
        };
        let counts = serde_json::from_str(&raw)?;
        tx.execute(
            "UPDATE personal_delivery SET state=?2 WHERE id=?1",
            params![id, if active { "planning" } else { "activate" }],
        )?;
        tx.commit()?;
        Ok(active.then_some(Delivery {
            id,
            binding: inbox.binding,
            day: day.into(),
            counts,
            planner: inbox.planner,
        }))
    }
    pub fn planner_failed(&self, id: &str) -> Result<()> {
        self.0.execute(
            "UPDATE personal_delivery SET state='model_failed' WHERE id=?1 AND state='planning'",
            [id],
        )?;
        Ok(())
    }
    pub fn cancel_personal_plan(&self, id: &str) -> Result<()> {
        self.0.execute(
            "UPDATE personal_delivery SET state='canceled' WHERE id=?1 AND state='planning'",
            [id],
        )?;
        Ok(())
    }
    pub fn retry_personal_plan(&self, id: &str) -> Result<()> {
        self.0.execute(
            "UPDATE personal_delivery SET state='queued' WHERE id=?1 AND state='planning'",
            [id],
        )?;
        Ok(())
    }
    /// Recheck consent immediately before invoking the external side effect.
    pub fn begin_personal_send<'a>(
        &mut self,
        job: &'a Delivery,
        owner: &str,
        day: &str,
    ) -> Result<Option<DeliveryPermit<'a>>> {
        use crate::model_chat::actions::{decide, Consent, INBOX};
        if day != job.day {
            return Ok(None);
        }
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "UPDATE personal_delivery SET state='sending'
             WHERE id=?1 AND day=?2 AND state='planning' AND binding=?4 AND counts=?5
             AND EXISTS(SELECT 1 FROM personal_inbox WHERE binding=?4 AND owner=?3 AND enabled=1)
             AND EXISTS(SELECT 1 FROM schedules WHERE kind='daily-todos' AND enabled=1)",
            params![
                job.id,
                day,
                owner,
                job.binding,
                serde_json::to_string(&job.counts)?
            ],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        let text = job.text();
        decide(
            &tx,
            INBOX,
            &job.id,
            &[owner, &job.binding, &text],
            Consent::Scheduled,
        )?;
        tx.commit()?;
        Ok(Some(DeliveryPermit {
            id: &job.id,
            binding: &job.binding,
            text: text.into(),
        }))
    }
    pub fn finish_personal(&self, id: &str, result: &SendResult) -> Result<()> {
        self.0.execute(
            "UPDATE personal_delivery SET state=?2 WHERE id=?1 AND state='sending'",
            params![id, result.key()],
        )?;
        Ok(())
    }
}
mod messages;
pub use messages::{DeliveryPermit, Dispatch};
#[cfg(test)]
mod tests;
