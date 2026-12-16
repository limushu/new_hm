use super::{
    goal::scripted,
    permissions::{ask, Reader},
    *,
};
use crate::model_chat::controls::{Command, Mode, Phase};
use std::sync::atomic::AtomicUsize;

#[tokio::test]
async fn steer_supersedes_unexecuted_action_and_queue_is_owned_ordered_exactly_once() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let dir = tempfile::tempdir().unwrap();
        let model = scripted(
            mode,
            &[
                r#"{"tool":"parties","offset":0}"#,
                "按更正后的金额处理",
                "下一项",
                "最后一项",
            ],
        );
        model.checkpoints.store(true, Ordering::SeqCst);
        let make = || {
            ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
                .with_history(dir.path().join("jobs.db"))
        };
        let app = make();
        let reader = Reader(AtomicUsize::new(0));
        let mut start = ask(&app, CASE, "核对逾期款项");
        start.goal = Some("核对逾期款项".into());
        let id = start.request_id.clone();
        let submitted = AtomicBool::new(false);
        let events = |event: Event| {
            if let Event::Submitted(session) = event {
                if !submitted.swap(true, Ordering::SeqCst) {
                    let add = |mode, text: &str| {
                        app.history()?.control(
                            "actor",
                            CASE,
                            &session,
                            Command::Add {
                                mode,
                                text: text.into(),
                                request: id.clone(),
                            },
                        )
                    };
                    add(Mode::Queue, "另一任务")?;
                    add(
                        Mode::Steer,
                        "只分析金额，不要查阅当事人。18 万中有 3 万属于另案。",
                    )?;
                    add(Mode::Queue, "第二个排队问题")?;
                }
            }
            Ok(())
        };
        let answer = app
            .send_with_reader(start, &events, Some(&reader))
            .await
            .unwrap();
        assert_eq!(answer.answer, "按更正后的金额处理");
        assert_eq!(reader.0.load(Ordering::SeqCst), 0);
        let session = answer.conversation_id.unwrap();
        assert!(answer.steps.iter().any(|s| s
            .direction
            .as_deref()
            .is_some_and(|t| t.contains("属于另案"))));
        assert!(model.questions.lock().unwrap()[1].contains("不要查阅当事人"));
        drop(app);
        let app = make();
        let db = app.history().unwrap();
        let control = |c| db.control("actor", CASE, &session, c);
        let state = control(Command::List).unwrap();
        assert_eq!(state.messages.len(), 2);
        assert_eq!(state.goal.as_ref().unwrap().phase, Phase::Active);
        assert!(db.control("other", CASE, &session, Command::List).is_err());
        assert!(db
            .control(
                "actor",
                &Uuid::new_v4().to_string(),
                &session,
                Command::List
            )
            .is_err());
        assert!(control(Command::Add {
            mode: Mode::Steer,
            request: id,
            text: "来晚的修改".into()
        })
        .is_err());
        let queued = |item: &crate::model_chat::controls::Message| {
            let mut q = ask(&app, CASE, &item.text);
            q.request_id = item.id.clone();
            q.queue_revision = Some(item.revision.clone());
            q.conversation_id = Some(session.clone());
            q
        };
        let try_send = |q| app.send_with_reader(q, &sink, Some(&reader));
        assert!(try_send(queued(&state.messages[1])).await.is_err());
        let first = &state.messages[0];
        let edited = control(Command::Edit {
            id: first.id.clone(),
            revision: first.revision.clone(),
            text: "先查签收日期".into(),
        })
        .unwrap();
        assert!(try_send(queued(first)).await.is_err());
        assert!(control(Command::Remove {
            id: first.id.clone(),
            revision: first.revision.clone()
        })
        .is_err());
        let item = queued(&edited.messages[0]);
        let mut changed = item.clone();
        changed.display.as_mut().unwrap().question = "其他".into();
        assert!(try_send(changed).await.is_err());
        let mut changed = item.clone();
        changed.auto_local = true;
        assert!(try_send(changed).await.is_err());
        assert_eq!(try_send(item.clone()).await.unwrap().answer, "下一项");
        assert!(try_send(item).await.is_err());
        let last = control(Command::List).unwrap();
        assert_eq!(last.messages.len(), 1);
        assert_eq!(
            try_send(queued(&last.messages[0])).await.unwrap().answer,
            "最后一项"
        );
        assert!(control(Command::List).unwrap().messages.is_empty());
        let turns = db.turns(&session).unwrap();
        assert_eq!(turns.len(), 3);
        assert_eq!(turns[0].question, "核对逾期款项");
        assert_eq!(turns[1].question, "先查签收日期");
        if mode == HistoryMode::Messages {
            let past = model.prior.lock().unwrap();
            let original = &past[2][0].input.question;
            assert!(
                original.contains("核对逾期款项") && original.contains("18 万中有 3 万属于另案")
            );
            assert!(!original.contains("已支付"));
            let digest = app
                .compact(
                    "actor",
                    CASE,
                    &session,
                    crate::model_chat::compaction::Command::Preview,
                )
                .unwrap();
            assert!(
                digest.text.contains("18 万中有 3 万属于另案") && digest.text.contains("用户更正")
            );
        }
        let qs = model.questions.lock().unwrap();
        assert_eq!(qs.len(), 4);
        assert!(qs[2].contains("会话目标") && qs[2].ends_with("先查签收日期"));
    }
}

