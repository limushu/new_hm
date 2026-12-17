use super::{
    permissions::{ask, Reader},
    source_access::resume,
    *,
};
use crate::model_chat::profile::{Command, Report, Role, Settings};
use std::sync::atomic::AtomicUsize;

async fn inspect(app: &ModelChat, owner: &str, case: &str) -> Report {
    app.settings(
        owner,
        case,
        ("policy-test", "p"),
        None,
        Command::Inspect,
        || Ok(()),
    )
    .await
    .unwrap()
}
fn save(state: &Report, workspace: Settings, local: Settings) -> Command {
    Command::Save {
        version: state.version.clone(),
        workspace,
        local,
    }
}
fn policy() -> Settings {
    Settings {
        rule: "个人偏好甲".into(),
        role: Some(Role::Review),
        disabled: vec!["case.task.draft".into()],
        ..Default::default()
    }
}
fn narrow() -> Settings {
    Settings {
        rule: "仅本案乙".into(),
        role: Some(Role::Evidence),
        steps: Some(1),
        planned: Some(3),
        ..Default::default()
    }
}
#[tokio::test]
async fn preferences_follow_principal_and_destination_across_restart_and_do_not_grant_actions() {
    let dir = tempfile::tempdir().unwrap();
    let driver = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
    let app = || {
        ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("profile.db"))
    };
    let first = app();
    let apply = |command| {
        first.settings(
            "actor",
            CASE,
            ("policy-test", "p"),
            None,
            command,
            || Ok(()),
        )
    };
    let start = inspect(&first, "actor", CASE).await;
    assert_eq!(start.effective.steps, 6);
    for data in [
        Settings {
            steps: Some(5),
            planned: Some(2),
            ..narrow()
        },
        Settings {
            rule: "甲".repeat(1201),
            ..narrow()
        },
        Settings {
            disabled: vec!["user.ask".into()],
            ..narrow()
        },
    ] {
        assert!(
            matches!(apply(save(&start,policy(),data)).await,Err(e) if e.code=="agent_settings_invalid")
        );
    }
    let settings = apply(save(&start, policy(), narrow())).await.unwrap();
    assert_eq!(settings.effective.role, Role::Evidence);
    assert_eq!(settings.effective.disabled, ["case.task.draft"]);
    let catalog = |owner: &str, model: &str, plan_only| {
        let tools = first
            .draft_catalog(
                owner,
                CASE,
                true,
                false,
                WechatIntent::None,
                CatalogDraft {
                    session: None,
                    provider: "policy-test".into(),
                    connection: "p".into(),
                    model: model.into(),
                    plan_only,
                    question: "核对流水".into(),
                },
            )
            .unwrap();
        let rows = serde_json::to_value(tools).unwrap();
        let row = |id: &str| {
            rows.as_array()
                .unwrap()
                .iter()
                .find(|r| r["id"] == id)
                .unwrap()
                .clone()
        };
        (row("case.task.draft"), row("case.read"), row("plan.update"))
    };
    let (off, read, _) = catalog("actor", "local-policy-model", false);
    assert_eq!(off["blocked"], "settings");
    assert_eq!(off["available"], false);
    assert_eq!(read["available"], true);
    assert_eq!(
        catalog("other", "local-policy-model", false).0["available"],
        true
    );
    assert_eq!(catalog("actor", "other-model", false).0["available"], true);
    let (_, read, progress) = catalog("actor", "local-policy-model", true);
    assert_eq!(read["blocked"], "plan");
    assert_eq!(read["available"], false);
    assert_eq!(read["requestable"], false);
    assert_eq!(progress["available"], true);
    assert!(driver.seen.lock().unwrap().is_empty());
    assert!(
        matches!(apply(save(&start,Settings::default(),Settings::default())).await,Err(e) if e.code=="agent_settings_changed")
    );
    let estimate = |model: &str| {
        let mut draft:context::ContextDraft=serde_json::from_value(serde_json::json!({
            "provider":"policy-test","caseId":CASE,"connection":"p","textBytes":30,"caseAgent":false,"files":[]
        })).unwrap();
        draft.note_owner = Some("actor".into());
        first.context_budget_for(draft, None, model).unwrap()
    };
    let applied = estimate("local-policy-model");
    let other = estimate("other-model");
    assert!(applied.tool_bytes > other.tool_bytes);
    assert!(applied.directory_bytes < other.directory_bytes);
    let second = app();
    let another = inspect(&second, "actor", &Uuid::new_v4().to_string()).await;
    assert_eq!(another.effective.role, Role::Review);
    assert_eq!(another.local, Settings::default());
    assert_eq!(
        inspect(&second, "other", CASE).await.workspace,
        Settings::default()
    );
    assert!(second
        .history()
        .unwrap()
        .profile(
            &Scope {
                provider: "policy-test".into(),
                case_id: CASE.into(),
                connection: "p".into()
            },
            "actor",
            "another-model"
        )
        .unwrap()
        .is_none());
    let reader = Reader(AtomicUsize::new(0));
    let blocked = second
        .send_with_reader(ask(&second, CASE, "追加待办"), &sink, Some(&reader))
        .await
        .unwrap();
    assert!(blocked.answer.contains("没有可用"));
    assert!(blocked.steps.iter().all(|s| s.work.is_none()));
    let public = serde_json::to_string(&blocked.steps).unwrap();
    assert!(
        !public.contains("个人偏好甲")
            && !public.contains("仅本案乙")
            && public.contains("证据核查")
    );
    let sent = driver.questions.lock().unwrap()[0].clone();
    assert!(
        sent.contains("另案归属")
            && sent.find("个人偏好甲").unwrap() < sent.find("仅本案乙").unwrap()
    );
    assert!(!sent.contains("case.task.draft"));
    let input = ask(&second, CASE, "查阅本案当事人");
    let id = input.request_id.clone();
    let waiting = second
        .send_with_reader(input, &sink, Some(&reader))
        .await
        .unwrap();
    assert_eq!(waiting.state, Finish::Waiting);
    assert_eq!(reader.0.load(Ordering::SeqCst), 0);
    let defaults = apply(save(&settings, Settings::default(), Settings::default()))
        .await
        .unwrap();
    assert_eq!(defaults.effective.role, Role::General);
    let attempt = second
        .send_with_reader(
            resume(&second, CASE, &id, &waiting, &[0]),
            &sink,
            Some(&reader),
        )
        .await;
    assert!(matches!(attempt,Err(e) if e.code=="agent_settings_changed"));
    assert_eq!(reader.0.load(Ordering::SeqCst), 0);
    let a = app();
    let new = a
        .send_with_reader(ask(&a, CASE, "追加待办"), &sink, Some(&reader))
        .await
        .unwrap();
    assert!(new.steps.iter().any(|s| s.work.is_some()));
    assert!(!driver
        .questions
        .lock()
        .unwrap()
        .last()
        .unwrap()
        .contains("仅本案乙"));
}
#[tokio::test]
async fn execution_limits_are_enforced_for_actual_tool_calls_and_pre_delivery_retries() {
    let dir = tempfile::tempdir().unwrap();
    let driver = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
    let retry = Arc::new(Fake::new("retry", HistoryMode::Messages));
    let app = ModelChat::new([driver.clone() as Arc<dyn ModelDriver>, retry.clone()])
        .with_history(dir.path().join("limits.db"));
    let reader = Reader(AtomicUsize::new(0));
    let start = inspect(&app, "actor", CASE).await;
    app.settings(
        "actor",
        CASE,
        ("policy-test", "p"),
        None,
        save(&start, Settings::default(), narrow()),
        || Ok(()),
    )
    .await
    .unwrap();
    driver.replies.lock().unwrap().extend([
        r#"{"tool":"parties","offset":0}"#.to_owned(),
        r#"{"tool":"parties","offset":100}"#.to_owned(),
    ]);
    let mut q = ask(&app, CASE, "验证步数");
    q.case_agent = true;
    let out = app.send_with_reader(q, &sink, Some(&reader)).await.unwrap();
    assert_eq!(reader.0.load(Ordering::SeqCst), 1);
    assert_eq!(out.steps.len(), 2);
    assert!(out.answer.contains("本轮查阅已结束"));
    assert!(driver
        .questions
        .lock()
        .unwrap()
        .iter()
        .all(|q| q.contains("仅本案乙")));
    let settings = |command| app.settings("actor", CASE, ("retry", "p"), None, command, || Ok(()));
    let state = settings(Command::Inspect).await.unwrap();
    settings(save(
        &state,
        Settings {
            retry: Some(false),
            ..Default::default()
        },
        Settings::default(),
    ))
    .await
    .unwrap();
    let mut q = ask(&app, CASE, "恢复成功");
    q.provider = "retry".into();
    assert!(
        matches!(app.send_with_reader(q,&sink,Some(&reader)).await,Err(e) if e.code=="model_connect_failed")
    );
    assert_eq!(retry.request_ids.lock().unwrap().len(), 1);
}
