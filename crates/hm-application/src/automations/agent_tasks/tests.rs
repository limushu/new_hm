use super::*;
fn reply(state: Finish, saved: bool, id: &str) -> DriverResult<Reply> {
    Ok(Reply {
        steps: vec![],
        state,
        answer: String::new(),
        documents: vec![],
        conversation_id: Some(id.into()),
        history_saved: Some(saved),
        interaction: None,
        suggestions: vec![],
    })
}
fn at(s: &str) -> DateTime<Utc> {
    s.parse().unwrap()
}
fn plan(repeat: Repeat) -> Definition {
    Definition {
        workspace_read: false,
        wechat_binding: None,
        model: None,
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
    db.finish_agent_task(&friday_job, &reply(Finish::Complete, true, "conversation"))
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
    db.finish_agent_task(&manual, &reply(Finish::Complete, true, "conversation"))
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
    db.finish_agent_task(&job, &reply(Finish::Complete, true, "one"))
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

#[test]
fn task_state_and_reusable_session_follow_the_actual_model_receipt() {
    let mut db = ScheduledTasks::open(Path::new(":memory:")).unwrap();
    let now = at("2026-12-10T00:00:00Z");
    let task = db
        .save_agent_task("owner", None, plan(Repeat::Daily), now)
        .unwrap();
    for (response, state, issue) in [
        (reply(Finish::Length, true, "saved"), "length", None),
        (reply(Finish::Waiting, true, "saved"), "waiting", None),
        (reply(Finish::Stopped, true, "saved"), "interrupted", None),
        (
            reply(Finish::Complete, false, "unsaved"),
            "failed",
            Some("model_history_unavailable"),
        ),
        (
            Err(hm_runtime::platform::DriverError::invalid_state(
                "test_offline",
            )),
            "failed",
            Some("test_offline"),
        ),
    ] {
        let run = db
            .claim_agent_task("owner", Some(&task), now)
            .unwrap()
            .unwrap();
        db.finish_agent_task(&run, &response).unwrap();
        let latest = &db.agent_runs("owner", &task).unwrap()[0];
        assert_eq!(latest.state, state);
        assert_eq!(latest.issue.as_deref(), issue);
        assert_eq!(
            latest.session.as_deref(),
            if issue.is_none() { Some("saved") } else { None }
        );
    }
    assert_eq!(
        db.claim_agent_task("owner", Some(&task), now)
            .unwrap()
            .unwrap()
            .session
            .as_deref(),
        Some("saved")
    );
}

#[test]
fn full_text_notifications_require_a_saved_binding_and_completed_run() {
    let mut db = ScheduledTasks::open(Path::new(":memory:")).unwrap();
    let now = at("2026-12-10T00:00:00Z");
    let binding = Uuid::new_v4();
    let mut spec = plan(Repeat::Daily);
    let id = db
        .save_agent_task("owner", None, spec.clone(), now)
        .unwrap();
    let manual = db
        .claim_agent_task("owner", Some(&id), now)
        .unwrap()
        .unwrap();
    assert!(db.message_state("owner", &manual.id).unwrap().is_none());
    db.finish_agent_task(&manual, &reply(Finish::Complete, true, "session"))
        .unwrap();
    spec.wechat_binding = Some(binding);
    assert!(db
        .save_agent_task("owner", Some(&id), spec.clone(), now)
        .is_err());
    db.pair_inbox("owner", binding).unwrap();
    db.save_agent_task("owner", Some(&id), spec, now).unwrap();
    let due = db
        .claim_agent_task("owner", None, at("2026-12-11T00:30:00Z"))
        .unwrap()
        .unwrap();
    assert_eq!(
        db.message_state("owner", &due.id).unwrap().as_deref(),
        Some("queued")
    );
    assert!(db.message_state("other", &due.id).unwrap().is_none());
    db.finish_agent_task(&due, &reply(Finish::Length, true, "session"))
        .unwrap();
    assert_eq!(
        db.agent_runs("owner", &id).unwrap()[0].delivery.as_deref(),
        Some("canceled")
    );
}
