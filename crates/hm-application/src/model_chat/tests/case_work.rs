use super::super::case_work::{Decision, Kind, Review};
use super::{permissions::ask, *};
use crate::workspace::WorkspaceCell;
use std::sync::atomic::AtomicUsize;

#[tokio::test]
async fn draft_is_inert_until_review_and_bound_to_this_exact_turn_across_restarts() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let dir = tempfile::tempdir().unwrap();
        let mut store = hm_core::Store::open(&dir.path().join("work.db")).unwrap();
        store.seed_example(CASE).unwrap();
        let changes = Arc::new(AtomicUsize::new(0));
        let count = changes.clone();
        let workspace = WorkspaceCell::new(store, move || {
            count.fetch_add(1, Ordering::SeqCst);
        });
        let model = Arc::new(Fake::new("policy-test", mode));
        let make = || {
            ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
                .with_history(dir.path().join("chat.db"))
        };
        let app = make();
        let name = "case.task.draft";
        assert!(app
            .extensions
            .discover(app.history().unwrap(), "actor", CASE, "")
            .unwrap()
            .offered(name));
        assert!(!app
            .extensions
            .discover(
                app.history().unwrap(),
                "actor",
                &Uuid::nil().to_string(),
                ""
            )
            .unwrap()
            .offered(name));
        let input = ask(&app, CASE, "追加待办");
        let request_id = input.request_id.clone();
        let reply = app
            .send_with_reader(input, &sink, Some(&workspace))
            .await
            .unwrap();
        let sid = reply.conversation_id.unwrap();
        let draft = reply.steps.into_iter().find_map(|s| s.work).unwrap();
        assert_eq!(draft.body, "复核银行流水");
        let review = || Review {
            request_id: request_id.clone(),
            kind: Kind::Task,
            decision: Decision::Confirm,
            proposal_id: Some(draft.proposal_id),
            schedule: None,
            body: "请先复核两份银行流水".into(),
            due: Some("2026-12-19".into()),
        };
        drop(app);
        let app = make();
        assert!(app.session("wrong", &sid).is_err());
        let session = app.session("actor", &sid).unwrap();
        let save =
            |c: &str, idx, action| session.review_work(&workspace.lock().unwrap(), c, idx, action);
        assert!(save(&Uuid::new_v4().to_string(), 0, review()).is_err());
        assert!(save(CASE, 1, review()).is_err());
        assert!(save(
            CASE,
            0,
            Review {
                proposal_id: None,
                ..review()
            }
        )
        .is_err());
        assert!(save(
            CASE,
            0,
            Review {
                request_id: "other".into(),
                ..review()
            }
        )
        .is_err());
        assert!(save(
            CASE,
            0,
            Review {
                due: Some("2027-02-29".into()),
                ..review()
            }
        )
        .is_err());
        assert_eq!(changes.load(Ordering::SeqCst), 0);
        workspace.lock().unwrap().trash_case(CASE).unwrap();
        assert!(save(CASE, 0, review()).is_err());
        assert!(session.turns().unwrap()[0].receipts.is_empty());
        workspace.lock().unwrap().restore_case(CASE).unwrap();
        changes.store(0, Ordering::SeqCst);
        let result = save(CASE, 0, review()).unwrap();
        assert_eq!(changes.load(Ordering::SeqCst), 1);
        assert_eq!(result, save(CASE, 0, review()).unwrap());
        assert!(save(
            CASE,
            0,
            Review {
                body: "篡改".into(),
                ..review()
            }
        )
        .is_err());
        assert!(save(
            CASE,
            0,
            Review {
                decision: Decision::Reject,
                ..review()
            }
        )
        .is_err());
        assert_eq!(changes.load(Ordering::SeqCst), 1);
        let saved = workspace.lock().unwrap().workspace().unwrap();
        let mut hits = saved.tasks.into_iter().filter(|t| t.title == review().body);
        let task = hits.next().unwrap();
        assert!(hits.next().is_none());
        assert_eq!(task.due_date, review().due);
        assert_eq!(result.id.as_ref(), Some(&task.id));
        workspace
            .lock()
            .unwrap()
            .toggle_task(&task.id, true)
            .unwrap();
        // Simulate loss of the history commit after the workspace write.
        app.history()
            .unwrap()
            .open()
            .unwrap()
            .execute(
                "UPDATE turns SET receipts='{}' WHERE request_id=?",
                [&request_id],
            )
            .unwrap();
        app.history()
            .unwrap()
            .open()
            .unwrap()
            .execute(
                "DELETE FROM action_decisions WHERE action_id=?",
                [&request_id],
            )
            .unwrap();
        assert!(save(
            CASE,
            0,
            Review {
                decision: Decision::Reject,
                ..review()
            }
        )
        .is_err());
        let before = changes.load(Ordering::SeqCst);
        assert_eq!(result, save(CASE, 0, review()).unwrap());
        assert_eq!(changes.load(Ordering::SeqCst), before);
        assert!(workspace
            .lock()
            .unwrap()
            .workspace()
            .unwrap()
            .tasks
            .iter()
            .any(|t| t.id == task.id && t.completed));
        let data = session.turns().unwrap().remove(0);
        assert_eq!(data.receipts["task"], "已添加到本案待办");
        assert!(data.receipts["task_receipt"].contains("两份银行流水"));
        assert_eq!(data.request_id, request_id);
        let mut next = ask(&app, CASE, "刚才存了没有");
        next.conversation_id = Some(sid.clone());
        let preview = app
            .context_budget(
                context::ContextDraft {
                    plan_only: false,
                    note_owner: Some("actor".into()),
                    note_query: String::new(),
                    local_files: vec![],
                    skill: None,
                    specialized: false,
                    case_id: CASE.into(),
                    provider: "policy-test".into(),
                    connection: "p".into(),
                    conversation_id: Some(sid.clone()),
                    case_agent: false,
                    workspace_read: false,
                    wechat: WechatIntent::None,
                    text_bytes: next.input.question.len(),
                    files: vec![],
                },
                Some(&workspace),
            )
            .unwrap();
        assert!(preview.guide.status_bytes > 0);
        app.send_with_reader(next, &sink, Some(&workspace))
            .await
            .unwrap();
        let questions = model.questions.lock().unwrap();
        let sent = questions.last().unwrap();
        assert!(sent.contains("前1轮　已保存待办"));
        assert!(!sent.contains("两份银行流水"));
        assert!(!sent.contains("2026-12-19"));
        assert_eq!(preview.directory_bytes + "刚才存了没有".len(), sent.len());
    }
}

