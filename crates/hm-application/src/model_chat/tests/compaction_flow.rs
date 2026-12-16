use super::{goal::scripted, permissions::ask, *};
use crate::model_chat::compaction::Command;

#[tokio::test]
async fn manual_summary_is_local_reversible_scoped_and_survives_restart() {
    let dir = tempfile::tempdir().unwrap();
    let model = scripted(
        HistoryMode::Messages,
        &[
            "第1份核验原话",
            "第2份",
            "第3份",
            "第4份",
            "承接前文",
            "恢复普通上下文",
        ],
    );
    let case = Uuid::nil().to_string();
    let make = || {
        ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("jobs.db"))
    };
    let mut id = None;
    let original =
        "不得将另案三万元计入。".to_owned() + &"材料中段。".repeat(250) + "交付签名仍待核实";
    for question in [&original, "复核第二份", "新问题一", "新问题二"] {
        let app = make();
        let mut q = ask(&app, &case, question);
        q.conversation_id = id;
        id = app.send(q, &sink).await.unwrap().conversation_id;
    }
    let session = id.unwrap();
    let app = make();
    // Also exercise an upgrade. The only source for historical excerpts
    // must be the model's checkpoint, not the saved display transcript.
    let db = app.history().unwrap().open().unwrap();
    db.execute(
        "UPDATE sessions SET checkpoint=json_remove(checkpoint,'$.trail') WHERE id=?",
        [&session],
    )
    .unwrap();
    drop(db);
    let cmd = |c| app.compact("actor", &case, &session, c);
    assert!(app
        .compact("another", &case, &session, Command::Preview)
        .is_err());
    assert!(app
        .compact("actor", CASE, &session, Command::Preview)
        .is_err());
    let first = cmd(Command::Preview).unwrap();
    assert!(first.supported && !first.active);
    assert_eq!(first.through, 2);
    assert_eq!(first.remaining, 2);
    assert!(first.text.contains("不得将另案三万元计入") && first.text.contains("交付签名仍待核实"));
    assert!(first.bytes < first.original_bytes);
    let active = cmd(Command::Apply {
        revision: first.revision.clone(),
    })
    .unwrap();
    assert!(active.active);
    assert!(cmd(Command::Reset {
        revision: first.revision
    })
    .is_err());
    assert_eq!(model.questions.lock().unwrap().len(), 4);
    drop(app);
    let app = make();
    let mut q = ask(&app, &case, "请接着核对");
    q.conversation_id = Some(session.clone());
    app.send(q, &sink).await.unwrap();
    assert_eq!(model.prior.lock().unwrap()[4].len(), 2);
    assert!(model.questions.lock().unwrap()[4].contains(&first.text));
    let turns = app.history().unwrap().turns(&session).unwrap();
    assert_eq!(turns[0].question, original);
    assert_eq!(turns.len(), 5);
    assert!(app
        .compact(
            "actor",
            &case,
            &session,
            Command::Reset {
                revision: active.revision
            }
        )
        .is_err());
    let next = app
        .compact("actor", &case, &session, Command::Preview)
        .unwrap();
    assert!(next.active);
    let reset = app
        .compact(
            "actor",
            &case,
            &session,
            Command::Reset {
                revision: next.revision,
            },
        )
        .unwrap();
    assert!(!reset.active);
    let mut q = ask(&app, &case, "撤回后继续");
    q.conversation_id = Some(session.clone());
    app.send(q, &sink).await.unwrap();
    assert_eq!(model.prior.lock().unwrap()[5].len(), 5);
    assert!(model.prior.lock().unwrap()[5][0]
        .input
        .question
        .contains(&original));
    assert!(!model.questions.lock().unwrap()[5].contains("早期会话摘录"));
}
#[tokio::test]
async fn provider_session_without_local_history_never_claims_compaction() {
    let dir = tempfile::tempdir().unwrap();
    let model = scripted(HistoryMode::ProviderSession, &["已接收"]);
    let case = Uuid::nil().to_string();
    let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
        .with_history(dir.path().join("jobs.db"));
    let session = app
        .send(ask(&app, &case, "请确认"), &sink)
        .await
        .unwrap()
        .conversation_id
        .unwrap();
    let preview = app
        .compact("actor", &case, &session, Command::Preview)
        .unwrap();
    assert!(!preview.supported);
    assert!(app
        .compact(
            "actor",
            &case,
            &session,
            Command::Apply {
                revision: preview.revision
            }
        )
        .is_err());
    assert_eq!(model.seen.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn automatic_summary_reaches_driver_when_old_turns_exceed_text_budget() {
    let dir = tempfile::tempdir().unwrap();
    let long_answer = "早期助手结论仅供核对".to_string() + &"未确认占位".repeat(8500) + "末句复核";
    let model = scripted(HistoryMode::Messages, &[&long_answer, "已归类", "继续复核"]);
    let case = Uuid::nil().to_string();
    let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
        .with_history(dir.path().join("jobs.db"));
    let session = app
        .send(ask(&app, &case, "请记住交付不能推定付款"), &sink)
        .await
        .unwrap()
        .conversation_id
        .unwrap();
    for q in ["标记问题", "核对时间线"] {
        let mut input = ask(&app, &case, q);
        input.conversation_id = Some(session.clone());
        app.send(input, &sink).await.unwrap();
    }
    let questions = model.questions.lock().unwrap();
    assert!(questions[2].contains("请记住交付不能推定付款") && questions[2].contains("末句复核"));
    assert!(!questions[2].contains(&long_answer));
    assert_eq!(model.prior.lock().unwrap()[2].len(), 1);
    let thread = app
        .history()
        .unwrap()
        .checkpoint(
            &session,
            &Scope {
                case_id: case,
                provider: "policy-test".into(),
                connection: "p".into(),
            },
        )
        .unwrap()
        .unwrap();
    assert_eq!(thread.last_steps[0].summary.as_ref().unwrap().turns, [1]);
    assert_eq!(thread.last_steps[0].omitted_turns, 1);
}
