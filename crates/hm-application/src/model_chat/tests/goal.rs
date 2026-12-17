use super::{
    permissions::{ask, Reader},
    source_access::resume,
    *,
};
use agent::goal::State;
use std::sync::atomic::AtomicUsize;

const PLAN: &str = r#"{"tool":"extension","name":"plan.update","input":{"items":[{"text":"核对诉讼立场","tool":"case.parties","state":"in_progress"},{"text":"整理审查步骤","tool":"skill.draft","state":"pending"}]}}"#;
const READ: &str = r#"{"tool":"parties","offset":0}"#;
const AUTHOR: &str = r#"{"tool":"extension","name":"skill.draft","input":{"name":"冲突核查","description":"比对不同角色","instructions":"先核对诉讼地位，再列冲突","dependencies":["case.parties"]}}"#;

pub(super) fn scripted(mode: HistoryMode, replies: &[&str]) -> Arc<Fake> {
    let model = Arc::new(Fake::new("policy-test", mode));
    model
        .replies
        .lock()
        .unwrap()
        .extend(replies.iter().map(|s| s.to_string()));
    model
}

#[tokio::test]
async fn premature_completion_and_skipped_prerequisites_return_to_the_original_goal() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let dir = tempfile::tempdir().unwrap();
        let model = scripted(mode, &[PLAN, AUTHOR, "所有工作已完成", READ, AUTHOR]);
        let make = || {
            ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
                .with_history(dir.path().join("jobs.db"))
        };
        let app = make();
        let reader = Reader(AtomicUsize::new(0));
        let objective = "核对诉讼立场，再保存可复用的方法";
        let input = ask(&app, CASE, objective);
        let request = input.request_id.clone();
        let first = app
            .send_with_reader(input, &sink, Some(&reader))
            .await
            .unwrap();
        assert_eq!(first.state, Finish::Waiting);
        assert!(
            matches!(app.compact("actor",CASE,first.conversation_id.as_deref().unwrap(),crate::model_chat::compaction::Command::Preview),
            Err(e) if e.code=="model_turn_pending")
        );
        assert_eq!(reader.0.load(Ordering::SeqCst), 0);
        assert!(first.steps.iter().all(|s| s.skill.is_none()));
        drop(app);
        let app = make();
        let done = app
            .send_with_reader(
                resume(&app, CASE, &request, &first, &[0]),
                &sink,
                Some(&reader),
            )
            .await
            .unwrap();
        assert_eq!(reader.0.load(Ordering::SeqCst), 1);
        assert!(done.answer.contains("冲突核查"));
        assert_eq!(
            done.steps
                .iter()
                .filter_map(|s| s.receipt.as_ref().map(|r| r.state))
                .collect::<Vec<_>>(),
            [State::Observed, State::Review]
        );
        let qs = model.questions.lock().unwrap();
        assert_eq!(qs.len(), 5);
        assert!(qs.iter().all(|q| q.contains(objective)));
        assert!(!qs[2].contains("核对用机密标记392"));
        assert!(qs[4].contains("核对用机密标记392"));
        assert!(app
            .history()
            .unwrap()
            .user_skill_index("actor", CASE)
            .unwrap()
            .is_empty());
    }
}

