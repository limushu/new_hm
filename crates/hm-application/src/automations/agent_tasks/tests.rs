use super::*;
fn at(s: &str) -> DateTime<Utc> {
    s.parse().unwrap()
}
fn plan(repeat: Repeat) -> Definition {
    Definition {
        name: " 核对进展 ".into(),
        prompt: "整理交付情况".into(),
        case_id: Uuid::nil(),
        provider: "deepseek".into(),
        connection: "example".into(),
        reuse: true,
        calendar: Calendar {
            repeat,
            date: "2026-12-11".parse().unwrap(),
            time: "08:30:00".parse().unwrap(),
            zone: "+08:00".into(),
        },
    }
}
#[test]
fn weekday_offset_resume_and_manual_runs_share_the_original_session() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("jobs.sqlite");
    let mut db = ScheduledTasks::open(&path).unwrap();
    let friday = at("2026-12-11T00:30:00Z");
    let id = db
        .save_agent_task(
            "a",
            None,
            plan(Repeat::Weekdays),
            friday - chrono::Duration::seconds(10),
        )
        .unwrap();
    let friday_job = db.claim_agent_task("a", None, friday).unwrap().unwrap();
    assert_eq!(
        db.agent_tasks("a").unwrap()[0].next_at,
        Some(at("2026-12-14T00:30:00Z").timestamp())
    );
    assert!(db.claim_agent_task("a", Some(&id), friday).is_err());
    db.finish_agent_task(&friday_job, "complete", Some("conversation"), None)
        .unwrap();
    drop(db);
    let mut db = ScheduledTasks::open(&path).unwrap();
    assert!(db.agent_tasks("b").unwrap().is_empty() && db.agent_runs("b", &id).is_err());
    assert!(db.claim_agent_task("a", None, friday).unwrap().is_none());
    let manual = db
        .claim_agent_task("a", Some(&id), friday)
        .unwrap()
        .unwrap();
    assert_eq!(manual.session.as_deref(), Some("conversation"));
    db.finish_agent_task(&manual, "complete", Some("conversation"), None)
        .unwrap();
    db.enable_agent_task("a", &id, false, friday).unwrap();
    assert!(db
        .claim_agent_task("a", None, at("2026-12-16T00:30:00Z"))
        .unwrap()
        .is_none());
    db.enable_agent_task("a", &id, true, at("2026-12-17T00:29:00Z"))
        .unwrap();
    let late = at("2026-12-25T18:00:00Z");
    assert!(db.claim_agent_task("a", None, late).unwrap().is_some());
    db.recover_agent_tasks().unwrap();
    assert_eq!(db.agent_runs("a", &id).unwrap()[0].state, "interrupted");
    assert!(db.claim_agent_task("a", None, late).unwrap().is_none());
}
#[test]
fn once_ends_and_edited_schedule_starts_fresh_after_changing_models() {
    let mut db = ScheduledTasks::open(Path::new(":memory:")).unwrap();
    let now = at("2026-12-10T00:00:00Z");
    let mut draft = plan(Repeat::Once);
    let id = db
        .save_agent_task("owner", None, draft.clone(), now)
        .unwrap();
    let fired = at("2026-12-11T00:30:01Z");
    let job = db.claim_agent_task("owner", None, fired).unwrap().unwrap();
    assert_eq!(db.agent_tasks("owner").unwrap()[0].state, "ended");
    db.finish_agent_task(&job, "complete", Some("one"), None)
        .unwrap();
    assert!(db.claim_agent_task("owner", None, fired).unwrap().is_none());
    assert!(db.enable_agent_task("owner", &id, true, fired).is_err());
    assert!(db
        .save_agent_task("owner", Some(&id), draft.clone(), fired)
        .is_err());
    draft.calendar.repeat = Repeat::Weekly;
    draft.provider = "another".into();
    db.save_agent_task("owner", Some(&id), draft, fired)
        .unwrap();
    let manual = db
        .claim_agent_task("owner", Some(&id), fired)
        .unwrap()
        .unwrap();
    assert!(manual.session.is_none());
    let list = db.agent_tasks("owner").unwrap();
    assert_eq!(
        list[0].next_at,
        Some(at("2026-12-18T00:30:00Z").timestamp())
    );
}
use std::path::Path;
