use super::*;
use std::sync::atomic::AtomicUsize;
pub(super) struct Reader(pub(super) AtomicUsize);
impl agent::CaseReader for Reader {
    fn check_case(&self, case: &str) -> DriverResult<()> {
        assert_eq!(case, CASE);
        Ok(())
    }
    fn review_target(&self, _: &str, _: &str) -> DriverResult<(FileRef, String)> {
        panic!("no word read")
    }
    fn preview_word(
        &self,
        _: &str,
        _: &FileRef,
        _: &agent::WordOperation,
    ) -> DriverResult<agent::WordPreview> {
        panic!("no word write")
    }
    fn observe(
        &self,
        case: &str,
        tool: &agent::Tool,
        _: &[agent::Material],
    ) -> DriverResult<agent::Observation> {
        match tool {
            agent::Tool::Parties {
                offset: 0 | 100..=120,
            } => assert_eq!(case, CASE),
            agent::Tool::CaseRegister { offset: 0 } => assert_eq!(case, Uuid::nil().to_string()),
            _ => panic!("unexpected tool"),
        }
        self.0.fetch_add(1, Ordering::SeqCst);
        Ok(agent::Observation {
            text: match tool {
                agent::Tool::Parties { offset: 120 } => super::retained::large_text(),
                agent::Tool::Parties {
                    offset: n @ 100..=120,
                } => format!(
                    "第{n}条首句{}第{n}条中段{}第{n}条末句✓",
                    "我🌏".repeat(700),
                    "文字".repeat(730)
                ),
                _ => "核对用机密标记392".into(),
            },
            materials: vec![],
            handles: vec![],
            step: agent::Step {
                label: "已查阅".into(),
                detail: "成功".into(),
                ..Default::default()
            },
        })
    }
}

pub(super) fn ask(app: &ModelChat, case: &str, text: &str) -> Input {
    let mut input = req("policy-test", None, text);
    input.case_id = case.into();
    input.display = Some(history::DisplayQuestion {
        question: text.into(),
        refs: vec![],
    });
    assert!(app.prepare_interactive(&mut input).unwrap());
    input.tool_owner = Some("actor".into());
    input
}

#[tokio::test]
async fn no_grant_prompts_before_io_and_one_decision_survives_restart_in_both_transports() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        for (case, question, expected, choice) in [
            (CASE, "查阅本案当事人", "case.parties", 0),
            (CASE, "查阅本案当事人", "case.parties", 1),
            (
                &Uuid::nil().to_string(),
                "查阅所有在办",
                "register.active",
                0,
            ),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let model = Arc::new(Fake::new("policy-test", mode));
            let make = || {
                ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
                    .with_history(dir.path().join("history.db"))
            };
            let reader = Reader(AtomicUsize::new(0));
            let app = make();
            let first = ask(&app, case, question);
            let request = first.request_id.clone();
            let response = app
                .send_with_reader(
                    first,
                    &|event| {
                        assert!(!matches!(event, Event::Delta(_)));
                        Ok(())
                    },
                    Some(&reader),
                )
                .await
                .unwrap();
            assert_eq!(response.state, Finish::Waiting);
            let session = response.conversation_id.unwrap();
            let card = response.interaction.unwrap();
            assert_eq!(card.permission.as_ref().unwrap().capability, expected);
            assert_eq!(
                card.permission.as_ref().unwrap().remember_minutes,
                (case == CASE).then_some(grants::MINUTES)
            );
            assert_eq!(reader.0.load(Ordering::SeqCst), 0);
            let restart = make();
            let resume = |selection: Option<usize>| {
                let mut input = ask(&restart, case, "获取原答复");
                input.collect_request_id = Some(request.clone());
                input.conversation_id = Some(session.clone());
                input.decision = selection.map(|n| Decision {
                    answer: None,
                    id: card.id.clone(),
                    selected: vec![n],
                });
                assert!(restart.prepare_interactive(&mut input).unwrap());
                input
            };
            let mut stale = resume(Some(0));
            stale.decision.as_mut().unwrap().id = "remote-form".into();
            assert!(restart
                .send_with_reader(stale, &sink, Some(&reader))
                .await
                .is_err());
            let mut wrong = resume(Some(0));
            wrong.tool_owner = Some("someone else".into());
            assert!(restart
                .send_with_reader(wrong, &sink, Some(&reader))
                .await
                .is_err());
            let waiting = restart
                .send_with_reader(resume(None), &sink, Some(&reader))
                .await
                .unwrap();
            assert_eq!(waiting.interaction, Some(card.clone()));
            assert_eq!(model.seen.lock().unwrap().len(), 1);
            assert_eq!(reader.0.load(Ordering::SeqCst), 0);
            if case != CASE {
                assert!(restart
                    .send_with_reader(resume(Some(2)), &sink, Some(&reader))
                    .await
                    .is_err());
            }
            let replay = resume(Some(0));
            let response = restart
                .send_with_reader(resume(Some(choice)), &sink, Some(&reader))
                .await
                .unwrap();
            assert_eq!(response.state, Finish::Complete);
            assert_eq!(response.steps.len(), 1);
            assert_eq!(response.history_saved, Some(true));
            assert_eq!(response.conversation_id.as_deref(), Some(session.as_str()));
            assert!(restart
                .send_with_reader(replay, &sink, Some(&reader))
                .await
                .is_err());
            assert_eq!(reader.0.load(Ordering::SeqCst), usize::from(choice == 0));
            let prompts = model.questions.lock().unwrap();
            assert_eq!(prompts.len(), 2);
            assert!(!prompts[0].contains("普通问答"));
            assert!(prompts[0].contains("尚未授权"));
            assert_eq!(prompts[0].contains("\"parties\""), case == CASE);
            assert!(!prompts[0].contains("机密标记392"));
            assert_eq!(prompts[1].contains("机密标记392"), choice == 0);
            assert_eq!(prompts[1].contains("拒绝"), choice == 1);
            assert!(!prompts[1].contains(&card.id));
            assert_eq!(
                model.seen.lock().unwrap()[1].0.is_some(),
                mode == HistoryMode::ProviderSession
            );
        }
    }
}

