//! One immutable draft or scheduled run per transmission. Claim it durably before contacting the driver.
use super::{ScheduledTasks, SendResult};
use hm_core::{Error, Result};
use rusqlite::{params, OptionalExtension};

impl ScheduledTasks {
    pub fn register_message_draft(&self, owner: &str, id: &str) -> Result<()> {
        self.0.execute(
            "INSERT OR IGNORE INTO personal_messages(id,owner,binding,state)
            VALUES(?1,?2,(SELECT binding FROM personal_inbox WHERE owner=?2),'draft')",
            params![id, owner],
        )?;
        Ok(())
    }

    pub fn message_state(&self, owner: &str, id: &str) -> Result<Option<String>> {
        Ok(self
            .0
            .query_row(
                "SELECT state FROM personal_messages WHERE id=? AND owner=?",
                params![id, owner],
                |r| r.get(0),
            )
            .optional()?)
    }

    /// None grants the single send lease. A known rejection permits a user-confirmed retry.
    pub fn claim_message(
        &mut self,
        owner: &str,
        id: &str,
        binding: &str,
    ) -> Result<Option<String>> {
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let (state, target): (String, Option<String>) = tx
            .query_row(
                "SELECT state,binding FROM personal_messages WHERE id=? AND owner=?",
                params![id, owner],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or_else(|| Error::Validation("agent_message_missing".into()))?;
        if !matches!(
            state.as_str(),
            "draft" | "queued" | "activate" | "reconnect" | "failed"
        ) {
            return Ok(Some(state));
        }
        let paired: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM personal_inbox WHERE owner=? AND binding=?)",
            params![owner, binding],
            |r| r.get(0),
        )?;
        if !paired || target.as_deref().is_some_and(|target| target != binding) {
            return Err(Error::Validation("personal_binding_changed".into()));
        }
        let scheduled: Option<bool> = tx
            .query_row(
                "SELECT r.state='running' AND t.owner=?1 AND t.state<>'paused'
             FROM agent_runs r JOIN agent_tasks t ON t.id=r.task WHERE r.id=?2",
                params![owner, id],
                |r| r.get(0),
            )
            .optional()?;
        // Only an interactive draft can be explicitly retried after a rejection.
        if scheduled.is_some() && state != "queued" {
            return Ok(Some(state));
        }
        if state == "queued" && scheduled != Some(true) {
            tx.execute(
                "UPDATE personal_messages SET state='canceled' WHERE id=?",
                [id],
            )?;
            tx.commit()?;
            return Ok(Some("canceled".into()));
        }
        tx.execute(
            "UPDATE personal_messages SET state='sending',binding=? WHERE id=?",
            params![binding, id],
        )?;
        tx.commit()?;
        Ok(None)
    }

    pub fn finish_message(&self, owner: &str, id: &str, result: &SendResult) -> Result<()> {
        self.0.execute(
            "UPDATE personal_messages SET state=? WHERE id=? AND owner=? AND state='sending'",
            params![result.key(), id, owner],
        )?;
        Ok(())
    }
}
