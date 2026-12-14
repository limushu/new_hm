//! Reconcile the scheduler's execution record with the assistant's receipts.
//! Recovery is strictly local. It never dispatches a model or an outbound message.
use super::{load, Run, ScheduledTasks};
use crate::model_chat::task_runtime::{Receipts, RequestScope};
use hm_core::Result;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

impl Run {
    pub(super) fn pending_receipt(
        db: &Connection,
        id: &str,
        history: &Receipts,
    ) -> Result<Option<Self>> {
        let row = db.query_row(
            "SELECT r.id,r.started,r.state,r.session,r.issue,r.case_id,r.provider,r.connection,NULL,t.owner
             FROM agent_runs r JOIN agent_tasks t ON t.id=r.task WHERE r.id=? AND r.state='running'",
            [id],
            |r| Ok((Self::from_row(r)?, r.get::<_, String>(9)?)),
        ).optional()?;
        let Some((mut run, owner)) = row else {
            return Ok(None);
        };
        Ok(run.reconcile(&owner, history)?.then_some(run))
    }

    fn reconcile(&mut self, owner: &str, history: &Receipts) -> Result<bool> {
        let receipt = history.get(RequestScope {
            id: &self.id,
            owner,
            case_id: &self.case_id,
            provider: &self.provider,
            connection: &self.connection,
            session: self.session.as_deref(),
        })?;
        let Some(receipt) = receipt else {
            return Ok(false);
        };
        self.session = Some(receipt.session);
        self.state = receipt.progress.key().to_owned();
        self.issue = None;
        Ok(true)
    }
}

impl ScheduledTasks {
    // A choice can be answered in chat long after the scheduled worker exits.
    // Project progress at read time without changing the active task's session.
    pub(super) fn refresh_progress(&self, owner: &str, runs: &mut [Run]) {
        let mut unfinished = runs
            .iter_mut()
            .filter(|run| {
                matches!(
                    run.state.as_str(),
                    "waiting" | "receiving" | "failed" | "interrupted"
                )
            })
            .peekable();
        let Some(store) = self.1.as_ref().filter(|_| unfinished.peek().is_some()) else {
            return;
        };
        let history = store.receipts().ok();
        for run in unfinished {
            let found = history.as_ref().and_then(|h| run.reconcile(owner, h).ok());
            if found == Some(true) {
                continue;
            }
            // A damaged history must not disable other local schedules.
            run.session = None;
            if matches!(run.state.as_str(), "waiting" | "receiving") {
                run.state = "interrupted".into();
                run.issue = Some(if found.is_none() {
                    "model_history_unavailable".into()
                } else {
                    "未找到这次运行的答复，未自动重发。".into()
                });
            }
        }
    }

    /// Called once before starting workers. A completed assistant turn and
    /// the external delivery acknowledgement have separate sources of truth.
    pub fn recover_agent_tasks(&mut self) -> Result<()> {
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let interrupted = {
            let mut stmt = tx.prepare(
                "SELECT r.id,r.started,r.state,r.session,r.issue,r.case_id,r.provider,r.connection,
                        NULL,t.owner,r.task
                 FROM agent_runs r JOIN agent_tasks t ON t.id=r.task WHERE r.state='running'",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok((
                    Run::from_row(row)?,
                    row.get::<_, String>(9)?,
                    row.get::<_, String>(10)?,
                ))
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        // A damaged/unavailable history must not disable local reminders.
        // Keep the interrupted record so a future read can reconcile it.
        let history = if interrupted.is_empty() {
            None
        } else {
            self.1.as_ref().and_then(|h| h.receipts().ok())
        };
        for (mut run, owner, task) in interrupted {
            let found = history
                .as_ref()
                .is_some_and(|h| run.reconcile(&owner, h).unwrap_or(false));
            if !found {
                run.state = "interrupted".into();
                run.issue = Some("上次退出时没有可核对的答复，未自动重发。".into());
            }
            tx.execute(
                "UPDATE agent_runs SET state=?,session=?,issue=? WHERE id=? AND state='running'",
                params![run.state, run.session, run.issue, run.id],
            )?;
            if found && load(&tx, &owner, &task)?.spec.reuse {
                tx.execute(
                    "UPDATE agent_tasks SET session=? WHERE id=? AND owner=?",
                    params![run.session, task, owner],
                )?;
            }
        }
        tx.execute("UPDATE personal_messages SET state='canceled' WHERE state='queued' AND id IN (SELECT id FROM agent_runs)",[])?;
        tx.commit()?;
        Ok(())
    }
}