#[tokio::test]
async fn interactive_prose_streams_and_does_not_touch_data() {
    let dir = tempfile::tempdir().unwrap();
    let app = ModelChat::new([
        Arc::new(Fake::new("policy-test", HistoryMode::Messages)) as Arc<dyn ModelDriver>
    ])
    .with_history(dir.path().join("history.db"));
    let reader = Reader(AtomicUsize::new(0));
    let seen = AtomicBool::new(false);
    app.send_with_reader(
        ask(&app, CASE, "你好"),
        &|e| {
            if let Event::Delta(text) = e {
                seen.store(text == "yes", Ordering::SeqCst);
            }
            Ok(())
        },
        Some(&reader),
    )
    .await
    .unwrap();
    assert!(seen.load(Ordering::SeqCst));
    assert_eq!(reader.0.load(Ordering::SeqCst), 0);
}

async fn remember(app: &ModelChat, reader: &Reader) -> String {
    let input = ask(app, CASE, "查阅本案当事人");
    let mut approve = ask(app, CASE, "获取原答复");
    approve.collect_request_id = Some(input.request_id.clone());
    let waiting = app
        .send_with_reader(input, &sink, Some(reader))
        .await
        .unwrap();
    let session = waiting.conversation_id.unwrap();
    let card = waiting.interaction.unwrap();
    assert_eq!(card.options.len(), 3);
    approve.decision = Some(Decision {
        answer: None,
        id: card.id,
        selected: vec![2],
    });
    approve.conversation_id = Some(session.clone());
    assert!(app.prepare_interactive(&mut approve).unwrap());
    let reply = app
        .send_with_reader(approve, &sink, Some(reader))
        .await
        .unwrap();
    assert_eq!(reply.state, Finish::Complete);
    assert!(reply.steps[0].detail.contains("30 分钟"));
    session
}
#[tokio::test]
async fn temporary_reads_are_narrow_non_sliding_local_and_revocable() {
    for expire in [true, false] {
        let dir = tempfile::tempdir().unwrap();
        let make = || {
            ModelChat::new([
                Arc::new(Fake::new("policy-test", HistoryMode::Messages)) as Arc<dyn ModelDriver>
            ])
            .with_history(dir.path().join("history.db"))
        };
        let reader = Reader(AtomicUsize::new(0));
        let session = remember(&make(), &reader).await;
        let app = make();
        let history = app.history().unwrap();
        let list = || history.read_leases("actor", grants::Manage::List).unwrap();
        let grants = list();
        assert_eq!(grants.len(), 1);
        let lease = &grants[0];
        assert_eq!(lease.session, session);
        assert_eq!(lease.model, "local-policy-model");
        assert!(!serde_json::to_string(lease).unwrap().contains("机密标记"));
        let revoke = || grants::Manage::Revoke {
            id: lease.id().into(),
        };
        assert!(history.read_leases("other", revoke()).unwrap().is_empty());
        let next = || {
            let mut input = ask(&app, CASE, "查阅本案当事人");
            input.conversation_id = Some(session.clone());
            input
        };
        let auto = app
            .send_with_reader(next(), &sink, Some(&reader))
            .await
            .unwrap();
        assert_eq!(auto.state, Finish::Complete);
        assert!(auto.steps[0].detail.contains("沿用本会话授权"));
        assert_eq!(list()[0].expires, lease.expires);
        let fresh = ask(&app, CASE, "查阅本案当事人");
        assert_eq!(
            app.send_with_reader(fresh, &sink, Some(&reader))
                .await
                .unwrap()
                .state,
            Finish::Waiting
        );
        if expire {
            history
                .open()
                .unwrap()
                .execute("UPDATE assistant_read_leases SET expires=0", [])
                .unwrap();
        } else {
            assert!(history.read_leases("actor", revoke()).unwrap().is_empty());
        }
        assert!(list().is_empty());
        assert_eq!(
            app.send_with_reader(next(), &sink, Some(&reader))
                .await
                .unwrap()
                .state,
            Finish::Waiting
        );
        assert_eq!(reader.0.load(Ordering::SeqCst), 2);
    }
}
#[tokio::test]
async fn revoking_between_local_observation_and_model_submission_stops_the_turn() {
    let dir = tempfile::tempdir().unwrap();
    let model = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
    let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
        .with_history(dir.path().join("history.db"));
    let reader = Reader(AtomicUsize::new(0));
    let session = remember(&app, &reader).await;
    let mut input = ask(&app, CASE, "查阅本案当事人");
    input.conversation_id = Some(session.clone());
    let history = app.history().unwrap();
    let result = app
        .send_with_reader(
            input,
            &|event| {
                if let Event::Step(_) = event {
                    let grants = history.read_leases("actor", grants::Manage::List)?;
                    history.read_leases(
                        "actor",
                        grants::Manage::Revoke {
                            id: grants[0].id().into(),
                        },
                    )?;
                }
                Ok(())
            },
            Some(&reader),
        )
        .await;
    assert_eq!(result.err().unwrap().code, "agent_lease_changed");
    assert_eq!(model.questions.lock().unwrap().len(), 3);
    assert_eq!(reader.0.load(Ordering::SeqCst), 2);
    let mut retry = ask(&app, CASE, "查阅本案当事人");
    retry.conversation_id = Some(session);
    assert_eq!(
        app.send_with_reader(retry, &sink, Some(&reader))
            .await
            .unwrap()
            .state,
        Finish::Waiting
    );
}

