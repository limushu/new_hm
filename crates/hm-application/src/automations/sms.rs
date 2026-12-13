use super::{Digest, Result, ScheduledTasks};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS sms_recipient(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), owner TEXT NOT NULL,
    binding TEXT NOT NULL, masked TEXT NOT NULL, enabled INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sms_outbox(
    day TEXT PRIMARY KEY, owner TEXT NOT NULL, binding TEXT NOT NULL, counts TEXT NOT NULL,
    state TEXT NOT NULL, due INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
);";

#[derive(Serialize)]
pub struct SmsRecipient {
    pub masked: String,
    pub enabled: bool,
}
#[derive(Serialize, Deserialize)]
pub struct SmsDelivery {
    pub day: String,
    pub state: DeliveryState,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeliveryState {
    Queued,
    Accepted,
    Checking,
    Delivered,
    Failed,
    Expired,
    Canceled,
    Unconfirmed,
}
impl DeliveryState {
    fn name(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Accepted => "accepted",
            Self::Checking => "checking",
            Self::Delivered => "delivered",
            Self::Failed => "failed",
            Self::Expired => "expired",
            Self::Canceled => "canceled",
            Self::Unconfirmed => "unconfirmed",
        }
    }
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Counts {
    pub overdue: usize,
    pub today: usize,
    pub upcoming: usize,
    pub undated: usize,
}
impl From<&Digest> for Counts {
    fn from(digest: &Digest) -> Self {
        Self {
            overdue: digest.overdue,
            today: digest.today,
            upcoming: digest.upcoming,
            undated: digest.undated,
        }
    }
}
pub struct PendingSms {
    pub owner: String,
    pub binding: String,
    pub day: String,
    pub counts: Counts,
    previous: DeliveryState,
    lease: i64,
}
/// The authenticated transport must bind each dispatch to its intended account.
pub trait DigestSmsDriver {
    fn deliver(
        &self,
        message: &PendingSms,
        receipt_only: bool,
    ) -> std::result::Result<DeliveryState, String>;
}
impl ScheduledTasks {
    pub fn recipient(&self) -> Result<Option<SmsRecipient>> {
        Ok(self
            .0
            .query_row("SELECT masked,enabled FROM sms_recipient", [], |r| {
                Ok(SmsRecipient {
                    masked: r.get(0)?,
                    enabled: r.get(1)?,
                })
            })
            .optional()?)
    }
    pub fn binding(&self) -> Result<Option<(String, String)>> {
        Ok(self
            .0
            .query_row("SELECT owner,binding FROM sms_recipient", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()?)
    }
    pub fn bind(&mut self, owner: &str, binding: &str, masked: &str) -> Result<()> {
        if uuid::Uuid::parse_str(owner).is_err()
            || uuid::Uuid::parse_str(binding).is_err()
            || masked.len() != 11
            || masked.as_bytes().get(3..7) != Some(b"****")
            || !masked
                .bytes()
                .enumerate()
                .all(|(i, b)| (3..7).contains(&i) || b.is_ascii_digit())
        {
            return Err(hm_core::Error::Validation("手机号验证结果无效".into()));
        }
        let tx = self.0.transaction()?;
        tx.execute(
            "UPDATE sms_outbox
             SET state=CASE WHEN state='queued' AND attempts=0 THEN 'canceled' ELSE 'unconfirmed' END
             WHERE (owner<>?1 OR binding<>?2) AND state IN ('queued','accepted','checking')",
            params![owner,binding],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO sms_recipient VALUES(1,?1,?2,?3,1)",
            params![owner, binding, masked],
        )?;
        tx.commit()?;
        Ok(())
    }
    pub fn set_sms_enabled(&mut self, enabled: bool) -> Result<()> {
        let tx = self.0.transaction()?;
        if tx.execute("UPDATE sms_recipient SET enabled=?1", [enabled])? == 0 {
            return Err(hm_core::Error::Validation(
                "请先验证接收短信的手机号".into(),
            ));
        }
        if !enabled {
            Self::cancel_queued(&tx)?;
        }
        tx.commit()?;
        Ok(())
    }
    pub(super) fn cancel_queued(db: &Connection) -> Result<()> {
        db.execute(
            "UPDATE sms_outbox
                    SET state=CASE WHEN attempts=0 THEN 'canceled' ELSE 'checking' END
                    WHERE state='queued'",
            [],
        )?;
        Ok(())
    }
    pub fn forget_recipient(&mut self, owner: &str, binding: &str) -> Result<()> {
        let tx = self.0.transaction()?;
        tx.execute(
            "DELETE FROM sms_recipient WHERE owner=?1 AND binding=?2",
            params![owner, binding],
        )?;
        tx.execute(
            "UPDATE sms_outbox
             SET state=CASE WHEN state='queued' AND attempts=0 THEN 'canceled' ELSE 'unconfirmed' END
             WHERE owner=?1 AND binding=?2 AND state IN ('queued','accepted','checking')",
            params![owner,binding],
        )?;
        tx.commit()?;
        Ok(())
    }
    pub(super) fn enqueue(db: &Connection, digest: &Digest) -> Result<()> {
        let counts = Counts::from(digest);
        db.execute(
            "INSERT OR IGNORE INTO sms_outbox(day,owner,binding,counts,state,due)
            SELECT ?1,owner,binding,?2,'queued',0 FROM sms_recipient WHERE enabled=1",
            params![digest.day, serde_json::to_string(&counts)?],
        )?;
        Ok(())
    }
    pub fn deliveries(&self) -> Result<Vec<SmsDelivery>> {
        let mut stmt = self
            .0
            .prepare("SELECT day,state FROM sms_outbox ORDER BY day DESC LIMIT 14")?;
        let mut result = Vec::new();
        for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
            let (day, state) = row?;
            result.push(SmsDelivery {
                day,
                state: serde_json::from_value(state.into())?,
            });
        }
        Ok(result)
    }
    /// Lease before I/O. Replays at the gateway share the account and day key.
    pub fn claim_sms(&mut self, now: i64) -> Result<Option<PendingSms>> {
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let row = tx
            .query_row(
                "SELECT o.owner, o.binding, day, counts, state
             FROM sms_outbox o JOIN sms_recipient r ON o.owner=r.owner AND o.binding=r.binding
             CROSS JOIN schedules s
             WHERE s.kind=?2 AND due<=?1 AND (
               (state='queued' AND r.enabled=1 AND s.enabled=1) OR state IN ('accepted','checking')
             ) ORDER BY due, day DESC LIMIT 1",
                params![now, super::DAILY],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                    ))
                },
            )
            .optional()?;
        let Some((owner, binding, day, counts, state)) = row else {
            return Ok(None);
        };
        let previous = serde_json::from_value(state.into())?;
        let lease = now + 120;
        // An old queued record might have reached the gateway before a local crash.
        // For such records the caller will only reconcile; it cannot start a late send.
        tx.execute(
            "UPDATE sms_outbox SET due=?1, attempts=attempts+1 WHERE day=?2",
            params![lease, day],
        )?;
        tx.commit()?;
        Ok(Some(PendingSms {
            owner,
            binding,
            day,
            counts: serde_json::from_str(&counts)?,
            previous,
            lease,
        }))
    }
    pub fn dispatch_sms(
        driver: &impl DigestSmsDriver,
        job: &PendingSms,
        today: &str,
    ) -> std::result::Result<DeliveryState, String> {
        driver.deliver(
            job,
            job.day != today || job.previous != DeliveryState::Queued,
        )
    }
    pub fn settle_sms(
        &self,
        job: &PendingSms,
        result: Option<DeliveryState>,
        now: i64,
        today: chrono::NaiveDate,
    ) -> Result<bool> {
        let day = chrono::NaiveDate::parse_from_str(&job.day, "%Y-%m-%d")
            .map_err(|_| hm_core::Error::Validation("无效的执行日期".into()))?;
        let expired = (today - day).num_days() >= 6;
        let mut next = result.unwrap_or(job.previous);
        if expired
            && matches!(
                next,
                DeliveryState::Queued | DeliveryState::Checking | DeliveryState::Accepted
            )
        {
            next = DeliveryState::Unconfirmed;
        }
        let changed = self.0.execute(
            "UPDATE sms_outbox SET state=?1,due=?2 + min(1800, 60*max(1,attempts))
             WHERE day=?3 AND owner=?4 AND binding=?5 AND due=?6 AND state=?7",
            params![
                next.name(),
                now,
                job.day,
                job.owner,
                job.binding,
                job.lease,
                job.previous.name()
            ],
        )?;
        Ok(changed > 0 && next != job.previous)
    }
}