pub(super) fn script(driver: &str, input: &str) -> Option<String> {
    use serde_json::{json, Value};
    if driver != "policy-test" || !input.contains("待办变更验收") {
        return None;
    }
    if input.ends_with("待办变更验收") {
        return Some(json!({"tool":"tasks","offset":0}).to_string());
    }
    let data: String = serde_json::from_str(input.lines().last()?).ok()?;
    let page: Value = serde_json::from_str(data.lines().last()?).ok()?;
    let targets = page["tasks"].as_array()?;
    let task = targets
        .iter()
        .find(|t| t["title"] == "取回原件变更标识" && t["due"] == "2026-12-21")?;
    assert!(
        task.get("id").is_none() && task.get("revision").is_none() && task.get("caseId").is_none()
    );
    let r = &task["reference"];
    let action = if input.contains("完成待办变更验收") {
        json!({"action":"complete","reference":r})
    } else {
        json!({"action":"revise","reference":r,"due":"2026-12-24"})
    };
    Some(json!({"tool":"extension","name":"case.task.change.draft","input":action}).to_string())
}

#[tokio::test]
async fn change_only_an_observed_pending_task_rechecking_ownership_state_and_receipt() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        for action in ["完成", "延期", "拒绝", "过期", "拒读", "丢回执"] {
            let dir = tempfile::tempdir().unwrap();
            let mut store = hm_core::Store::open(&dir.path().join("work.db")).unwrap();
            store.seed_example(CASE).unwrap();
            let other = Uuid::new_v4().to_string();
            store.seed_example(&other).unwrap();
            let add = |c: &str, d: &str| {
                store
                    .add_task(hm_core::AddTask {
                        case_id: c.to_owned(),
                        title: "取回原件变更标识".into(),
                        due_date: Some(d.to_owned()),
                    })
                    .unwrap()
            };
            let wrong = add(&other, "2026-12-21");
            let same = add(CASE, "2026-12-19");
            let id = add(CASE, "2026-12-21");
            let reader = WorkspaceCell::new(store, || {});
            let task = |id: &str| {
                reader
                    .lock()
                    .unwrap()
                    .workspace()
                    .unwrap()
                    .tasks
                    .into_iter()
                    .find(|t| t.id == id)
                    .unwrap()
            };
            let make = || {
                ModelChat::new([Arc::new(Fake::new("policy-test", mode)) as Arc<dyn ModelDriver>])
                    .with_history(dir.path().join("chat.db"))
            };
            let app = make();
            let input = ask(&app, CASE, &format!("{action}待办变更验收"));
            let req = input.request_id.clone();
            let first = app
                .send_with_reader(input, &sink, Some(&reader))
                .await
                .unwrap();
            let sid = first.conversation_id.unwrap();
            let card = first.interaction.unwrap();
            assert_eq!(card.permission.unwrap().capability, "case.tasks");
            let app = make();
            let mut next = ask(&app, CASE, "获取原答复");
            next.collect_request_id = Some(req.clone());
            next.conversation_id = Some(sid.clone());
            next.decision = Some(super::Decision {
                id: card.id,
                answer: None,
                selected: vec![usize::from(action == "拒读")],
            });
            let reply = app
                .send_with_reader(next, &sink, Some(&reader))
                .await
                .unwrap();
            let draft = reply.steps.into_iter().find_map(|s| s.work);
            if action == "拒读" {
                assert!(draft.is_none());
                continue;
            }
            let draft = draft.unwrap();
            let change = draft.change.as_ref().unwrap();
            assert_eq!(change.before.id, id);
            assert!(!task(&id).completed);
            assert_eq!(task(&id).due_date.as_deref(), Some("2026-12-21"));
            let app = make();
            let session = app.session("actor", &sid).unwrap();
            let review = || Review {
                request_id: req.clone(),
                kind: Kind::Task,
                decision: Decision::Confirm,
                proposal_id: Some(draft.proposal_id),
                body: draft.body.clone(),
                due: draft.due.clone(),
                schedule: None,
            };
            let commit = |case: &str, r| session.review_work(&reader.lock().unwrap(), case, 0, r);
            assert!(commit(&other, review()).is_err());
            assert!(commit(
                CASE,
                Review {
                    proposal_id: None,
                    ..review()
                }
            )
            .is_err());
            match action {
                "过期" => {
                    reader.lock().unwrap().toggle_task(&id, true).unwrap();
                    assert_eq!(
                        commit(CASE, review()).unwrap_err().code,
                        "agent_task_changed"
                    );
                    assert!(session.turns().unwrap()[0].receipts.is_empty());
                }
                "拒绝" => {
                    assert!(commit(
                        CASE,
                        Review {
                            decision: Decision::Reject,
                            ..review()
                        }
                    )
                    .unwrap()
                    .id
                    .is_none());
                    assert!(commit(CASE, review()).is_err());
                    assert_eq!(task(&id).due_date.as_deref(), Some("2026-12-21"));
                }
                _ => {
                    if change.complete {
                        assert!(commit(
                            CASE,
                            Review {
                                body: "偷换".into(),
                                ..review()
                            }
                        )
                        .is_err());
                    }
                    let receipt = commit(CASE, review()).unwrap();
                    assert_eq!(receipt.id.as_ref(), Some(&id));
                    assert_eq!(task(&id).completed, change.complete);
                    assert_eq!(task(&id).due_date, review().due);
                    assert_eq!(receipt, commit(CASE, review()).unwrap());
                    if action == "丢回执" {
                        let db = app.history().unwrap().open().unwrap();
                        db.execute("UPDATE turns SET receipts='{}' WHERE request_id=?", [&req])
                            .unwrap();
                        db.execute("DELETE FROM action_decisions WHERE action_id=?", [&req])
                            .unwrap();
                        reader.lock().unwrap().toggle_task(&id, true).unwrap();
                        assert!(commit(
                            CASE,
                            Review {
                                decision: Decision::Reject,
                                ..review()
                            }
                        )
                        .is_err());
                        assert!(commit(
                            CASE,
                            Review {
                                body: "篡改".into(),
                                ..review()
                            }
                        )
                        .is_err());
                        assert_eq!(receipt, commit(CASE, review()).unwrap());
                        assert!(task(&id).completed);
                    }
                }
            }
            assert!(!task(&wrong).completed && !task(&same).completed);
            assert_eq!(task(&same).due_date.as_deref(), Some("2026-12-19"));
            assert_eq!(task(&wrong).due_date.as_deref(), Some("2026-12-21"));
        }
    }
}

