use super::*;
use crate::automations::{
    agent_tasks::{Calendar, Definition, Repeat},
    ScheduledTasks,
};
use crate::model_chat::task_runtime::{Progress, RequestScope};
use chrono::Utc;

fn saved(provider: &str, text: &str) -> Input {
    let mut input = req(provider, None, text);
    input.display = Some(history::DisplayQuestion {
        question: text.into(),
        refs: vec![],
    });
    input
}

#[tokio::test]
async fn task_and_chat_enforce_the_same_tool_policy_in_both_history_modes() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let dir = tempfile::tempdir().unwrap();
        let driver = Arc::new(Fake::new("policy-test", mode));
        let chat = ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("chat.db"));
        let mut store = hm_core::Store::open(&dir.path().join("cases.db")).unwrap();
        store.seed_example(CASE).unwrap();
        let reader = crate::workspace::WorkspaceCell::new(store, || {});
        let mut db = ScheduledTasks::open(&dir.path().join("task.db"))
            .unwrap()
            .with_agent_history(chat.history().unwrap());
        let mut request = saved("policy-test", "查阅本案当事人");
        request.case_agent = true;
        request.tool_owner = Some("owner".into());
        let first = chat
            .send_with_reader(request, &sink, Some(&reader))
            .await
            .unwrap();
        let origin = first.conversation_id.unwrap();
        chat.history()
            .unwrap()
            .case_notes(
                "owner",
                CASE,
                "policy-test",
                "p",
                memory::Action::Save {
                    session: origin.clone(),
                    turn: 0,
                    version: None,
                    text: "禁止定时带入".into(),
                },
            )
            .unwrap();
        let now = Utc::now();
        let mut spec = plan("policy-test", "查阅本案当事人");
        spec.case_id = CASE.parse().unwrap();
        let id = db.save_agent_task("owner", None, spec, now).unwrap();
        let claim = db
            .claim_agent_task("owner", Some(&id), now)
            .unwrap()
            .unwrap();
        let second = chat
            .run_scheduled(&claim, "owner", &reader, &sink)
            .await
            .unwrap();
        for session in [origin, second.conversation_id.unwrap()] {
            let preview = chat
                .context_budget(
                    context::ContextDraft {
                        plan_only: false,
                        local_files: vec![],
                        skill: None,
                        note_query: String::new(),
                        note_owner: Some("owner".into()),
                        specialized: false,
                        case_id: CASE.into(),
                        provider: "policy-test".into(),
                        connection: "p".into(),
                        conversation_id: Some(session),
                        case_agent: true,
                        workspace_read: false,
                        wechat: WechatIntent::None,
                        text_bytes: 0,
                        files: vec![],
                    },
                    Some(&reader),
                )
                .unwrap();
            assert_eq!(preview.last_steps.len(), 2);
            assert_eq!(
                preview.last_steps[0].action.as_deref(),
                Some("case.parties@1")
            );
            assert!(preview.last_steps[1].action.is_none());
        }
        assert!(driver
            .questions
            .lock()
            .unwrap()
            .iter()
            .all(|q| !q.contains("禁止定时带入")));
        let mut unauthorized = saved("policy-test", "越权拟稿");
        unauthorized.case_agent = true;
        assert!(chat
            .send_with_reader(unauthorized, &sink, Some(&reader))
            .await
            .is_err());
    }
}

#[tokio::test]
async fn disconnected_after_submission_reuses_pending_session_and_does_not_start_over() {
    let temp = tempfile::tempdir().unwrap();
    let driver = Arc::new(Fake::new("interactive", HistoryMode::ProviderSession));
    let chat = ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
        .with_history(temp.path().join("history.db"));
    let workspace = crate::workspace::WorkspaceCell::new(
        hm_core::Store::open(&temp.path().join("cases.db")).unwrap(),
        || {},
    );
    let mut db = ScheduledTasks::open(&temp.path().join("tasks.db"))
        .unwrap()
        .with_agent_history(chat.history().unwrap());
    let now = Utc::now();
    let id = db
        .save_agent_task("a", None, plan("interactive", "choose"), now)
        .unwrap();
    let claim = db.claim_agent_task("a", Some(&id), now).unwrap().unwrap();
    let disconnect = |event| match event {
        Event::Submitted(_) => Err(err("research_interrupted")),
        _ => Ok(()),
    };
    let result = chat
        .run_scheduled(&claim, "a", &workspace, &disconnect)
        .await;
    assert!(matches!(&result, Err(e) if e.code == "research_interrupted"));
    db.finish_agent_task(&claim, &result).unwrap();
    let run = db.agent_runs("a", &id).unwrap().remove(0);
    assert_eq!(run.state, "receiving");
    assert!(run.session.is_some());
    let next = db.claim_agent_task("a", Some(&id), now).unwrap().unwrap();
    assert_eq!(next.session, run.session);
    let second = chat.run_scheduled(&next, "a", &workspace, &sink).await;
    assert!(matches!(&second, Err(e) if e.code == "model_turn_pending"));
    db.finish_agent_task(&next, &second).unwrap();
    assert_eq!(driver.seen.lock().unwrap().len(), 1);
    let runs = db.agent_runs("a", &id).unwrap();
    assert!(runs[0].session.is_none());
    assert_eq!(runs[1].session, run.session);
}

