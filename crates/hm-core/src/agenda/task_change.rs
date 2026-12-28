//! Compare and apply a change against the same active task the user reviewed.
//! Never replace the task or rebuild its proceeding, stage, notes or properties.
use crate::{
    cases::people::{checked_date, checked_text},
    Error, Result, Store,
};
use rusqlite::{params, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PendingTask {
    pub id: String,
    pub title: String,
    pub due: Option<String>,
    pub revision: String,
    /// The model and the user see only the title and date when choosing a task.
    pub ambiguous: bool,
}
pub(crate) const PENDING: &str =
    "SELECT t.id,t.title,t.due_date,t.created_at,w.waiting_for,w.outcome,l.proceeding_id,l.stage_id,l.label,
            EXISTS(SELECT 1 FROM tasks other WHERE other.case_id=t.case_id AND other.id<>t.id
                   AND other.completed=0 AND other.title=t.title AND other.due_date IS t.due_date)
     FROM tasks t JOIN cases c ON c.id=t.case_id
     LEFT JOIN task_work w ON w.task_id=t.id
     LEFT JOIN work_links l ON l.kind='task' AND l.resource_id=t.id
     WHERE t.case_id=?1 AND c.deleted_at IS NULL AND t.completed=0";
pub(crate) fn pending_task(row: &Row<'_>) -> rusqlite::Result<PendingTask> {
    let mut hash = Sha256::new();
    for index in 0..9 {
        if let Some(value) = row.get::<_, Option<String>>(index)? {
            hash.update((value.len() as u64).to_le_bytes());
            hash.update(value);
        } else {
            hash.update(u64::MAX.to_le_bytes());
        }
    }
    Ok(PendingTask {
        id: row.get(0)?,
        title: row.get(1)?,
        due: row.get(2)?,
        ambiguous: row.get(9)?,
        revision: format!("{:x}", hash.finalize()),
    })
}
impl Store {
    /// Local commit marker contains no text or authorization. Used only for
    /// recovering the gap between a workspace commit and a history receipt.
    pub fn review_pending_task(
        &self,
        operation: &str,
        case: &str,
        before: &PendingTask,
        after: Option<&crate::Task>,
    ) -> Result<()> {
        let changed = || Error::Validation("agent_task_changed".into());
        crate::cases::people::valid_id(operation)?;
        let tx = self.connection.unchecked_transaction()?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS local_work_commits(operation TEXT PRIMARY KEY, digest TEXT NOT NULL)")?;
        let previous = tx
            .query_row(
                "SELECT digest FROM local_work_commits WHERE operation=?",
                [operation],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        let Some(task) = after else {
            return if previous.is_none() {
                Ok(())
            } else {
                Err(changed())
            };
        };
        if before.ambiguous
            || case != task.case_id
            || task.id != before.id
            || task.title != checked_text(&task.title, "待办", 500, true)?
            || task.title.contains('\0')
        {
            return Err(changed());
        }
        if let Some(date) = &task.due_date {
            checked_date(date)?;
        }
        let same = before.title == task.title && before.due == task.due_date;
        if task.completed != same {
            return Err(changed());
        }
        let digest = format!("{:x}", Sha256::digest(serde_json::to_vec(&(before, task))?));
        if let Some(previous) = previous {
            return if previous == digest {
                Ok(())
            } else {
                Err(changed())
            };
        }
        let live = tx
            .query_row(
                &format!("{PENDING} AND t.id=?2"),
                params![case, before.id],
                pending_task,
            )
            .optional()?;
        if live.as_ref() != Some(before) {
            return Err(changed());
        }
        let writes = tx.execute(
            "UPDATE tasks SET title=?1, due_date=?2, completed=?3
             WHERE id=?4 AND case_id=?5 AND completed=0",
            params![task.title, task.due_date, task.completed, task.id, case],
        )?;
        if writes != 1 {
            return Err(changed());
        }
        tx.execute(
            "INSERT INTO local_work_commits(operation,digest) VALUES(?1,?2)",
            params![operation, digest],
        )?;
        tx.commit()?;
        Ok(())
    }
}
