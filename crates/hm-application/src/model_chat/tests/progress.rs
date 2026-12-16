use super::{
    permissions::{ask, Reader},
    *,
};
use std::sync::atomic::AtomicUsize;

const INITIAL: &str = r#"{"tool":"extension","name":"plan.update","input":{"items":[{"text":"核对签收","state":"in_progress"},{"text":"查找附件","state":"pending"}]}}"#;

pub(super) fn reply(question: &str) -> &'static str {
    if question.ends_with("计划样案") {
        assert!(question.contains("plan.update"));
        return INITIAL;
    }
    assert!(question.contains("本轮最新办理计划"));
    if question.contains("用户补充（仅供本任务参考") {
        assert!(question.contains("核对签收"));
        return r#"{"tool":"extension","name":"plan.update","input":{"items":[{"text":"核对签收","state":"completed"},{"text":"查找附件","state":"blocked"}]}}"#;
    }
    if question.contains("blocked\"") {
        return "仍需附件。";
    }
    r#"{"tool":"extension","name":"user.ask","input":{"prompt":"有无签收？","options":["已签收","待核对"]}}"#
}

#[tokio::test]
async fn planner_only_never_executes_tool_calls_or_delivers_artifacts() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let dir = tempfile::tempdir().unwrap();
        let model = Arc::new(Fake::new("policy-test", mode));
        let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("history.db"));
        let reader = Reader(AtomicUsize::new(0));
        let preview = |text| {
            let mut turn = ask(&app, CASE, text);
            turn.plan_only = true;
            turn
        };
        let mut conflict = preview("/plan 查阅本案当事人");
        conflict.case_agent = true;
        assert_eq!(
            app.send_with_reader(conflict, &sink, Some(&reader))
                .await
                .err()
                .unwrap()
                .code,
            "agent_plan_conflict"
        );
        assert!(model.seen.lock().unwrap().is_empty());
        for text in ["/plan 查阅本案当事人", "/plan 请交付示例", "/plan 追加待办"] {
            let out = app
                .send_with_reader(preview(text), &sink, Some(&reader))
                .await
                .unwrap();
            assert_eq!(out.state, Finish::Complete);
            assert!(out.steps.is_empty() && out.documents.is_empty() && out.interaction.is_none());
            assert!(out.answer.contains("未调用其他案笺工具"));
        }
        let result = app
            .send_with_reader(preview("/plan 计划样案"), &sink, Some(&reader))
            .await
            .unwrap();
        let plan = result.steps[0].plan.as_ref().unwrap();
        assert!(plan.proposed);
        assert!(plan
            .items
            .iter()
            .all(|i| i.state == agent::progress::Status::Pending));
        assert_eq!(model.seen.lock().unwrap().len(), 4);
        assert_eq!(reader.0.load(Ordering::SeqCst), 0);
    }
}

#[tokio::test]
async fn latest_snapshot_is_restored_for_its_owner_and_supplied_to_next_step() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let dir = tempfile::tempdir().unwrap();
        let model = Arc::new(Fake::new("policy-test", mode));
        let create = || {
            ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
                .with_history(dir.path().join("history.db"))
        };
        let reader = Reader(AtomicUsize::new(0));
        let app = create();
        let input = ask(&app, CASE, "办理计划样案");
        let id = input.request_id.clone();
        let out = app
            .send_with_reader(input, &sink, Some(&reader))
            .await
            .unwrap();
        assert_eq!(out.state, Finish::Waiting);
        let session = out.conversation_id.unwrap();
        let expected = out.steps[0].plan.clone().unwrap();
        assert!(!expected.proposed);
        assert_eq!(model.seen.lock().unwrap().len(), 2);
        drop(app);
        let app = create();
        let pending = |owner: &str| {
            app.pending_for_owner(
                CASE.into(),
                "policy-test".into(),
                "p".into(),
                Some(&session),
                || Ok(owner.into()),
            )
        };
        assert!(pending("other").is_err());
        let job = pending("actor").unwrap().unwrap();
        assert_eq!(job.plan, Some(expected));
        let mut next = ask(&app, CASE, "继续");
        next.collect_request_id = Some(id);
        next.conversation_id = Some(session);
        next.decision = Some(Decision {
            id: job.interaction.unwrap().id,
            selected: vec![0],
            answer: Some(UserAnswer {
                note: String::new(),
                skip: false,
            }),
        });
        app.prepare_interactive(&mut next).unwrap();
        let result = app
            .send_with_reader(next, &sink, Some(&reader))
            .await
            .unwrap();
        assert_eq!(result.answer, "仍需附件。");
        let steps: Vec<_> = result
            .steps
            .iter()
            .filter_map(|s| s.plan.as_ref())
            .collect();
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[1].items[1].state, agent::progress::Status::Blocked);
        assert_eq!(model.seen.lock().unwrap().len(), 4);
        assert_eq!(reader.0.load(Ordering::SeqCst), 0);
    }
}