#[tokio::test]
async fn older_tool_results_are_reduced_only_under_pressure_and_current_text_is_intact() {
    let dir = tempfile::tempdir().unwrap();
    let model = scripted(
        HistoryMode::Messages,
        &[
            r#"{"tool":"extension","name":"plan.update","input":{"items":[{"text":"按页查阅","state":"in_progress"},{"text":"核对末段","state":"pending"}]}}"#,
        ],
    );
    for offset in 100..118 {
        model
            .replies
            .lock()
            .unwrap()
            .push_back(serde_json::json!({"tool":"parties","offset":offset}).to_string());
    }
    model
        .replies
        .lock()
        .unwrap()
        .push_back("已核对末段".to_string());
    let make = || {
        ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("run.db"))
    };
    let reader = Reader(AtomicUsize::new(0));
    let original = "分别核对各段。不要把不同案件的款项相加。";
    let start = ask(&make(), CASE, original);
    let request = start.request_id.clone();
    let mut result = make()
        .send_with_reader(start, &sink, Some(&reader))
        .await
        .unwrap();
    for _ in 0..18 {
        assert_eq!(result.state, Finish::Waiting);
        let app = make();
        result = app
            .send_with_reader(
                resume(&app, CASE, &request, &result, &[0]),
                &sink,
                Some(&reader),
            )
            .await
            .unwrap();
    }
    assert_eq!(result.answer, "已核对末段");
    {
        let qs = model.questions.lock().unwrap();
        assert!(qs.last().unwrap().contains("第117条中段"));
        assert!(qs.last().unwrap().contains("第117条末句✓"));
        let past = model.prior.lock().unwrap();
        let before = serde_json::to_string(&past[6]).unwrap();
        assert!(before.contains("第100条中段") && !before.contains("中间省略"));
        let final_history = past.last().unwrap();
        assert!(final_history[0].input.question.contains(original));
        let after = serde_json::to_string(final_history).unwrap();
        assert!(
            after.contains("第100条首句")
                && after.contains("第100条末句✓")
                && after.contains("中间省略")
        );
        assert!(!after.contains("第100条中段"));
        assert!(after.contains("第116条中段"));
    }
    let scope = Scope {
        case_id: CASE.into(),
        provider: "policy-test".into(),
        connection: "p".into(),
    };
    let app = make();
    let thread = app
        .history()
        .unwrap()
        .checkpoint(result.conversation_id.as_deref().unwrap(), &scope)
        .unwrap()
        .unwrap();
    let last = thread.last_steps.last().unwrap();
    assert!(last.input_bytes <= context::API_TEXT_BYTES);
    assert!(last.reduction.as_ref().unwrap().saved_bytes > 50_000);
    assert!(last.reduction.as_ref().unwrap().steps.contains(&2));
    model.replies.lock().unwrap().push_back("继续".into());
    let mut input = ask(&app, CASE, "后续复核");
    input.conversation_id = result.conversation_id.clone();
    app.send_with_reader(input, &sink, Some(&reader))
        .await
        .unwrap();
    let preview = app
        .compact(
            "actor",
            CASE,
            result.conversation_id.as_deref().unwrap(),
            crate::model_chat::compaction::Command::Preview,
        )
        .unwrap();
    assert!(preview.text.contains("计划中待核对 核对末段"));
    assert!(!preview.text.contains("第117条"));
    assert_eq!(reader.0.load(Ordering::Relaxed), 18);
}

#[tokio::test]
async fn denied_read_and_fabricated_plan_updates_cannot_finish_a_goal() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let dir = tempfile::tempdir().unwrap();
        let spoof = PLAN
            .replace("in_progress", "completed")
            .replace("pending", "in_progress");
        let model = scripted(mode, &[PLAN, READ, &spoof, AUTHOR, "成功", "成功", "成功"]);
        let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("jobs.db"));
        let reader = Reader(AtomicUsize::new(0));
        let input = ask(&app, CASE, "先核对身份再保存方法");
        let id = input.request_id.clone();
        let first = app
            .send_with_reader(input, &sink, Some(&reader))
            .await
            .unwrap();
        let last = app
            .send_with_reader(resume(&app, CASE, &id, &first, &[1]), &sink, Some(&reader))
            .await
            .unwrap();
        assert!(!last.answer.contains("成功"));
        assert!(last.steps.iter().all(|s| s.skill.is_none()));
        assert_eq!(last.steps.iter().filter(|s| s.plan.is_some()).count(), 1);
        assert_eq!(reader.0.load(Ordering::SeqCst), 0);
        assert!(last
            .steps
            .iter()
            .any(|s| s.receipt.as_ref().is_some_and(|r| r.state == State::Denied)));
    }
}