fn plan(provider: &str, prompt: &str) -> Definition {
    Definition {
        wechat_binding: None,
        workspace_read: false,
        model: None,
        name: "日程核对".into(),
        prompt: prompt.into(),
        case_id: Uuid::nil(),
        provider: provider.into(),
        connection: "p".into(),
        reuse: true,
        calendar: Calendar {
            repeat: Repeat::Daily,
            date: "2026-01-01".parse().unwrap(),
            time: "08:00:00".parse().unwrap(),
            zone: "+08:00".into(),
        },
    }
}

#[tokio::test]
async fn failed_or_aborted_attempt_is_not_reissued_after_restart() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let temp = tempfile::tempdir().unwrap();
        let driver = Arc::new(Fake::new("example", mode));
        let open = || {
            ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
                .with_history(temp.path().join("history.db"))
        };
        let failed = saved("example", "fail");
        assert!(
            matches!(open().send(failed.clone(),&sink).await,Err(e) if e.code=="research_interrupted")
        );
        let waiting = saved("example", "wait");
        let app = open();
        let in_flight = waiting.clone();
        let handle = tokio::spawn(async move { app.send(in_flight, &sink).await });
        while driver.seen.lock().unwrap().len() < 2 {
            tokio::task::yield_now().await;
        }
        handle.abort();
        assert!(handle.await.is_err());
        for request in [failed, waiting] {
            assert!(
                matches!(open().send(request,&sink).await,Err(e) if e.code=="model_request_repeated")
            );
        }
        assert_eq!(driver.seen.lock().unwrap().len(), 2);
        assert!(open()
            .history()
            .unwrap()
            .list_for_owner("owner")
            .unwrap()
            .is_empty());
    }
}

#[tokio::test]
async fn recovered_run_reuses_the_exact_saved_answer_without_submitting_or_sending() {
    use crate::automations::personal::SendResult;
    let temp = tempfile::tempdir().unwrap();
    let driver = Arc::new(Fake::new("example", HistoryMode::Messages));
    let chat = ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
        .with_history(temp.path().join("history.db"));
    let workspace = crate::workspace::WorkspaceCell::new(
        hm_core::Store::open(&temp.path().join("cases.db")).unwrap(),
        || {},
    );
    let open = || {
        ScheduledTasks::open(&temp.path().join("tasks.db"))
            .unwrap()
            .with_agent_history(chat.history().unwrap())
    };
    let now = Utc::now();
    let binding = Uuid::new_v4();
    let mut db = open();
    db.pair_inbox("a", binding).unwrap();
    let mut spec = plan("example", "今天做什么");
    spec.wechat_binding = Some(binding);
    let id = db.save_agent_task("a", None, spec, now).unwrap();
    let mut session = None;
    for phase in ["queued", "sending", "accepted"] {
        let claim = db.claim_agent_task("a", Some(&id), now).unwrap().unwrap();
        assert_eq!(claim.session, session);
        let result = chat
            .run_scheduled(&claim, "a", &workspace, &sink)
            .await
            .unwrap();
        assert_eq!(result.history_saved, Some(true));
        session = result.conversation_id;
        if phase != "queued" {
            assert!(db
                .claim_message("a", &claim.id, &binding.to_string(), "早安！")
                .unwrap()
                .is_none());
        }
        if phase == "accepted" {
            db.finish_message("a", &claim.id, &SendResult::Accepted)
                .unwrap();
        }
        // Lose the worker before it can persist its own completion.
        drop(db);
        db = open();
        db.recover_personal().unwrap();
        db.recover_agent_tasks().unwrap();
        db.recover_agent_tasks().unwrap();
        let runs = db.agent_runs("a", &id).unwrap();
        let latest = &runs[0];
        assert_eq!(latest.id, claim.id);
        assert_eq!(latest.session, session);
        let (delivery, progress) = match phase {
            "queued" => ("canceled", "partial"),
            "sending" => ("unconfirmed", "partial"),
            _ => ("accepted", "complete"),
        };
        assert_eq!(latest.state, progress);
        assert_eq!(latest.delivery.as_deref(), Some(delivery));
        assert_eq!(
            db.claim_message("a", &claim.id, &binding.to_string(), "早安！")
                .unwrap()
                .as_deref(),
            Some(delivery)
        );
        assert!(db.agent_runs("b", &id).is_err());
    }
    assert_eq!(driver.seen.lock().unwrap().len(), 3);
    assert_eq!(
        chat.history()
            .unwrap()
            .turns(&session.unwrap())
            .unwrap()
            .len(),
        3
    );
}

