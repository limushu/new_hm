use super::{
    permissions::{ask, Reader},
    *,
};
use std::sync::atomic::AtomicUsize;

#[tokio::test]
async fn local_questions_survive_restart_and_cannot_authorize_a_read() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let dir = tempfile::tempdir().unwrap();
        let model = Arc::new(Fake::new("policy-test", mode));
        let create = || {
            ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
                .with_history(dir.path().join("history.db"))
        };
        let reader = Reader(AtomicUsize::new(0));
        let app = create();
        let initial = ask(&app, CASE, "请先问我核对方向");
        let id = initial.request_id.clone();
        let reply = app
            .send_with_reader(initial, &sink, Some(&reader))
            .await
            .unwrap();
        assert_eq!(reply.state, Finish::Waiting);
        let form = reply.interaction.unwrap();
        assert!(form.clarification && form.permission.is_none() && form.multiple);
        assert_eq!(form.options, ["付款", "签收", "当事人"]);
        let session = reply.conversation_id.unwrap();
        drop(app);
        let app = create();
        let resume = |choice| {
            let mut next = ask(&app, CASE, "接续任务");
            next.conversation_id = Some(session.clone());
            next.collect_request_id = Some(id.clone());
            next.decision = choice;
            app.prepare_interactive(&mut next).unwrap();
            next
        };
        let answer = |selected: Vec<usize>, note: &str, skip: bool| Decision {
            id: form.id.clone(),
            selected,
            answer: Some(UserAnswer {
                note: note.into(),
                skip,
            }),
        };
        let waiting = app
            .send_with_reader(resume(None), &sink, Some(&reader))
            .await
            .unwrap();
        assert_eq!(waiting.interaction.as_ref(), Some(&form));
        assert_eq!(model.seen.lock().unwrap().len(), 1);
        for invalid in [
            answer(vec![], " ", false),
            answer(vec![3], "", false),
            answer(vec![0, 0], "", false),
            answer(vec![], "仍提交回答", true),
            answer(vec![1], "", true),
            answer(vec![], &"超".repeat(1001), false),
        ] {
            let error = app
                .send_with_reader(resume(Some(invalid)), &sink, Some(&reader))
                .await
                .err()
                .unwrap();
            assert_eq!(error.code, "model_choice_changed");
        }
        let valid = answer(vec![0, 2], "继续核对身份", false);
        let mut wrong = resume(Some(valid.clone()));
        wrong.tool_owner = Some("another".into());
        assert!(app
            .send_with_reader(wrong, &sink, Some(&reader))
            .await
            .is_err());
        let pending = app
            .send_with_reader(resume(Some(valid.clone())), &sink, Some(&reader))
            .await
            .unwrap();
        let permission = pending.interaction.unwrap();
        assert!(!permission.clarification);
        assert_eq!(
            permission.permission.as_ref().unwrap().capability,
            "case.parties"
        );
        assert_eq!(reader.0.load(Ordering::SeqCst), 0);
        assert_eq!(model.seen.lock().unwrap().len(), 2);
        let prompt = model.questions.lock().unwrap()[1].clone();
        assert!(prompt.contains("继续核对身份"));
        assert!(!prompt.contains("核对用机密标记392"));
        let seen = model.seen.lock().unwrap()[1].clone();
        match mode {
            HistoryMode::ProviderSession => {
                assert_eq!(seen.0.as_deref(), Some("provider-private-cursor"))
            }
            HistoryMode::Messages => assert_eq!(seen.1, 1),
        }
        let reject = Decision {
            id: permission.id,
            selected: vec![1],
            answer: None,
        };
        let mut forged = valid.clone();
        forged.id = reject.id.clone();
        forged.selected = vec![0];
        for stale in [forged, valid] {
            assert!(app
                .send_with_reader(resume(Some(stale)), &sink, Some(&reader))
                .await
                .is_err());
        }
        let result = app
            .send_with_reader(resume(Some(reject)), &sink, Some(&reader))
            .await
            .unwrap();
        assert_eq!(result.state, Finish::Complete);
        assert_eq!(result.history_saved, Some(true));
        assert_eq!(result.steps.len(), 2);
        assert_eq!(reader.0.load(Ordering::SeqCst), 0);
        let restored = create();
        let turns = restored
            .session("actor", &session)
            .unwrap()
            .turns()
            .unwrap();
        assert_eq!(turns.len(), 1);
        assert_eq!(turns[0].question, "请先问我核对方向");
        assert_eq!(turns[0].request_id, id);
        assert!(turns[0].steps[0]
            .detail
            .contains("付款、当事人、继续核对身份"));
        assert!(!turns[0].steps[0].detail.contains("签收"));
        assert!(turns[0].steps[1].detail.contains("拒绝"));
    }
}

#[tokio::test]
async fn answer_or_skip_without_any_selection_or_permission() {
    for (skip, note) in [(false, "先不核对"), (true, ""), (false, "请勿再问")] {
        let dir = tempfile::tempdir().unwrap();
        let model = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
        let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("history.db"));
        let case = Uuid::nil().to_string();
        let first = ask(&app, &case, "请先问我核对方向");
        let mut resume = ask(&app, &case, "继续");
        resume.collect_request_id = Some(first.request_id.clone());
        app.prepare_interactive(&mut resume).unwrap();
        let reply = app.send_with_reader(first, &sink, None).await.unwrap();
        resume.conversation_id = reply.conversation_id;
        resume.decision = Some(Decision {
            id: reply.interaction.unwrap().id,
            selected: vec![],
            answer: Some(UserAnswer {
                skip,
                note: note.into(),
            }),
        });
        let result = app.send_with_reader(resume, &sink, None).await.unwrap();
        assert_eq!(result.state, Finish::Complete);
        assert_eq!(
            result.steps[0].label,
            if skip {
                "已跳过提问"
            } else {
                "已补充任务信息"
            }
        );
        assert_eq!(result.answer, "不推定缺失事实");
        let repeated = note == "请勿再问";
        assert_eq!(
            model.seen.lock().unwrap().len(),
            if repeated { 3 } else { 2 }
        );
        if repeated {
            assert_eq!(result.steps[1].label, "已跳过重复提问");
        }
    }
}

#[test]
fn untrusted_questions_are_bounded_and_cannot_preselect_or_request_grants() {
    use super::super::agent::{
        clarification::AskUser,
        extensions::{Capability, Offer},
    };
    let spec = Offer::default();
    let valid = serde_json::json!({"prompt":"补充时间"});
    assert!(AskUser.propose(&valid, &spec).is_ok());
    for invalid in [
        serde_json::json!({"prompt":"   "}),
        serde_json::json!({"prompt":"核对","permission":{}}),
        serde_json::json!({"prompt":"核对","selected":[1]}),
        serde_json::json!({"prompt":"核对","options":["甲"," 甲"]}),
        serde_json::json!({"prompt":"核对","options":[""]}),
        serde_json::json!({"prompt":"核对","options":["a","b","c","d","e","f","g","h","i"]}),
    ] {
        assert!(AskUser.propose(&invalid, &spec).is_err());
    }
}
