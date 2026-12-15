use super::*;
use std::sync::atomic::AtomicUsize;
struct Reader(AtomicUsize);
impl agent::CaseReader for Reader {
    fn check_case(&self, case: &str) -> DriverResult<()> {
        assert_eq!(case, CASE);
        Ok(())
    }
    fn review_target(&self, _: &str, _: &str) -> DriverResult<(FileRef, String)> {
        panic!("no word read")
    }
    fn preview_word(&self, _: &str, _: &FileRef, _: &agent::WordOperation) -> DriverResult<String> {
        panic!("no word write")
    }
    fn observe(
        &self,
        case: &str,
        tool: &agent::Tool,
        _: &[agent::Material],
    ) -> DriverResult<agent::Observation> {
        match tool {
            agent::Tool::Parties { offset: 0 } => assert_eq!(case, CASE),
            agent::Tool::CaseRegister { offset: 0 } => assert_eq!(case, Uuid::nil().to_string()),
            _ => panic!("unexpected tool"),
        }
        self.0.fetch_add(1, Ordering::SeqCst);
        Ok(agent::Observation {
            text: "核对用机密标记392".into(),
            materials: vec![],
            step: agent::Step {
                skill: None,
                label: "已查阅".into(),
                detail: "成功".into(),
                source: None,
                edit: None,
                message: None,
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
            assert_eq!(reader.0.load(Ordering::SeqCst), 0);
            let restart = make();
            let resume = |selection: Option<usize>| {
                let mut input = ask(&restart, case, "获取原答复");
                input.collect_request_id = Some(request.clone());
                input.conversation_id = Some(session.clone());
                input.decision = selection.map(|n| Decision {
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
