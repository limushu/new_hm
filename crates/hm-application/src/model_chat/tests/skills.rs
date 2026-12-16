use super::permissions::ask;
use super::*;
use crate::model_chat::skills::{Action, Base, Draft};
use agent::extensions::{Capability, Context, Offer, Proposal};
use serde_json::Value;
use std::sync::atomic::AtomicUsize;

pub(super) fn method(steps: &str) -> Draft {
    Draft {
        name: "比对".into(),
        description: "对照两份资料".into(),
        inputs: "两份资料".into(),
        instructions: steps.into(),
        manual_only: false,
        outcome: "列明出处".into(),
        dependencies: vec![],
    }
}
pub(super) fn save(base: Option<Base>, personal: bool, draft: Draft) -> Action {
    Action::Save {
        base,
        personal,
        draft: Box::new(draft),
        enabled: true,
        source: None,
    }
}
#[test]
fn skill_revisions_are_immutable_scoped_and_revocable() {
    let dir = tempfile::tempdir().unwrap();
    let db = history::HistoryStore::new(dir.path().join("skills.db"));
    let other = Uuid::new_v4().to_string();
    let manage = |action| db.skills("alice", CASE, action);
    assert!(manage(save(None, false, method(""))).is_err());
    let initial = manage(save(None, false, method("版本1")))
        .unwrap()
        .remove(0);
    let index = db.skill_index("alice", CASE).unwrap().remove(0);
    assert!(db.skills("bob", CASE, Action::List).unwrap().is_empty());
    assert!(db.skills("alice", &other, Action::List).unwrap().is_empty());
    assert!(db.skill_body("bob", CASE, &index).is_err());
    assert!(db.skill_body("alice", &other, &index).is_err());
    assert!(manage(save(
        Some(initial.base.clone()),
        true,
        method("不能扩大范围")
    ))
    .is_err());
    let latest = manage(save(Some(initial.base.clone()), false, method("版本2")))
        .unwrap()
        .remove(0);
    assert_eq!(latest.version, 2);
    assert!(db.skill_body("alice", CASE, &index).is_err());
    assert!(manage(save(Some(initial.base), false, method("旧窗口"))).is_err());
    let versions = manage(Action::Versions {
        base: latest.base.clone(),
    })
    .unwrap();
    assert_eq!(versions[1].draft.instructions, "版本1");
    assert_ne!(versions[1].digest, versions[0].digest);
    let before = db.skill_index("alice", CASE).unwrap().remove(0);
    let disabled = manage(Action::Activate {
        base: latest.base,
        enabled: false,
    })
    .unwrap()
    .remove(0);
    assert!(db.skill_index("alice", CASE).unwrap().is_empty());
    assert!(db.skill_body("alice", CASE, &before).is_err());
    let active = manage(Action::Activate {
        base: disabled.base,
        enabled: true,
    })
    .unwrap()
    .remove(0);
    assert!(db.skill_body("alice", CASE, &before).is_err());
    let current = db.skill_index("alice", CASE).unwrap().remove(0);
    assert_eq!(
        db.skill_body("alice", CASE, &current)
            .unwrap()
            .draft
            .instructions,
        "版本2"
    );
    assert!(manage(Action::Delete { base: active.base })
        .unwrap()
        .is_empty());
    assert!(db.skill_body("alice", CASE, &current).is_err());
    assert_eq!(
        db.open()
            .unwrap()
            .query_row("SELECT count(*) FROM assistant_skill_versions", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn user_saves_a_model_draft_then_another_session_requests_only_the_current_version() {
    let dir = tempfile::tempdir().unwrap();
    let source = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
    let make = |model: Arc<Fake>| {
        ModelChat::new([model as Arc<dyn ModelDriver>]).with_history(dir.path().join("history.db"))
    };
    let app = make(source);
    let case = Uuid::nil().to_string();
    let answer = app
        .send(ask(&app, &case, "总结对照方法"), &sink)
        .await
        .unwrap();
    let db = app.history().unwrap();
    assert!(db.skills("actor", &case, Action::List).unwrap().is_empty());
    let draft = db
        .turns(&answer.conversation_id.unwrap())
        .unwrap()
        .remove(0)
        .steps
        .remove(0)
        .skill
        .unwrap();
    assert_eq!(draft.name, "对照方法");
    let record = db
        .skills("actor", &case, save(None, true, draft))
        .unwrap()
        .remove(0);
    let mut cases = hm_core::Store::open(&dir.path().join("work.db")).unwrap();
    cases.seed_example(CASE).unwrap();
    let reader = crate::workspace::WorkspaceCell::new(cases, || {});
    for revoked in [false, true] {
        let driver = Arc::new(Fake::new("policy-test", HistoryMode::ProviderSession));
        let next = make(driver.clone());
        let input = ask(&next, CASE, "比较差异");
        let original = input.request_id.clone();
        let pending = next
            .send_with_reader(input, &sink, Some(&reader))
            .await
            .unwrap();
        let card = pending.interaction.unwrap();
        assert!(card.permission.unwrap().target.contains("对照方法"));
        let resume = make(driver.clone());
        if revoked {
            db.skills(
                "actor",
                &case,
                Action::Activate {
                    base: record.base.clone(),
                    enabled: false,
                },
            )
            .unwrap();
        }
        let mut collect = ask(&resume, CASE, "继续");
        collect.conversation_id = pending.conversation_id;
        collect.collect_request_id = Some(original);
        collect.decision = Some(Decision {
            answer: None,
            id: card.id,
            selected: vec![0],
        });
        resume.prepare_interactive(&mut collect).unwrap();
        let result = resume
            .send_with_reader(collect, &sink, Some(&reader))
            .await
            .unwrap();
        let prompts = driver.questions.lock().unwrap();
        assert_eq!(prompts.len(), 2);
        assert!(prompts[0].contains("对照方法"));
        assert!(!prompts[0].contains("步骤机密7921"));
        assert_eq!(prompts[1].contains("步骤机密7921"), !revoked);
        assert_eq!(result.steps[0].label == "加载技能", !revoked);
        assert_eq!(result.steps[0].skill_use.is_some(), !revoked);
        if let Some(used) = &result.steps[0].skill_use {
            assert!(matches!(
                used.via,
                crate::model_chat::skills::Invocation::Approved
            ));
            assert_eq!(used.base, record.base);
        }
    }
}

#[tokio::test]
async fn selected_method_is_bound_to_scope_revision_and_current_foreground_turn() {
    let dir = tempfile::tempdir().unwrap();
    let model = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
    let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
        .with_history(dir.path().join("history.db"));
    let db = app.history().unwrap();
    let independent = Uuid::nil().to_string();
    let mut draft = method("明确选择的步骤912");
    draft.manual_only = true;
    draft.dependencies = vec![
        "case.read".into(),
        "missing.sample".into(),
        "skill.draft".into(),
    ];
    let record = db
        .skills("actor", CASE, save(None, true, draft))
        .unwrap()
        .remove(0);
    let choices = db.user_skill_index("actor", &independent).unwrap();
    assert_eq!(choices.len(), 1);
    assert!(db.skill_index("actor", &independent).unwrap().is_empty());
    assert!(db.user_skill_index("other", CASE).unwrap().is_empty());
    assert!(db.skill_body("actor", &independent, &choices[0]).is_err());
    let picker = serde_json::to_string(&choices).unwrap();
    assert!(!picker.contains("明确选择的步骤912") && picker.contains("manualOnly"));
    let make = || {
        let mut input = ask(&app, &independent, "请执行已选的步骤");
        input.skill = Some(record.base.clone());
        input
    };
    let mut other = make();
    other.tool_owner = Some("other".into());
    assert!(app.send(other, &sink).await.is_err());
    let mut background = make();
    background.interactive = false;
    assert!(app.send(background, &sink).await.is_err());
    assert!(model.questions.lock().unwrap().is_empty());
    let answer = app.send(make(), &sink).await.unwrap();
    assert_eq!(answer.steps[0].label, "加载技能");
    let detail = &answer.steps[0].detail;
    assert!(detail.contains("case.read、missing.sample"));
    assert!(!detail.contains("skill.draft"));
    assert!(model.questions.lock().unwrap()[0].contains("明确选择的步骤912"));
    let history = db.turns(&answer.conversation_id.unwrap()).unwrap();
    assert_eq!(history[0].question, "请执行已选的步骤");
    let used = history[0].steps[0].skill_use.as_ref().unwrap();
    assert_eq!(used.base, record.base);
    assert!(matches!(
        used.via,
        crate::model_chat::skills::Invocation::Selected
    ));
    db.skills(
        "actor",
        &independent,
        save(Some(record.base.clone()), true, method("修订步骤")),
    )
    .unwrap();
    assert!(app.send(make(), &sink).await.is_err());
    assert_eq!(model.questions.lock().unwrap().len(), 1);
}

// A fourth source plugs into discovery, admission, continuation and reporting
// without a new runner branch, IPC endpoint, view or transport implementation.
struct TestSource(Arc<AtomicUsize>);
impl Capability for TestSource {
    fn policy(&self) -> actions::Policy {
        actions::Policy::v1("test.source", actions::Effect::Read)
    }
    fn title(&self) -> &'static str {
        "受控资料库"
    }
    fn offer(&self, _: &Context<'_>) -> DriverResult<Option<Offer>> {
        Ok(Some(Offer {
            guidance: "使用 test.source 查询受控资料".into(),
            ..Default::default()
        }))
    }
    fn propose(&self, input: &Value, _: &Offer) -> DriverResult<Proposal> {
        if *input != serde_json::json!({"query":"证据"}) {
            return Err(err("permission_denied"));
        }
        Ok(Proposal::Read {
            target: "证据".into(),
        })
    }
    fn read(&self, _: &Context<'_>, _: &Value, _: &Offer) -> DriverResult<agent::Observation> {
        self.0.fetch_add(1, Ordering::SeqCst);
        Ok(agent::Observation {
            step: agent::Step {
                label: "测试读取".into(),
                detail: "一项".into(),
                ..Default::default()
            },
            text: "资料库标记831".into(),
            materials: vec![],
            handles: vec![],
        })
    }
}
#[tokio::test]
async fn installed_source_uses_the_same_permission_path_without_case_reader() {
    let dir = tempfile::tempdir().unwrap();
    let case = Uuid::nil().to_string();
    let driver = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
    let reads = Arc::new(AtomicUsize::new(0));
    let mut app = ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
        .with_history(dir.path().join("history.db"));
    let absent = app
        .send(ask(&app, &case, "检索测试来源"), &sink)
        .await
        .unwrap();
    assert!(absent.interaction.is_none() && absent.steps.is_empty());
    app.extensions.install(TestSource(reads.clone()));
    for index in [1, 0] {
        let input = ask(&app, &case, "检索测试来源");
        let request = input.request_id.clone();
        let pending = app.send(input, &sink).await.unwrap();
        assert_eq!(reads.load(Ordering::SeqCst), 0);
        let form = pending.interaction.unwrap();
        assert_eq!(form.permission.unwrap().capability, "test.source");
        let mut reply = ask(&app, &case, "继续");
        reply.collect_request_id = Some(request);
        reply.conversation_id = pending.conversation_id;
        reply.decision = Some(Decision {
            answer: None,
            id: form.id,
            selected: vec![index],
        });
        app.prepare_interactive(&mut reply).unwrap();
        let result = app.send(reply, &sink).await.unwrap();
        assert_eq!(result.state, Finish::Complete);
        assert_eq!(reads.load(Ordering::SeqCst), usize::from(index == 0));
        assert_eq!(
            driver
                .questions
                .lock()
                .unwrap()
                .last()
                .unwrap()
                .contains("资料库标记831"),
            index == 0
        );
    }
}

#[tokio::test]
async fn old_matching_methods_survive_directory_budget_without_exposing_other_matters_or_bodies() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let dir = tempfile::tempdir().unwrap();
        let model = Arc::new(Fake::new("policy-test", mode));
        let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("history.db"));
        let db = app.history().unwrap();
        let insert = |owner: &str, case: &str, personal, name: &str, purpose: &str| {
            let mut draft = method("只在确认后提供我的具体流程778");
            draft.name = name.into();
            draft.description = purpose.into();
            db.skills(owner, case, save(None, personal, draft)).unwrap();
        };
        insert("actor", CASE, false, "逐项核对", "比较差异");
        insert("actor", CASE, true, "逐项核对", "比较差异");
        insert(
            "actor",
            &Uuid::new_v4().to_string(),
            false,
            "案外隐私",
            "比较差异",
        );
        insert("bob", CASE, true, "他人隐私", "比较差异");
        for i in 0..24 {
            insert(
                "actor",
                CASE,
                true,
                &format!("合同检查{i}"),
                &"不相关".repeat(45),
            );
        }
        let recent = app
            .extensions
            .discover(db, "actor", CASE, "")
            .unwrap()
            .guidance();
        assert!(!recent.contains("逐项核对"));
        let directory = app
            .extensions
            .discover(db, "actor", CASE, "请用逐项核对，合同检查只做初筛")
            .unwrap()
            .guidance();
        assert!(directory.contains(r#"[1,"逐项核对","比较差异",1,"本案"]"#));
        assert!(directory.contains(r#"[2,"逐项核对","比较差异",1,"个人"]"#));
        let shared = app
            .extensions
            .discover(db, "actor", &Uuid::nil().to_string(), "比较差异")
            .unwrap()
            .guidance();
        assert!(shared.contains(r#"[1,"逐项核对","比较差异",1,"个人"]"#));
        assert!(!shared.contains(r#""逐项核对","比较差异",1,"本案""#));
        let mut cases = hm_core::Store::open(&dir.path().join("work.db")).unwrap();
        cases.seed_example(CASE).unwrap();
        let reader = crate::workspace::WorkspaceCell::new(cases, || {});
        let pending = app
            .send_with_reader(ask(&app, CASE, "比较差异"), &sink, Some(&reader))
            .await
            .unwrap();
        let card = pending.interaction.unwrap().permission.unwrap();
        assert!(card.target.contains("逐项核对") && card.target.contains("本案"));
        let sent = &model.questions.lock().unwrap()[0];
        assert!(sent.contains("逐项核对"));
        for hidden in ["他人隐私", "案外隐私", "具体流程778"] {
            assert!(!sent.contains(hidden));
        }
    }
}