#[tokio::test]
async fn pause_and_resume_at_a_safe_boundary_after_restart_does_not_replay_a_provider_request() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let dir = tempfile::tempdir().unwrap();
        let model = scripted(mode, &[r#"{"tool":"parties","offset":0}"#, "接续成功"]);
        model.checkpoints.store(true, Ordering::SeqCst);
        let make = || {
            ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
                .with_history(dir.path().join("jobs.db"))
        };
        let app = make();
        let reader = Reader(AtomicUsize::new(0));
        let mut input = ask(&app, CASE, "梳理付款证据");
        input.goal = Some("梳理付款证据".into());
        let request = input.request_id.clone();
        let session = Mutex::new(None);
        let first = app
            .send_with_reader(
                input,
                &|event| {
                    if let Event::Submitted(id) = event {
                        let mut slot = session.lock().unwrap();
                        if slot.is_none() {
                            let control = |c| app.history()?.control("actor", CASE, &id, c);
                            let revision = control(Command::List)?.goal.unwrap().revision;
                            control(Command::Change {
                                revision: revision.clone(),
                                phase: Phase::Paused,
                            })?;
                            assert!(control(Command::Change {
                                revision,
                                phase: Phase::Active
                            })
                            .is_err());
                            *slot = Some(id);
                        }
                    }
                    Ok(())
                },
                Some(&reader),
            )
            .await
            .unwrap();
        assert_eq!(first.state, Finish::Stopped);
        let id = session.into_inner().unwrap().unwrap();
        drop(app);
        let app = make();
        let control = |c| app.history()?.control("actor", CASE, &id, c);
        let paused = control(Command::List).unwrap().goal.unwrap();
        assert_eq!(paused.phase, Phase::Paused);
        let resume = || {
            let mut q = ask(&app, CASE, "恢复原任务");
            q.collect_request_id = Some(request.clone());
            q.conversation_id = Some(id.clone());
            app.prepare_interactive(&mut q).unwrap();
            q
        };
        assert_eq!(
            app.send_with_reader(resume(), &sink, Some(&reader))
                .await
                .unwrap()
                .state,
            Finish::Stopped
        );
        assert_eq!(model.questions.lock().unwrap().len(), 1);
        let active = control(Command::SetGoal {
            text: "仅核实本案付款证据的来源".into(),
            revision: Some(paused.revision),
        })
        .unwrap()
        .goal
        .unwrap();
        let done = app
            .send_with_reader(resume(), &sink, Some(&reader))
            .await
            .unwrap();
        assert_eq!(done.answer, "接续成功");
        assert_eq!(reader.0.load(Ordering::SeqCst), 0);
        assert!(model.questions.lock().unwrap()[1].contains("仅核实本案付款证据的来源"));
        assert_eq!(model.questions.lock().unwrap().len(), 2);
        assert_eq!(
            control(Command::Change {
                revision: active.revision,
                phase: Phase::Complete
            })
            .unwrap()
            .goal
            .unwrap()
            .phase,
            Phase::Complete
        );
        assert!(app
            .send_with_reader(resume(), &sink, Some(&reader))
            .await
            .is_err());
    }
}
