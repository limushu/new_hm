//! Persisted, device-local schedules. The host supplies the clock and the current workspace.
pub mod agent_tasks;
mod calendar;
pub mod personal;
mod sms;
mod subscriptions;
use chrono::{NaiveDateTime, NaiveTime};
use hm_core::Task;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
pub use sms::{Counts, DeliveryState, DigestSmsDriver, PendingSms, SmsDelivery, SmsRecipient};
use std::path::Path;
pub use subscriptions::{
    CountSnapshot, DigestSubscriptionDriver, SubscriptionAction, SubscriptionSettings,
    SubscriptionStatus,
};
type Result<T> = hm_core::Result<T>;
const DAILY: &str = "daily-todos";

#[derive(Serialize)]
pub struct Schedule {
    pub enabled: bool,
    pub time: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DigestItem {
    pub case_id: String,
    pub case_title: String,
    pub title: String,
    pub due_date: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Digest {
    pub day: String,
    pub generated_at: String,
    pub overdue: usize,
    pub today: usize,
    pub upcoming: usize,
    pub undated: usize,
    pub items: Vec<DigestItem>,
}
#[derive(Serialize)]
pub struct AutomationStatus {
    pub schedule: Schedule,
    pub runs: Vec<Digest>,
    #[serde(rename = "nextRun")]
    pub next_run: Option<String>,
    pub recipient: Option<SmsRecipient>,
    pub deliveries: Vec<SmsDelivery>,
    #[serde(rename = "backgroundError", skip_serializing_if = "Option::is_none")]
    pub background_error: Option<String>,
}

pub struct ScheduledTasks(Connection, Option<crate::model_chat::history::HistoryStore>);
impl ScheduledTasks {
    pub fn open(path: &Path) -> Result<Self> {
        let db = Connection::open(path)?;
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS schedules(kind TEXT PRIMARY KEY,enabled INTEGER NOT NULL,time TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS runs(kind TEXT NOT NULL,day TEXT NOT NULL,result TEXT NOT NULL,scheduled INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(kind,day));
            INSERT OR IGNORE INTO schedules VALUES('daily-todos',0,'08:00');")?;
        db.execute_batch(sms::SCHEMA)?;
        db.execute_batch(subscriptions::SCHEMA)?;
        personal::initialize(&db)?;
        db.execute_batch(agent_tasks::SCHEMA)?;
        Ok(Self(db, None))
    }
    pub fn with_agent_history(
        mut self,
        history: &crate::model_chat::history::HistoryStore,
    ) -> Self {
        self.1 = Some(history.clone());
        self
    }
    fn schedule(db: &Connection) -> Result<Schedule> {
        Ok(db.query_row(
            "SELECT enabled,time FROM schedules WHERE kind=?1",
            [DAILY],
            |r| {
                Ok(Schedule {
                    enabled: r.get(0)?,
                    time: r.get(1)?,
                })
            },
        )?)
    }
    pub fn configure(&mut self, enabled: bool, time: &str) -> Result<()> {
        let parsed = NaiveTime::parse_from_str(time, "%H:%M")
            .ok()
            .filter(|v| v.format("%H:%M").to_string() == time);
        if parsed.is_none() {
            return Err(hm_core::Error::Validation("请选择有效的小时和分钟".into()));
        }
        let tx = self.0.transaction()?;
        tx.execute(
            "UPDATE schedules SET enabled=?1,time=?2 WHERE kind=?3",
            params![enabled, time, DAILY],
        )?;
        if !enabled {
            Self::cancel_queued(&tx)?;
            personal::pause(&tx)?;
        }
        tx.commit()?;
        Ok(())
    }
    pub fn status(&self) -> Result<AutomationStatus> {
        self.status_at(chrono::Local::now().naive_local())
    }
    pub fn status_at(&self, now: NaiveDateTime) -> Result<AutomationStatus> {
        let mut stmt = self
            .0
            .prepare("SELECT result FROM runs WHERE kind=?1 ORDER BY day DESC LIMIT 14")?;
        let raw = stmt.query_map([DAILY], |r| r.get::<_, String>(0))?;
        let mut runs = Vec::new();
        for row in raw {
            runs.push(serde_json::from_str(&row?)?)
        }
        let schedule = Self::schedule(&self.0)?;
        let next_run = if schedule.enabled {
            let done: bool = self.0.query_row(
                "SELECT EXISTS(SELECT 1 FROM runs WHERE kind=?1 AND day=?2 AND scheduled=1)",
                params![DAILY, now.date().to_string()],
                |r| r.get(0),
            )?;
            let day = if done {
                now.date().succ_opt().unwrap_or(now.date())
            } else {
                now.date()
            };
            Some(format!("{day} {}", schedule.time))
        } else {
            None
        };
        Ok(AutomationStatus {
            next_run,
            recipient: self.recipient()?,
            deliveries: self.deliveries()?,
            background_error: None,
            schedule,
            runs,
        })
    }
    /// A transaction locks the execution date across workers and manual retries.
    pub fn run(
        &mut self,
        now: NaiveDateTime,
        manual: bool,
        read: impl FnOnce() -> Result<Vec<(Task, String)>>,
    ) -> Result<bool> {
        self.run_for_owner(now, manual, None, read)
    }
    pub fn run_for_owner(
        &mut self,
        now: NaiveDateTime,
        manual: bool,
        local_owner: Option<&str>,
        read: impl FnOnce() -> Result<Vec<(Task, String)>>,
    ) -> Result<bool> {
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let schedule = Self::schedule(&tx)?;
        if !manual && (!schedule.enabled || now.format("%H:%M").to_string() < schedule.time) {
            return Ok(false);
        }
        let day = now.date().to_string();
        if !manual
            && tx
                .query_row(
                    "SELECT 1 FROM runs WHERE kind=?1 AND day=?2 AND scheduled=1",
                    params![DAILY, day],
                    |r| r.get::<_, i32>(0),
                )
                .optional()?
                .is_some()
        {
            return Ok(false);
        }
        let mut result = Digest {
            day: day.clone(),
            generated_at: now.format("%Y-%m-%d %H:%M").to_string(),
            overdue: 0,
            today: 0,
            upcoming: 0,
            undated: 0,
            items: Vec::new(),
        };
        for (task, case_title) in read()? {
            match task.due_date.as_deref() {
                Some(d) if d < day.as_str() => result.overdue += 1,
                Some(d) if d == day.as_str() => result.today += 1,
                Some(_) => result.upcoming += 1,
                None => result.undated += 1,
            }
            if result.items.len() < 30 {
                result.items.push(DigestItem {
                    case_id: task.case_id,
                    case_title,
                    title: task.title,
                    due_date: task.due_date,
                })
            }
        }
        tx.execute(
            "INSERT INTO runs(kind,day,result,scheduled) VALUES(?1,?2,?3,?4)
             ON CONFLICT(kind,day) DO UPDATE SET result=excluded.result, scheduled=max(runs.scheduled,excluded.scheduled)",
            params![DAILY, day, serde_json::to_string(&result)?, !manual],
        )?;
        if !manual {
            Self::enqueue(&tx, &result)?;
            personal::enqueue(&tx, &result, local_owner)?;
        }
        tx.execute("DELETE FROM runs WHERE kind=?1 AND day NOT IN (SELECT day FROM runs WHERE kind=?1 ORDER BY day DESC LIMIT 14)",[DAILY])?;
        tx.execute(
            "DELETE FROM sms_outbox WHERE day NOT IN (SELECT day FROM runs WHERE kind=?1)",
            [DAILY],
        )?;
        tx.commit()?;
        Ok(true)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn persisted_delivery_claims_and_manual_run_use_separate_paths() {
        use std::cell::Cell;
        struct Probe(Cell<bool>);
        impl DigestSmsDriver for Probe {
            fn deliver(
                &self,
                job: &PendingSms,
                receipt_only: bool,
            ) -> std::result::Result<DeliveryState, String> {
                assert_eq!(job.counts.today, 0);
                self.0.set(receipt_only);
                Ok(if receipt_only {
                    DeliveryState::Delivered
                } else {
                    DeliveryState::Accepted
                })
            }
        }
        let day = chrono::NaiveDate::from_ymd_opt(2026, 12, 13).unwrap();
        let morning = day.and_hms_opt(8, 0, 0).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v22.sqlite3");
        // The previous Windows version already persisted an enabled schedule.
        let old = Connection::open(&path).unwrap();
        old.execute_batch("CREATE TABLE schedules(kind TEXT PRIMARY KEY,enabled INTEGER NOT NULL,time TEXT NOT NULL);
           CREATE TABLE runs(kind TEXT NOT NULL,day TEXT NOT NULL,result TEXT NOT NULL,scheduled INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(kind,day));
           INSERT INTO schedules VALUES('daily-todos',1,'07:55');").unwrap();
        drop(old);
        let mut tasks = ScheduledTasks::open(&path).unwrap();
        let owner = uuid::Uuid::new_v4().to_string();
        let binding = uuid::Uuid::new_v4().to_string();
        tasks.bind(&owner, &binding, "139****1234").unwrap();
        tasks.run(morning, true, || Ok(vec![])).unwrap();
        assert!(tasks.claim_sms(100).unwrap().is_none());
        assert_eq!(
            tasks.status_at(morning).unwrap().next_run.as_deref(),
            Some("2026-12-13 07:55")
        );
        tasks.run(morning, false, || Ok(vec![])).unwrap();
        let job = tasks.claim_sms(100).unwrap().unwrap();
        assert!(tasks.claim_sms(101).unwrap().is_none());
        drop(tasks);
        let mut tasks = ScheduledTasks::open(&path).unwrap();
        assert_eq!(
            tasks.status_at(morning).unwrap().next_run.as_deref(),
            Some("2026-12-14 07:55")
        );
        let recovered = tasks.claim_sms(221).unwrap().unwrap();
        assert!(!tasks
            .settle_sms(&job, Some(DeliveryState::Failed), 222, day)
            .unwrap());
        let driver = Probe(Cell::new(true));
        let deliver = ScheduledTasks::dispatch_sms(&driver, &recovered, "2026-12-13").unwrap();
        assert!(!driver.0.get());
        tasks
            .settle_sms(&recovered, Some(deliver), 222, day)
            .unwrap();
        let pending = tasks.claim_sms(600).unwrap().unwrap();
        let final_state = ScheduledTasks::dispatch_sms(&driver, &pending, "2026-12-13").unwrap();
        assert!(driver.0.get());
        tasks
            .settle_sms(&pending, Some(final_state), 601, day)
            .unwrap();
        assert!(tasks.claim_sms(900).unwrap().is_none());
        assert_eq!(
            tasks.deliveries().unwrap()[0].state,
            DeliveryState::Delivered
        );
        tasks
            .run(morning + chrono::Duration::days(1), false, || Ok(vec![]))
            .unwrap();
        tasks.set_sms_enabled(false).unwrap();
        tasks.set_sms_enabled(true).unwrap();
        assert!(tasks.claim_sms(1000).unwrap().is_none());
        assert_eq!(
            tasks.deliveries().unwrap()[0].state,
            DeliveryState::Canceled
        );
        tasks
            .run(morning + chrono::Duration::days(2), false, || Ok(vec![]))
            .unwrap();
        let late = tasks.claim_sms(1200).unwrap().unwrap();
        ScheduledTasks::dispatch_sms(&driver, &late, "2026-12-18").unwrap();
        assert!(driver.0.get());
        tasks.forget_recipient(&owner, &binding).unwrap();
        assert!(tasks.status_at(morning).unwrap().recipient.is_none());
        assert!(!tasks
            .settle_sms(&late, Some(DeliveryState::Accepted), 1201, day)
            .unwrap());
        assert_eq!(tasks.status_at(morning).unwrap().runs.len(), 3);
    }
    #[test]
    fn due_once_resume_retry_refresh_and_disable() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("jobs.sqlite3");
        let at = |time: &str| NaiveDateTime::parse_from_str(time, "%Y-%m-%d %H:%M").unwrap();
        let morning = at("2026-12-13 08:04");
        let mut store = hm_core::Store::memory().unwrap();
        let case = store
            .create_case(hm_core::CreateCase {
                id: uuid::Uuid::new_v4().to_string(),
                title: "虚构样案".into(),
                case_type: "civil".into(),
                status_id: "in_progress".into(),
                tags: None,
            })
            .unwrap();
        for date in [
            Some("2026-12-12"),
            Some("2026-12-13"),
            Some("2026-12-14"),
            None,
        ] {
            store
                .add_task(hm_core::AddTask {
                    case_id: case.id.clone(),
                    title: "核对材料".into(),
                    due_date: date.map(String::from),
                })
                .unwrap();
        }
        let done = store
            .add_task(hm_core::AddTask {
                case_id: case.id.clone(),
                title: "已完成待办".into(),
                due_date: None,
            })
            .unwrap();
        store.toggle_task(&done, true).unwrap();
        let mut tasks = ScheduledTasks::open(&path).unwrap();
        assert!(!tasks.run(morning, false, || panic!()).unwrap());
        assert!(tasks.configure(true, "25:90").is_err());
        // Previewing this morning must not consume the scheduled delivery later that day.
        assert!(tasks
            .run(at("2026-12-13 07:30"), true, || store.outstanding_tasks())
            .unwrap());
        tasks.configure(true, "08:00").unwrap();
        assert!(!tasks
            .run(at("2026-12-13 07:59"), false, || panic!())
            .unwrap());
        assert!(tasks
            .run(morning, false, || Err(hm_core::Error::NotFound))
            .is_err());
        assert!(tasks
            .run(morning, false, || store.outstanding_tasks())
            .unwrap());
        let before = tasks.status().unwrap().runs.remove(0);
        assert_eq!(
            (
                before.overdue,
                before.today,
                before.upcoming,
                before.undated
            ),
            (1, 1, 1, 1)
        );
        drop(tasks);
        let mut tasks = ScheduledTasks::open(&path).unwrap();
        assert!(!tasks.run(morning, false, || panic!()).unwrap());
        store.trash_case(&case.id).unwrap();
        assert!(tasks
            .run(morning, true, || store.outstanding_tasks())
            .unwrap());
        let result = tasks.status().unwrap();
        assert_eq!(result.runs.len(), 1);
        assert!(result.runs[0].items.is_empty());
        assert!(tasks
            .run(at("2026-12-15 14:00"), false, || store.outstanding_tasks())
            .unwrap());
        tasks.configure(false, "08:00").unwrap();
        assert!(!tasks
            .run(at("2026-12-16 08:30"), false, || panic!())
            .unwrap());
    }
}