#[tokio::test]
async fn refused_or_recycled_records_are_not_written_by_replay() {
    use super::super::agent::extensions::{Capability, Offer};
    for bad in [
        serde_json::json!({"body":"ok","caseId":CASE}),
        serde_json::json!({"body":"ok","confirmed":true}),
        serde_json::json!({"body":"ok","due":"2026-02-31"}),
        serde_json::json!({"body":" "}),
    ] {
        assert!(Kind::Task.propose(&bad, &Offer::default()).is_err());
    }
    let dir = tempfile::tempdir().unwrap();
    let mut store = hm_core::Store::open(&dir.path().join("work.db")).unwrap();
    store.seed_example(CASE).unwrap();
    let make = || {
        ModelChat::new([
            Arc::new(Fake::new("policy-test", HistoryMode::Messages)) as Arc<dyn ModelDriver>
        ])
        .with_history(dir.path().join("chat.db"))
    };
    let app = make();
    let workspace = WorkspaceCell::new(store, || {});
    for (question, reject) in [
        ("写入工作记录", true),
        ("写入工作记录", false),
        ("普通答复", false),
    ] {
        let input = ask(&app, CASE, question);
        let request_id = input.request_id.clone();
        let reply = app
            .send_with_reader(input, &sink, Some(&workspace))
            .await
            .unwrap();
        let sid = reply.conversation_id.unwrap();
        let proposal_id = reply
            .steps
            .into_iter()
            .find_map(|s| s.work)
            .map(|d| d.proposal_id);
        assert_eq!(proposal_id.is_some(), question == "写入工作记录");
        let review = |decision| Review {
            request_id: request_id.clone(),
            kind: Kind::Record,
            decision,
            proposal_id,
            schedule: None,
            body: "已收两份对账单".into(),
            due: None,
        };
        let mut store = workspace.lock().unwrap();
        let before = store.workspace().unwrap().work_records.len();
        let result = app
            .session("actor", &sid)
            .unwrap()
            .review_work(
                &store,
                CASE,
                0,
                review(if reject {
                    Decision::Reject
                } else {
                    Decision::Confirm
                }),
            )
            .unwrap();
        let after = store.workspace().unwrap();
        assert_eq!(after.work_records.len(), before + usize::from(!reject));
        let app2 = make();
        let session = app2.session("actor", &sid).unwrap();
        if reject {
            assert!(result.id.is_none());
            assert!(session
                .review_work(&store, CASE, 0, review(Decision::Confirm))
                .is_err());
        } else {
            let id = result.id.as_ref().unwrap();
            store.trash_item("record", id).unwrap();
            assert_eq!(
                result,
                session
                    .review_work(&store, CASE, 0, review(Decision::Confirm))
                    .unwrap()
            );
            assert!(store.deleted_records().unwrap().iter().any(|r| r.id == *id));
        }
    }
}

