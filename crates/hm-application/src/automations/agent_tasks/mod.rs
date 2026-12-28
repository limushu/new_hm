//! Durable local schedules, shared by interactive commands and the background worker.
pub use super::calendar::{Calendar, Repeat};
mod recovery;
#[cfg(test)]
mod tests;
use super::ScheduledTasks;
use crate::model_chat::{task_runtime::Progress, Reply};
use chrono::{DateTime, Utc};
use hm_core::{Error, Result};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS agent_tasks (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, spec TEXT NOT NULL, state TEXT NOT NULL,
  next_at INTEGER, session TEXT);
CREATE INDEX IF NOT EXISTS due_agent_tasks ON agent_tasks(owner,state,next_at);
CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY, task TEXT NOT NULL, started INTEGER NOT NULL, state TEXT NOT NULL,
  session TEXT, issue TEXT, case_id TEXT NOT NULL, provider TEXT NOT NULL, connection TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS task_history ON agent_runs(task,started DESC);
CREATE UNIQUE INDEX IF NOT EXISTS single_agent_run ON agent_runs(task) WHERE state='running';";

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Definition {
    #[serde(default)]
    pub workspace_read: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wechat_binding: Option<Uuid>,
    pub name: String,
    pub prompt: String,
    pub case_id: Uuid,
    pub provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub connection: String,
    pub reuse: bool,
    pub calendar: Calendar,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Automation {
    pub id: String,
    pub spec: Definition,
    pub state: String,
    pub next_at: Option<i64>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub started: i64,
    pub delivery: Option<String>,
    pub state: String,
    pub session: Option<String>,
    pub issue: Option<String>,
    pub case_id: String,
    pub provider: String,
    pub connection: String,
}
impl Run {
    fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: r.get(0)?,
            started: r.get(1)?,
            state: r.get(2)?,
            session: r.get(3)?,
            issue: r.get(4)?,
            case_id: r.get(5)?,
            provider: r.get(6)?,
            connection: r.get(7)?,
            delivery: r.get(8)?,
        })
    }
}
pub struct Claim {
    pub id: String,
    pub task: String,
    pub spec: Definition,
    pub session: Option<String>,
}
impl Claim {
    /// The host only receives an authorized target and a saved answer.
    /// Binding, active owner, pause and send lease are rechecked at dispatch.
    pub fn delivery<'a>(&self, result: &'a DriverResult<Reply>) -> Option<(Uuid, &'a str)> {
        let binding = self.spec.wechat_binding?;
        let reply = result.as_ref().ok()?;
        if !matches!(Progress::from_reply(reply), Ok(Some(Progress::Complete)))
            || reply.answer.trim().is_empty()
            || self
                .session
                .as_ref()
                .is_some_and(|s| Some(s) != reply.conversation_id.as_ref())
        {
            return None;
        }
        Some((binding, &reply.answer))
    }
}
fn invalid(message: &str) -> Error {
    Error::Validation(message.into())
}
fn automation(row: &rusqlite::Row<'_>) -> rusqlite::Result<Automation> {
    let json: String = row.get(1)?;
    let spec = serde_json::from_str(&json).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(1, rusqlite::types::Type::Text, Box::new(e))
    })?;
    Ok(Automation {
        id: row.get(0)?,
        spec,
        state: row.get(2)?,
        next_at: row.get(3)?,
    })
}
fn load(db: &Connection, owner: &str, id: &str) -> Result<Automation> {
    db.query_row(
        "SELECT id,spec,state,next_at FROM agent_tasks WHERE owner=? AND id=?",
        params![owner, id],
        automation,
    )
    .optional()?
    .ok_or_else(|| invalid("这项自动化任务已不可用"))
}
fn require_idle(db: &Connection, id: &str) -> Result<()> {
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM agent_runs WHERE task=? AND state='running')",
        [id],
        |r| r.get(0),
    )? {
        return Err(invalid("任务正在执行，请在本轮结束后再操作"));
    }
    Ok(())
}
impl ScheduledTasks {
    pub fn has_due_agent_tasks(&self, now: DateTime<Utc>) -> Result<bool> {
        Ok(self.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM agent_tasks WHERE state='active' AND next_at<=?)",
            [now.timestamp()],
            |r| r.get(0),
        )?)
    }
    pub fn agent_tasks(&self, owner: &str) -> Result<Vec<Automation>> {
        let mut stmt = self.0.prepare(
            "SELECT id,spec,state,next_at FROM agent_tasks
             WHERE owner=? ORDER BY next_at IS NULL,next_at,rowid DESC",
        )?;
        let rows = stmt
            .query_map([owner], automation)?
            .collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }
    pub fn save_agent_task(
        &mut self,
        owner: &str,
        id: Option<&str>,
        mut spec: Definition,
        now: DateTime<Utc>,
    ) -> Result<String> {
        spec.name = spec.name.trim().into();
        spec.prompt = spec.prompt.trim().into();
        if spec.name.is_empty()
            || spec.name.chars().count() > 100
            || spec.prompt.is_empty()
            || spec.prompt.chars().count() > 8000
            || spec.provider.is_empty()
            || spec.connection.is_empty()
            || spec.model.as_deref().is_some_and(|id| {
                id.trim().is_empty() || id.len() > 180 || id.chars().any(char::is_control)
            })
        {
            return Err(invalid("请填写任务名称、指令，并选择已连接的模型"));
        }
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(binding) = spec.wechat_binding {
            let paired: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM personal_inbox WHERE binding=? AND owner=?)",
                params![binding.to_string(), owner],
                |r| r.get(0),
            )?;
            if !paired {
                return Err(invalid("personal_binding_changed"));
            }
        }
        let old = id.map(|id| load(&tx, owner, id)).transpose()?;
        let id = id
            .map(str::to_owned)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        require_idle(&tx, &id)?;
        let keep_session = old.as_ref().is_some_and(|t| {
            t.spec.case_id == spec.case_id
                && t.spec.provider == spec.provider
                && t.spec.connection == spec.connection
                && t.spec.model == spec.model
                && t.spec.workspace_read == spec.workspace_read
                && t.spec.wechat_binding == spec.wechat_binding
                && t.spec.reuse
                && spec.reuse
        });
        let state = if old.as_ref().is_some_and(|t| t.state == "paused") {
            "paused"
        } else {
            "active"
        };
        let next = spec
            .calendar
            .next(now)?
            .ok_or_else(|| invalid("请选择未来的执行日期和时间"))?;
        tx.execute(
            "INSERT INTO agent_tasks(id,owner,spec,state,next_at) VALUES(?,?,?,?,?)
             ON CONFLICT(id) DO UPDATE SET spec=excluded.spec,state=excluded.state,
             next_at=excluded.next_at,session=CASE WHEN ? THEN agent_tasks.session ELSE NULL END",
            params![
                id,
                owner,
                serde_json::to_string(&spec)?,
                state,
                (state == "active").then_some(next),
                keep_session
            ],
        )?;
        tx.commit()?;
        Ok(id)
    }
    pub fn enable_agent_task(
        &mut self,
        owner: &str,
        id: &str,
        enabled: bool,
        now: DateTime<Utc>,
    ) -> Result<()> {
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let task = load(&tx, owner, id)?;
        if task.state == "ended" {
            return Err(invalid("任务已结束，请编辑新的执行时间"));
        }
        let next = if enabled {
            Some(
                task.spec
                    .calendar
                    .next(now)?
                    .ok_or_else(|| invalid("执行时间已过，请编辑后保存"))?,
            )
        } else {
            None
        };
        tx.execute(
            "UPDATE agent_tasks SET state=?,next_at=? WHERE id=?",
            params![if enabled { "active" } else { "paused" }, next, id],
        )?;
        tx.commit()?;
        Ok(())
    }
    pub fn agent_runs(&self, owner: &str, task: &str) -> Result<Vec<Run>> {
        load(&self.0, owner, task)?;
        let mut stmt = self.0.prepare(
            "SELECT id,started,state,session,issue,case_id,provider,connection,(SELECT state FROM personal_messages m WHERE m.id=agent_runs.id)
             FROM agent_runs WHERE task=? ORDER BY started DESC,rowid DESC LIMIT 30",
        )?;
        let mut runs: Vec<Run> = stmt
            .query_map([task], Run::from_row)?
            .collect::<rusqlite::Result<_>>()?;
        self.refresh_progress(owner, &mut runs);
        for run in &mut runs {
            if run.state == "complete" {
                match run.delivery.as_deref() {
                    None | Some("accepted") => {}
                    Some("queued" | "sending") => run.state = "delivering".into(),
                    Some(_) => run.state = "partial".into(),
                }
            }
        }
        Ok(runs)
    }
    /// Claim and advance the calendar before contacting a provider. A crash never replays a submission.
    pub fn claim_agent_task(
        &mut self,
        owner: &str,
        manual: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<Option<Claim>> {
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let task = if let Some(id) = manual {
            let task = load(&tx, owner, id)?;
            require_idle(&tx, id)?;
            task
        } else {
            let row = tx.query_row(
                "SELECT id,spec,state,next_at FROM agent_tasks t
                 WHERE owner=? AND state='active' AND next_at<=?
                   AND NOT EXISTS(SELECT 1 FROM agent_runs r WHERE r.task=t.id AND r.state='running')
                 ORDER BY next_at,t.rowid LIMIT 1",
                params![owner, now.timestamp()], automation
            ).optional()?;
            let Some(task) = row else { return Ok(None) };
            task
        };
        // Running manually before a scheduled time does not consume that occurrence.
        if task.state == "active" && task.next_at.is_some_and(|t| t <= now.timestamp()) {
            let next = task.spec.calendar.next(now)?;
            tx.execute(
                "UPDATE agent_tasks SET next_at=?,state=? WHERE id=?",
                params![
                    next,
                    if next.is_some() { "active" } else { "ended" },
                    task.id
                ],
            )?;
        }
        let session = if task.spec.reuse {
            tx.query_row(
                "SELECT session FROM agent_tasks WHERE id=?",
                [&task.id],
                |r| r.get(0),
            )?
        } else {
            None
        };
        let id = Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO agent_runs(id,task,started,state,case_id,provider,connection)
             VALUES(?,?,?,'running',?,?,?)",
            params![
                id,
                task.id,
                now.timestamp(),
                task.spec.case_id.to_string(),
                task.spec.provider,
                task.spec.connection
            ],
        )?;
        if let Some(binding) = task.spec.wechat_binding {
            tx.execute(
                "INSERT INTO personal_messages(id,owner,binding,state) VALUES(?,?,?,'queued')",
                params![id, owner, binding.to_string()],
            )?;
        }
        tx.commit()?;
        Ok(Some(Claim {
            id,
            task: task.id,
            spec: task.spec,
            session,
        }))
    }
    pub fn record_agent_session(&self, run: &str, session: &str) -> Result<()> {
        let count = self.0.execute(
            "UPDATE agent_runs SET session=?1 WHERE id=?2 AND state='running' AND (session IS NULL OR session=?1)",
            params![session, run],
        )?;
        if count != 1 {
            return Err(invalid("model_thread_changed"));
        }
        Ok(())
    }
    pub fn finish_agent_task(&mut self, claim: &Claim, result: &DriverResult<Reply>) -> Result<()> {
        let (mut state, mut session, mut issue) = match result {
            Ok(r) => match Progress::from_reply(r) {
                Ok(Some(progress)) => (progress.key(), r.conversation_id.as_deref(), None),
                Ok(None) => ("interrupted", r.conversation_id.as_deref(), None),
                Err(e) => ("failed", None, Some(e.code)),
            },
            Err(e) => ("failed", None, Some(e.code.clone())),
        };
        let tx = self.0.transaction()?;
        // A connection error can follow a durable submission. Reuse the
        // verified pending session so the next tick cannot resubmit it.
        let recovered = if issue.is_some() || state == "interrupted" {
            self.1
                .as_ref()
                .and_then(|store| store.receipts().ok())
                .and_then(|h| Run::pending_receipt(&tx, &claim.id, &h).ok().flatten())
        } else {
            None
        };
        if let Some(run) = &recovered {
            state = &run.state;
            session = run.session.as_deref();
            issue = None;
        }
        let changed = tx.execute(
            "UPDATE agent_runs SET state=?1,session=COALESCE(?2,session),issue=?3
             WHERE id=?4 AND task=?5 AND state='running'
               AND (session IS NULL OR ?2 IS NULL OR session=?2)",
            params![state, session, issue, claim.id, claim.task],
        )?;
        if changed == 0 {
            if tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM agent_runs WHERE id=? AND state='running')",
                [&claim.id],
                |r| r.get::<_, bool>(0),
            )? {
                return Err(invalid("model_thread_changed"));
            }
            return Ok(());
        }
        // An error before dispatch is distinct from losing the acknowledgement
        // after a driver acquired its lease. Neither permits an automatic retry.
        tx.execute(
            "UPDATE personal_messages SET state=CASE state WHEN 'sending' THEN 'unconfirmed' ELSE 'canceled' END
             WHERE id=? AND state IN ('queued','sending')",
            [&claim.id],
        )?;
        if claim.spec.reuse && session.is_some() {
            tx.execute(
                "UPDATE agent_tasks SET session=? WHERE id=?",
                params![session, claim.task],
            )?;
        }
        tx.commit()?;
        Ok(())
    }
}
