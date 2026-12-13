use super::{Result, ScheduledTasks};
use chrono::{NaiveDate, Utc};
use hm_core::Task;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS digest_device (singleton INTEGER PRIMARY KEY CHECK(singleton=1),id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS digest_source_owner (singleton INTEGER PRIMARY KEY CHECK(singleton=1),owner TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS digest_subscription_device (
 owner TEXT PRIMARY KEY, binding TEXT NOT NULL, synced TEXT, last_sync INTEGER NOT NULL DEFAULT 0
);";
#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum SubscriptionAction {
    Status,
    Begin,
    Cancel { challenge: Uuid },
    Unsubscribe { binding: Uuid },
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionSettings {
    pub enabled: bool,
    pub time: String,
    pub zone: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionStatus {
    pub available: bool,
    pub source: bool,
    pub synced_at: Option<String>,
    pub binding: Option<Uuid>,
    pub challenge: Option<SubscriptionChallenge>,
    #[serde(default)]
    pub deliveries: Vec<super::SmsDelivery>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionChallenge {
    pub id: Uuid,
    pub expires_at: String,
    pub scanned: bool,
    pub code: String,
    pub qr_image: Option<String>,
}
pub type DeviceBinding = (String, Option<String>, i64);
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CountSnapshot {
    day: String,
    observed_at: String,
    overdue: usize,
    undated: usize,
    by_date: BTreeMap<String, usize>,
}
impl CountSnapshot {
    pub fn from_tasks(today: NaiveDate, tasks: Vec<(Task, String)>) -> Self {
        let day = today.to_string();
        let mut snapshot = Self {
            day: day.clone(),
            observed_at: Utc::now().to_rfc3339(),
            overdue: 0,
            undated: 0,
            by_date: BTreeMap::new(),
        };
        for (task, _) in tasks {
            match task.due_date {
                None => snapshot.undated += 1,
                Some(d) if d < day => snapshot.overdue += 1,
                Some(d) => *snapshot.by_date.entry(d).or_default() += 1,
            }
        }
        snapshot
    }
    /// Generation time alone does not make an unchanged snapshot dirty.
    pub fn content_key(&self, settings: &SubscriptionSettings) -> Result<String> {
        use sha2::{Digest, Sha256};
        Ok(format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&(
                &self.day,
                self.overdue,
                self.undated,
                &self.by_date,
                settings
            ))?)
        ))
    }
}
pub trait DigestSubscriptionDriver {
    fn settings(
        &self,
        owner: &str,
        device: &str,
        action: &SubscriptionAction,
    ) -> std::result::Result<SubscriptionStatus, String>;
    fn synchronize(
        &self,
        owner: &str,
        device: &str,
        binding: &str,
        plan: &SubscriptionSettings,
        snapshot: &CountSnapshot,
    ) -> std::result::Result<bool, String>;
}
impl ScheduledTasks {
    pub fn source_belongs_to(&self, owner: &str) -> Result<bool> {
        Ok(self.0.query_row(
            "SELECT NOT EXISTS(SELECT 1 FROM digest_source_owner WHERE owner<>?1)",
            [owner],
            |r| r.get(0),
        )?)
    }
    pub fn digest_device_id(&self) -> Result<String> {
        self.0.execute(
            "INSERT OR IGNORE INTO digest_device VALUES(1,?1)",
            [Uuid::new_v4().to_string()],
        )?;
        Ok(self
            .0
            .query_row("SELECT id FROM digest_device WHERE singleton=1", [], |r| {
                r.get(0)
            })?)
    }
    pub fn cache_subscription(&self, owner: &str, binding: Option<Uuid>) -> Result<()> {
        if let Some(binding) = binding {
            self.0.execute(
                "INSERT OR IGNORE INTO digest_source_owner VALUES(1,?1)",
                [owner],
            )?;
            if !self.source_belongs_to(owner)? {
                return Err(hm_core::Error::Validation("wechat_workspace_owner".into()));
            }
            self.0.execute("INSERT INTO digest_subscription_device(owner,binding) VALUES(?1,?2)
                ON CONFLICT(owner) DO UPDATE SET binding=excluded.binding,synced=NULL,last_sync=0 WHERE binding<>excluded.binding",params![owner,binding.to_string()])?;
        } else {
            self.0.execute(
                "DELETE FROM digest_subscription_device WHERE owner=?1",
                [owner],
            )?;
        }
        Ok(())
    }
    pub fn has_subscription(&self) -> Result<bool> {
        Ok(self.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM digest_subscription_device)",
            [],
            |r| r.get(0),
        )?)
    }
    pub fn subscription_device(&self, owner: &str) -> Result<Option<DeviceBinding>> {
        Ok(self
            .0
            .query_row(
                "SELECT binding,synced,last_sync FROM digest_subscription_device WHERE owner=?1",
                [owner],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?)
    }
    pub fn mark_subscription_synced(
        &self,
        owner: &str,
        binding: &str,
        key: &str,
        now: i64,
    ) -> Result<()> {
        self.0.execute("UPDATE digest_subscription_device SET synced=?3,last_sync=?4 WHERE owner=?1 AND binding=?2",params![owner,binding,key,now])?;
        Ok(())
    }
    pub fn subscription_plan(&self, zone: String) -> Result<SubscriptionSettings> {
        let schedule = Self::schedule(&self.0)?;
        Ok(SubscriptionSettings {
            enabled: schedule.enabled,
            time: schedule.time,
            zone,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn persisted_device_cannot_reassign_another_accounts_cases() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("tasks.sqlite3");
        let db = ScheduledTasks::open(&file).unwrap();
        let device = db.digest_device_id().unwrap();
        let binding = Uuid::new_v4();
        db.cache_subscription("alice", Some(binding)).unwrap();
        assert!(db.subscription_device("bob").unwrap().is_none());
        assert!(db.cache_subscription("bob", Some(Uuid::new_v4())).is_err());
        db.mark_subscription_synced("alice", &binding.to_string(), "one", 5)
            .unwrap();
        db.cache_subscription("alice", Some(binding)).unwrap();
        assert_eq!(
            db.subscription_device("alice")
                .unwrap()
                .unwrap()
                .1
                .as_deref(),
            Some("one")
        );
        db.cache_subscription("alice", None).unwrap();
        drop(db);
        let db = ScheduledTasks::open(&file).unwrap();
        assert!(!db.has_subscription().unwrap());
        assert_eq!(db.digest_device_id().unwrap(), device);
        assert!(!db.source_belongs_to("bob").unwrap());
        assert!(db.source_belongs_to("alice").unwrap());
    }
    #[test]
    fn upload_contains_only_counts_even_for_tasks_due_years_later() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 13).unwrap();
        let tasks = [
            None,
            Some("2020-01-01"),
            Some("2026-12-13"),
            Some("2028-05-01"),
        ]
        .into_iter()
        .map(|date| {
            (
                Task {
                    id: "private-id".into(),
                    case_id: "private-case".into(),
                    title: "private-task".into(),
                    completed: false,
                    due_date: date.map(str::to_string),
                },
                "private-name".to_string(),
            )
        })
        .collect();
        let counts = CountSnapshot::from_tasks(today, tasks);
        let value = serde_json::to_value(&counts).unwrap();
        assert!(!value.to_string().contains("private"));
        assert_eq!(value["byDate"]["2028-05-01"], 1);
        assert_eq!(value["overdue"], 1);
        assert_eq!(value["undated"], 1);
        let mut settings = SubscriptionSettings {
            enabled: true,
            time: "08:00".into(),
            zone: "Asia/Shanghai".into(),
        };
        let key = counts.content_key(&settings).unwrap();
        settings.enabled = false;
        assert_ne!(counts.content_key(&settings).unwrap(), key);
    }
}
