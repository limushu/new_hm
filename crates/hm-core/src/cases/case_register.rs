use crate::{Result, Store};
use rusqlite::params;
use serde::Serialize;

#[derive(Serialize)]
pub struct RegisterPage {
    pub total: usize,
    pub next_offset: Option<usize>,
    pub cases: Vec<RegisterCase>,
}
#[derive(Serialize)]
pub struct RegisterCase {
    pub title: String,
    pub stage: String,
    pub pending_tasks: u32,
    pub tasks: Vec<(Option<String>, String)>,
    pub events: Vec<(String, String)>,
    pub last_record: Option<(String, String)>,
}

pub struct PendingTaskPage {
    pub tasks: Vec<crate::task_change::PendingTask>,
    pub next_offset: Option<usize>,
}

impl Store {
    /// Only identifiers and display names. Listing cases should not load the dossiers.
    pub fn case_index(&self) -> Result<Vec<(String, String)>> {
        let mut query = self.connection.prepare(
            "SELECT id,title FROM cases WHERE deleted_at IS NULL ORDER BY title COLLATE NOCASE,id",
        )?;
        let rows = query.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Only the application gets the local identity and revision for a pending row.
    pub fn case_pending_tasks(&self, case: &str, offset: usize) -> Result<PendingTaskPage> {
        const LIMIT: usize = 10;
        let mut query = self.connection.prepare(&format!(
            "{} ORDER BY t.due_date IS NULL,t.due_date,t.created_at,t.id LIMIT ?2 OFFSET ?3",
            crate::task_change::PENDING
        ))?;
        let mut tasks = query
            .query_map(
                params![
                    case,
                    (LIMIT + 1) as i64,
                    i64::try_from(offset).unwrap_or(i64::MAX)
                ],
                crate::task_change::pending_task,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let next_offset = (tasks.len() > LIMIT).then(|| offset.saturating_add(LIMIT));
        tasks.truncate(LIMIT);
        Ok(PendingTaskPage { tasks, next_offset })
    }

    /// Read only active-case facts. The ordering is stable even when several cases share a deadline.
    pub fn active_case_register(&self, offset: usize) -> Result<RegisterPage> {
        let tx = self.connection.unchecked_transaction()?;
        let total: usize = tx.query_row(
            "SELECT count(*) FROM cases WHERE deleted_at IS NULL AND status_id='in_progress'",
            [],
            |r| r.get::<_, u32>(0),
        )? as usize;
        let rows = {
            let mut q = tx.prepare("SELECT c.id,substr(c.title,1,120),coalesce(nullif(p.stage,''),p.name,''),
                (SELECT count(*) FROM tasks t WHERE t.case_id=c.id AND t.completed=0),
                (SELECT min(due_date) FROM tasks t WHERE t.case_id=c.id AND t.completed=0) AS due
                FROM cases c LEFT JOIN proceedings p ON c.current_proceeding_id=p.id AND p.case_id=c.id
                WHERE c.deleted_at IS NULL AND c.status_id='in_progress'
                ORDER BY due IS NULL,due,c.id LIMIT 6 OFFSET ?")?;
            let values = q.query_map([offset.min(total) as i64], |r| {
                Ok((r.get::<_, String>(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })?;
            values.collect::<rusqlite::Result<Vec<_>>>()?
        };
        let mut cases = Vec::new();
        {
            use rusqlite::OptionalExtension;
            let mut todo = tx.prepare("SELECT due_date,substr(title,1,120) FROM tasks WHERE case_id=? AND completed=0 ORDER BY due_date IS NULL,due_date,id LIMIT 5")?;
            let mut event = tx.prepare("SELECT event_date,substr(title,1,120) FROM case_events WHERE case_id=? ORDER BY event_date DESC,id LIMIT 3")?;
            let mut record = tx.prepare("SELECT substr(created_at,1,10),substr(body,1,180) FROM work_records WHERE case_id=? AND deleted_at IS NULL ORDER BY created_at DESC,id LIMIT 1")?;
            for (id, title, stage, pending_tasks) in rows {
                cases.push(RegisterCase {
                    title,
                    stage,
                    pending_tasks,
                    tasks: todo
                        .query_map(params![id], |r| Ok((r.get(0)?, r.get(1)?)))?
                        .collect::<rusqlite::Result<_>>()?,
                    events: event
                        .query_map(params![id], |r| Ok((r.get(0)?, r.get(1)?)))?
                        .collect::<rusqlite::Result<_>>()?,
                    last_record: record
                        .query_row(params![id], |r| Ok((r.get(0)?, r.get(1)?)))
                        .optional()?,
                });
            }
        }
        tx.commit()?;
        let next = offset.saturating_add(cases.len());
        Ok(RegisterPage {
            total,
            next_offset: (next < total).then_some(next),
            cases,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn register_pages_only_live_active_cases_and_orders_outstanding_deadlines() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("cases.db")).unwrap();
        for (id, status) in [
            ("a", "in_progress"),
            ("b", "in_progress"),
            ("c", "in_progress"),
            ("d", "in_progress"),
            ("e", "in_progress"),
            ("f", "in_progress"),
            ("g", "in_progress"),
            ("deleted", "in_progress"),
            ("closed", "closed"),
            ("new", "not_started"),
        ] {
            store
                .connection
                .execute(
                    "INSERT INTO cases(id,title,case_type,status_id) VALUES(?1,?1,'civil',?2)",
                    [id, status],
                )
                .unwrap();
        }
        store
            .connection
            .execute(
                "UPDATE cases SET deleted_at='2026-12-01' WHERE id='deleted'",
                [],
            )
            .unwrap();
        store.connection.execute("INSERT INTO tasks(id,case_id,title,due_date,completed) VALUES('t1','g','优先核对','2026-12-15',0),('t2','a','已完成','2020-01-01',1)",[]).unwrap();
        store
            .connection
            .execute(
                "INSERT INTO work_records(id,case_id,body) VALUES('r','g','收到补充材料')",
                [],
            )
            .unwrap();
        let first = store.active_case_register(0).unwrap();
        assert_eq!(first.total, 7);
        assert_eq!(first.cases.len(), 6);
        assert_eq!(first.cases[0].title, "g");
        assert_eq!(first.cases[0].pending_tasks, 1);
        assert_eq!(
            first.cases[0].last_record.as_ref().unwrap().1,
            "收到补充材料"
        );
        let last = store
            .active_case_register(first.next_offset.unwrap())
            .unwrap();
        assert_eq!(last.cases[0].title, "f");
        assert_eq!(last.next_offset, None);
        assert!(store
            .active_case_register(usize::MAX)
            .unwrap()
            .cases
            .is_empty());
    }
}
