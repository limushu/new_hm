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