#[tokio::test]
async fn event_uses_calendar_validation_and_stays_bound_to_approved_times() {
    use super::super::agent::extensions::{Capability, Offer};
    let offer = Offer::default();
    let all_day = serde_json::json!({"body":"到场","schedule":{"startDate":"2026-12-19","endDate":"2026-12-19"}});
    assert!(Kind::Event.propose(&all_day, &offer).is_ok());
    assert!(Kind::Record.propose(&all_day, &offer).is_err());
    for invalid in [
        serde_json::json!({"body":"没有日期"}),
        serde_json::json!({"body":"到场","schedule":{"startDate":"2026-12-19","endDate":"2026-12-18"}}),
        serde_json::json!({"body":"到场","schedule":{"startDate":"2026-12-19","endDate":"2026-12-19","startTime":"10:00"}}),
        serde_json::json!({"body":"到场","schedule":{"startDate":"2026-12-19","endDate":"2026-12-19","reminderMinutes":5}}),
    ] {
        assert!(Kind::Event.propose(&invalid, &offer).is_err());
    }
    let dir = tempfile::tempdir().unwrap();
    let mut store = hm_core::Store::open(&dir.path().join("work.db")).unwrap();
    store.seed_example(CASE).unwrap();
    let workspace = WorkspaceCell::new(store, || {});
    let model = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
    let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
        .with_history(dir.path().join("chat.db"));
    let input = ask(&app, CASE, "拟定核对日程");
    let request_id = input.request_id.clone();
    let reply = app
        .send_with_reader(input, &sink, Some(&workspace))
        .await
        .unwrap();
    let sid = reply.conversation_id.unwrap();
    let d = reply.steps.into_iter().find_map(|s| s.work).unwrap();
    let mut schedule = d.schedule.unwrap();
    schedule.location = "修改后地点".into();
    let review = || Review {
        kind: Kind::Event,
        request_id: request_id.clone(),
        decision: Decision::Confirm,
        body: d.body.clone(),
        proposal_id: Some(d.proposal_id),
        due: None,
        schedule: Some(schedule.clone()),
    };
    let session = app.session("actor", &sid).unwrap();
    {
        let store = workspace.lock().unwrap();
        let n = store.workspace().unwrap().calendar_events.len();
        let save = |r| session.review_work(&store, CASE, 0, r);
        let mut invalid = review();
        invalid.schedule.as_mut().unwrap().end_time = Some("09:15".into());
        assert!(save(invalid).is_err());
        assert_eq!(store.workspace().unwrap().calendar_events.len(), n);
        let receipt = save(review()).unwrap();
        assert_eq!(receipt, save(review()).unwrap());
        let mut changed = review();
        changed.schedule.as_mut().unwrap().end_time = Some("11:15".into());
        assert!(save(changed).is_err());
        let events = store.workspace().unwrap().calendar_events;
        assert_eq!(events.len(), n + 1);
        let event = events
            .iter()
            .find(|e| Some(&e.id) == receipt.id.as_ref())
            .unwrap();
        assert_eq!(event.location, "修改后地点");
        assert_eq!(event.case_id.as_deref(), Some(CASE));
        assert_eq!(event.reminder_minutes, None);
        assert_eq!(event.end_time.as_deref(), Some("11:00"));
        store.delete_calendar_event(&event.id).unwrap();
        app.history()
            .unwrap()
            .open()
            .unwrap()
            .execute(
                "UPDATE turns SET receipts='{}' WHERE request_id=?",
                [&request_id],
            )
            .unwrap();
        assert!(save(review()).is_err());
        assert_eq!(store.workspace().unwrap().calendar_events.len(), n);
    }
}
