use super::*;
use chrono::NaiveDateTime;
use std::sync::Mutex;

struct SelfInbox(Mutex<Vec<String>>);
impl PersonalMessageDriver for SelfInbox {
    fn send_to_self(&self, _binding: &str, _id: &str, text: &str) -> SendResult {
        self.0.lock().unwrap().push(text.into());
        SendResult::Accepted
    }
}

#[test]
fn cancel_and_failed_retries_are_bound_to_the_original_decision() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("messages.db");
    let mut tasks = ScheduledTasks::open(&path).unwrap();
    let binding = Uuid::new_v4();
    let key = binding.to_string();
    tasks.pair_inbox("a", binding).unwrap();
    tasks.register_message_draft("a", "no").unwrap();
    assert!(tasks.reject_message("b", "no").is_err());
    tasks.reject_message("a", "no").unwrap();
    drop(tasks);
    let mut tasks = ScheduledTasks::open(&path).unwrap();
    assert!(
        matches!(tasks.authorize_message("a","no",&key,"原稿").unwrap(),Dispatch::Existing(s) if s=="canceled")
    );
    tasks.register_message_draft("a", "yes").unwrap();
    assert!(matches!(
        tasks.authorize_message("a", "yes", &key, "原稿").unwrap(),
        Dispatch::Ready(_)
    ));
    assert!(tasks.reject_message("a", "yes").is_err());
    tasks
        .finish_message("a", "yes", &SendResult::Failed)
        .unwrap();
    assert!(tasks.authorize_message("a", "yes", &key, "替换稿").is_err());
    assert!(matches!(
        tasks.authorize_message("a", "yes", &key, "原稿").unwrap(),
        Dispatch::Ready(_)
    ));
}
fn morning(day: i32) -> NaiveDateTime {
    chrono::NaiveDate::from_ymd_opt(2026, 12, day as u32)
        .unwrap()
        .and_hms_opt(8, 0, 0)
        .unwrap()
}
#[test]
fn consent_owner_date_and_activation_bound_a_scheduled_skill() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("schedule.db");
    let mut tasks = ScheduledTasks::open(&path).unwrap();
    let binding = Uuid::new_v4();
    let id = binding.to_string();
    tasks.configure(true, "08:00").unwrap();
    tasks.pair_inbox("alice", binding).unwrap();
    tasks
        .run_for_owner(morning(14), false, Some("alice"), || Ok(vec![]))
        .unwrap();
    assert!(tasks.personal_receipts(&id).unwrap().is_empty());
    tasks.authorize_inbox("alice", &id, true, None).unwrap();
    tasks
        .run_for_owner(morning(15), false, Some("bob"), || Ok(vec![]))
        .unwrap();
    assert!(tasks.personal_receipts(&id).unwrap().is_empty());
    tasks
        .run_for_owner(morning(16), true, Some("alice"), || Ok(vec![]))
        .unwrap();
    assert!(tasks.personal_receipts(&id).unwrap().is_empty());
    tasks
        .run_for_owner(morning(16), false, Some("alice"), || Ok(vec![]))
        .unwrap();
    assert!(tasks
        .claim_personal("bob", "2026-12-16", true)
        .unwrap()
        .is_none());
    assert!(tasks
        .claim_personal("alice", "2026-12-16", false)
        .unwrap()
        .is_none());
    assert_eq!(tasks.personal_receipts(&id).unwrap()[0].state, "activate");
    tasks.activate_inbox(&id, "2026-12-16").unwrap();
    let job = tasks
        .claim_personal("alice", "2026-12-16", true)
        .unwrap()
        .unwrap();
    assert!(tasks
        .begin_personal_send(&job, "bob", &job.day)
        .unwrap()
        .is_none());
    let mut job = job;
    job.counts.today += 1;
    assert!(tasks
        .begin_personal_send(&job, "alice", &job.day)
        .unwrap()
        .is_none());
    job.counts.today -= 1;
    let permit = tasks
        .begin_personal_send(&job, "alice", &job.day)
        .unwrap()
        .unwrap();
    assert!(tasks
        .begin_personal_send(&job, "alice", &job.day)
        .unwrap()
        .is_none());
    let driver = SelfInbox(Mutex::new(vec![]));
    let result = permit.send(&driver);
    tasks.finish_personal(&job.id, &result).unwrap();
    assert_eq!(tasks.personal_receipts(&id).unwrap()[0].state, "accepted");
    assert!(tasks
        .claim_personal("alice", &job.day, true)
        .unwrap()
        .is_none());
    tasks
        .run_for_owner(morning(17), false, Some("alice"), || Ok(vec![]))
        .unwrap();
    let tomorrow = tasks
        .claim_personal("alice", "2026-12-17", true)
        .unwrap()
        .unwrap();
    tasks.authorize_inbox("alice", &id, false, None).unwrap();
    assert!(tasks
        .begin_personal_send(&tomorrow, "alice", &tomorrow.day)
        .unwrap()
        .is_none());
    assert_eq!(tasks.personal_receipts(&id).unwrap()[0].state, "canceled");
    assert_eq!(driver.0.into_inner().unwrap().len(), 1);
}
#[test]
fn restart_recovers_planning_but_never_repeats_an_uncertain_send() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("schedule.db");
    let mut db = ScheduledTasks::open(&path).unwrap();
    let binding = Uuid::new_v4();
    let key = binding.to_string();
    db.pair_inbox("local", binding).unwrap();
    db.authorize_inbox("local", &key, true, None).unwrap();
    db.configure(true, "08:00").unwrap();
    db.run_for_owner(morning(14), false, Some("local"), || Ok(vec![]))
        .unwrap();
    let job = db
        .claim_personal("local", "2026-12-14", true)
        .unwrap()
        .unwrap();
    drop(db);
    let mut db = ScheduledTasks::open(&path).unwrap();
    db.recover_personal().unwrap();
    let recovered = db.claim_personal("local", &job.day, true).unwrap().unwrap();
    assert_eq!(job.id, recovered.id);
    assert!(db
        .begin_personal_send(&job, "local", &job.day)
        .unwrap()
        .is_some());
    db.recover_personal().unwrap();
    assert_eq!(db.personal_receipts(&key).unwrap()[0].state, "unconfirmed");
    assert!(db
        .claim_personal("local", &job.day, true)
        .unwrap()
        .is_none());
    db.forget_inbox().unwrap();
    assert!(db.inbox().unwrap().is_none());
}