#[tokio::test]
async fn scheduled_choice_is_resumed_in_chat_and_projects_back_to_the_same_run() {
    let temp = tempfile::tempdir().unwrap();
    let driver = Arc::new(Fake::new("interactive", HistoryMode::ProviderSession));
    let make = || {
        ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
            .with_history(temp.path().join("history.db"))
    };
    let workspace = crate::workspace::WorkspaceCell::new(
        hm_core::Store::open(&temp.path().join("cases.db")).unwrap(),
        || {},
    );
    let mut db = ScheduledTasks::open(&temp.path().join("tasks.db"))
        .unwrap()
        .with_agent_history(make().history().unwrap());
    let now = Utc::now();
    let id = db
        .save_agent_task("a", None, plan("interactive", "choose"), now)
        .unwrap();
    let claim = db.claim_agent_task("a", Some(&id), now).unwrap().unwrap();
    let result = make().run_scheduled(&claim, "a", &workspace, &sink).await;
    let session = result
        .as_ref()
        .map_err(|e| &e.code)
        .unwrap()
        .conversation_id
        .clone()
        .unwrap();
    db.record_agent_session(&claim.id, &session).unwrap();
    assert!(db.record_agent_session(&claim.id, "other").is_err());
    db.finish_agent_task(&claim, &result).unwrap();
    let progress = || db.agent_runs("a", &id).unwrap().remove(0);
    assert_eq!(progress().state, "waiting");
    let chat = make();
    let log = chat.history().unwrap().receipts().unwrap();
    let scope = task_runtime_scope(&claim.id, &session);
    for mismatch in [
        RequestScope {
            owner: "b",
            ..scope
        },
        RequestScope {
            case_id: CASE,
            ..scope
        },
        RequestScope {
            provider: "other",
            ..scope
        },
        RequestScope {
            connection: "other",
            ..scope
        },
        RequestScope {
            session: Some("other"),
            ..scope
        },
    ] {
        assert!(log.get(mismatch).unwrap().is_none());
    }
    let mut next = saved("interactive", "继续");
    next.case_id = Uuid::nil().to_string();
    next.conversation_id = Some(session.clone());
    next.tool_owner = Some("a".into());
    next.collect_request_id = Some(claim.id.clone());
    next.decision = Some(Decision {
        answer: None,
        id: "form".into(),
        selected: vec![1],
    });
    assert!(matches!(chat.send(next.clone(),&sink).await,Err(e) if e.code=="main_chat_window"));
    assert_eq!(progress().state, "receiving");
    next.decision = None;
    next.request_id = Uuid::new_v4().to_string();
    let answer = make().send(next, &sink).await.unwrap();
    assert_eq!(answer.conversation_id.as_deref(), Some(session.as_str()));
    assert_eq!(progress().state, "complete");
    assert_eq!(progress().id, claim.id);
    assert_eq!(make().history().unwrap().turns(&session).unwrap().len(), 1);
    assert_eq!(driver.seen.lock().unwrap().len(), 3);
}

fn task_runtime_scope<'a>(id: &'a str, session: &'a str) -> RequestScope<'a> {
    RequestScope {
        id,
        session: Some(session),
        case_id: "00000000-0000-0000-0000-000000000000",
        provider: "interactive",
        connection: "p",
        owner: "a",
    }
}

#[tokio::test]
async fn legacy_receipt_requires_a_known_session_and_blocks_replay() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("history.db");
    let driver = Arc::new(Fake::new("interactive", HistoryMode::ProviderSession));
    let open =
        || ModelChat::new([driver.clone() as Arc<dyn ModelDriver>]).with_history(path.clone());
    let mut input = saved("interactive", "legacy");
    input.tool_owner = Some("a".into());
    input.case_id = Uuid::nil().to_string();
    let session = open()
        .send(input.clone(), &sink)
        .await
        .unwrap()
        .conversation_id
        .unwrap();
    // Emulate the previous schema in this test's temporary database.
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch("DROP TABLE assistant_attempts;")
        .unwrap();
    let restarted = open();
    let log = restarted.history().unwrap().receipts().unwrap();
    let scope = task_runtime_scope(&input.request_id, &session);
    assert!(log
        .get(RequestScope {
            session: None,
            ..scope
        })
        .unwrap()
        .is_none());
    assert!(log
        .get(RequestScope {
            id: "different",
            ..scope
        })
        .unwrap()
        .is_none());
    assert_eq!(
        log.get(scope).unwrap().unwrap().progress,
        Progress::Complete
    );
    assert!(
        matches!(restarted.send(input, &sink).await, Err(e) if e.code == "model_request_repeated")
    );
    assert_eq!(driver.seen.lock().unwrap().len(), 1);
}

#[test]
fn concurrent_workers_share_a_single_attempt() {
    let temp = tempfile::tempdir().unwrap();
    let store = history::HistoryStore::new(temp.path().join("history.db"));
    store.open().unwrap();
    let input = saved("example", "same request");
    let gate = std::sync::Barrier::new(2);
    let results = std::thread::scope(|scope| {
        let claim = || {
            gate.wait();
            store.claim_attempt(&input, "session").map_err(|e| e.code)
        };
        let other = scope.spawn(claim);
        [claim(), other.join().unwrap()]
    });
    assert!(results.contains(&Ok(None)));
    assert!(results.contains(&Err("model_request_repeated".into())));
}