#[tokio::test]
async fn a_large_request_keeps_tool_discovery_and_budget_matches_the_actual_call() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let dir = tempfile::tempdir().unwrap();
        let model = Arc::new(Fake::new("policy-test", mode));
        let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("history.db"));
        let reader = Reader(AtomicUsize::new(0));
        let query = "查阅本案当事人";
        let preview = |text_bytes| {
            app.context_budget(
                context::ContextDraft {
                    plan_only: false,
                    local_files: vec![],
                    skill: None,
                    note_query: String::new(),
                    note_owner: Some("actor".into()),
                    specialized: false,
                    case_id: CASE.into(),
                    provider: "policy-test".into(),
                    connection: "p".into(),
                    conversation_id: None,
                    case_agent: false,
                    workspace_read: false,
                    wechat: super::super::WechatIntent::None,
                    text_bytes,
                    files: vec![],
                },
                Some(&reader),
            )
            .unwrap()
        };
        let full = preview(query.len());
        assert_eq!(full.guide.mode, Some(context::GuideMode::Full));
        let text = format!(
            "{}{query}",
            "x".repeat(full.limit_bytes - full.directory_bytes - query.len() + 1)
        );
        let partial = preview(text.len());
        assert_eq!(partial.guide.mode, Some(context::GuideMode::Tools));
        assert!(partial.directory_bytes < full.directory_bytes);
        assert_eq!(
            preview(full.limit_bytes).guide.mode,
            Some(context::GuideMode::Omitted)
        );
        let reply = app
            .send_with_reader(ask(&app, CASE, &text), &sink, Some(&reader))
            .await
            .unwrap();
        assert_eq!(
            reply.interaction.unwrap().permission.unwrap().capability,
            "case.parties"
        );
        assert_eq!(reader.0.load(Ordering::SeqCst), 0);
        let questions = model.questions.lock().unwrap();
        assert_eq!(questions.len(), 1);
        assert_eq!(questions[0].len(), partial.input_bytes);
        assert!(questions[0].ends_with(&text));
        assert!(questions[0].contains(r#""tool":"parties""#));
        assert!(!questions[0].contains("按索引介绍功能"));
    }
}