#[test]
fn confirmed_message_has_one_target_and_is_not_replayed_after_an_unknown_receipt() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("messages.db");
    let mut tasks = ScheduledTasks::open(&path).unwrap();
    let binding = Uuid::new_v4();
    let key = binding.to_string();
    tasks.pair_inbox("alice", binding).unwrap();
    tasks.register_message_draft("alice", "morning").unwrap();
    assert!(tasks.message_state("bob", "morning").unwrap().is_none());
    assert!(tasks
        .claim_message("bob", "morning", &key, "早安！")
        .is_err());
    assert!(tasks
        .claim_message("alice", "morning", &Uuid::new_v4().to_string(), "早安！")
        .is_err());
    assert!(tasks
        .claim_message("alice", "morning", &key, "早安！")
        .unwrap()
        .is_none());
    assert_eq!(
        tasks
            .claim_message("alice", "morning", &key, "早安！")
            .unwrap()
            .as_deref(),
        Some("sending")
    );
    drop(tasks);
    let mut tasks = ScheduledTasks::open(&path).unwrap();
    tasks.recover_personal().unwrap();
    assert_eq!(
        tasks
            .claim_message("alice", "morning", &key, "早安！")
            .unwrap()
            .as_deref(),
        Some("unconfirmed")
    );
    tasks.register_message_draft("alice", "again").unwrap();
    let new = Uuid::new_v4();
    tasks.pair_inbox("alice", new).unwrap();
    assert!(tasks
        .claim_message("alice", "again", &new.to_string(), "早安！")
        .is_err());
    tasks.register_message_draft("alice", "confirmed").unwrap();
    let key = new.to_string();
    assert!(tasks
        .claim_message("alice", "confirmed", &key, "早安！")
        .unwrap()
        .is_none());
    let driver = SelfInbox(Mutex::default());
    let receipt = driver.send_to_self(&key, "confirmed", "早安！");
    tasks
        .finish_message("alice", "confirmed", &receipt)
        .unwrap();
    assert_eq!(
        tasks
            .claim_message("alice", "confirmed", &key, "早安！")
            .unwrap()
            .as_deref(),
        Some("accepted")
    );
    assert_eq!(driver.0.into_inner().unwrap(), ["早安！"]);
}
