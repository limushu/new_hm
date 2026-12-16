use super::*;
use memory::Action;

fn ask(provider: &str, session: Option<String>, question: &str) -> Input {
    let mut input = req(provider, session, question);
    input.interactive = true;
    input.case_agent = true;
    input.use_case_notes = true;
    input.tool_owner = Some("alice".into());
    input.display = Some(history::DisplayQuestion {
        question: question.into(),
        refs: vec!["借条".into()],
    });
    input
}

#[tokio::test]
async fn corrected_notes_survive_long_history_and_scope_changes_without_resending_sources() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = hm_core::Store::open(&dir.path().join("workspace.db")).unwrap();
    store.seed_example(CASE).unwrap();
    let other = Uuid::new_v4().to_string();
    store.seed_example(&other).unwrap();
    let reader = crate::workspace::WorkspaceCell::new(store, || {});
    let a = Arc::new(Fake::new("a", HistoryMode::Messages));
    let b = Arc::new(Fake::new("b", HistoryMode::ProviderSession));
    let make = || {
        ModelChat::new([a.clone() as Arc<dyn ModelDriver>, b.clone()])
            .with_history(dir.path().join("chat.db"))
    };
    let app = make();
    let mut policy = req("a", None, "仅引用");
    assert!(app.prepare_interactive(&mut policy).unwrap());
    assert!(!policy.use_case_notes);
    policy.case_agent = true;
    assert!(app.prepare_interactive(&mut policy).unwrap() && policy.use_case_notes);
    policy.case_id = Uuid::nil().to_string();
    policy.case_agent = false;
    assert!(!app.prepare_interactive(&mut policy).unwrap() && !policy.use_case_notes);
    policy.workspace_read = true;
    assert!(app.prepare_interactive(&mut policy).unwrap());
    let session = app
        .send_with_reader(ask("a", None, "原话777"), &sink, Some(&reader))
        .await
        .unwrap()
        .conversation_id
        .unwrap();
    let h = app.history().unwrap();
    let note = |owner, case, p, action| h.case_notes(owner, case, p, "p", action);
    let save = |version, text: &str| Action::Save {
        session: session.clone(),
        turn: 0,
        version,
        text: text.into(),
    };
    assert!(note("bob", CASE, "a", save(None, "冒用")).is_err());
    assert!(note("alice", &other, "a", save(None, "跨案")).is_err());
    let entry = note("alice", CASE, "a", save(None, "旧结论"))
        .unwrap()
        .remove(0);
    assert!(entry.enabled);
    let version = entry.version.unwrap();
    assert!(note("alice", CASE, "a", save(None, "重复提交")).is_err());
    assert!(note("alice", &other, "a", Action::List).unwrap().is_empty());
    assert!(note("bob", CASE, "a", Action::List).unwrap().is_empty());
    let source = note(
        "alice",
        CASE,
        "a",
        Action::Source {
            session: session.clone(),
            turn: 0,
        },
    )
    .unwrap()
    .remove(0);
    assert_eq!(source.refs, ["借条"]);
    assert_eq!(source.answer, "yes");
    assert_eq!(
        note(
            "alice",
            CASE,
            "a",
            Action::Search {
                query: "YES".into()
            }
        )
        .unwrap()
        .len(),
        1
    );
    assert!(note(
        "bob",
        CASE,
        "a",
        Action::Search {
            query: "777".into()
        }
    )
    .unwrap()
    .is_empty());
    assert!(!note("alice", CASE, "b", Action::List).unwrap()[0].enabled);
    let share = |v: &str, enabled| Action::Share {
        version: v.to_string(),
        enabled,
    };
    note("alice", CASE, "b", share(&version, true)).unwrap();
    let edited = note("alice", CASE, "a", save(Some(version.clone()), "新结论888"))
        .unwrap()
        .remove(0)
        .version
        .unwrap();
    assert!(note("alice", CASE, "a", save(Some(version), "并发覆盖")).is_err());
    let restarted = make();
    for (provider, enabled) in [("a", true), ("b", false), ("b", true)] {
        if provider == "b" && enabled {
            note("alice", CASE, provider, share(&edited, true)).unwrap();
        }
        let result = restarted
            .send_with_reader(ask(provider, None, "核对"), &sink, Some(&reader))
            .await
            .unwrap();
        let driver = if provider == "a" { &a } else { &b };
        let sent = driver.questions.lock().unwrap().last().unwrap().clone();
        assert_eq!(sent.contains("新结论888"), enabled);
        assert!(!sent.contains("旧结论") && !sent.contains("原话777"));
        let draft = context::ContextDraft {
            plan_only: false,
            local_files: vec![],
            skill: None,
            note_query: String::new(),
            note_owner: Some("alice".into()),
            specialized: false,
            case_id: CASE.into(),
            provider: provider.into(),
            connection: "p".into(),
            conversation_id: result.conversation_id,
            case_agent: true,
            workspace_read: false,
            wechat: WechatIntent::None,
            text_bytes: "核对".len(),
            files: vec![],
        };
        let preview = restarted.context_budget(draft, Some(&reader)).unwrap();
        assert_eq!(preview.input_bytes, sent.len());
        assert_eq!(preview.notes, preview.last_steps[0].notes);
        assert_eq!(preview.notes.versions.len(), usize::from(enabled));
    }
    let mut handle = None;
    // Keep the correction available even after the original message leaves the 32-turn window.
    for round in 1..=40 {
        let mut input = ask("a", handle, "隔日再核对");
        input.case_agent = true;
        handle = restarted
            .send_with_reader(input, &sink, Some(&reader))
            .await
            .unwrap()
            .conversation_id;
        if round == 1 || round == 40 {
            let questions = a.questions.lock().unwrap();
            let sent = questions.last().unwrap();
            assert!(
                sent.contains("新结论888"),
                "missing correction at turn {round}"
            );
            assert!(!sent.contains("旧结论") && !sent.contains("原话777"));
        }
    }
    assert_eq!(a.seen.lock().unwrap().last().unwrap().1, 32);
    let mut restricted = ask("a", None, "仅选中引用");
    restricted.case_agent = false;
    restarted
        .send_with_reader(restricted, &sink, Some(&reader))
        .await
        .unwrap();
    assert!(!a
        .questions
        .lock()
        .unwrap()
        .last()
        .unwrap()
        .contains("新结论888"));
    let mut other_input = ask("a", None, "异案");
    other_input.case_id = other.clone();
    restarted
        .send_with_reader(other_input, &sink, Some(&reader))
        .await
        .unwrap();
    assert!(!a
        .questions
        .lock()
        .unwrap()
        .last()
        .unwrap()
        .contains("新结论888"));
    let huge = "x".repeat(context::WEB_TEXT_BYTES - agent::PROMPT_PREFIX.len());
    restarted
        .send_with_reader(ask("b", None, &huge), &sink, Some(&reader))
        .await
        .unwrap();
    assert!(b.questions.lock().unwrap().last().unwrap().ends_with(&huge));
    assert!(!b
        .questions
        .lock()
        .unwrap()
        .last()
        .unwrap()
        .contains("新结论888"));
    note("alice", CASE, "b", share(&edited, false)).unwrap();
    note("alice", CASE, "a", Action::Forget { version: edited }).unwrap();
    restarted
        .send_with_reader(ask("a", None, "核对"), &sink, Some(&reader))
        .await
        .unwrap();
    assert!(!a
        .questions
        .lock()
        .unwrap()
        .last()
        .unwrap()
        .contains("新结论888"));
}

#[tokio::test]
async fn older_relevant_note_is_selected_traceable_and_never_replaced_by_a_changed_version() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = hm_core::Store::open(&dir.path().join("workspace.db")).unwrap();
    store.seed_example(CASE).unwrap();
    let reader = crate::workspace::WorkspaceCell::new(store, || {});
    let driver = Arc::new(Fake::new("a", HistoryMode::Messages));
    let chat = ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
        .with_history(dir.path().join("chat.db"));
    let h = chat.history().unwrap();
    let scope = Scope {
        case_id: CASE.into(),
        provider: "a".into(),
        connection: "p".into(),
    };
    let notes = |action| h.case_notes("alice", CASE, "a", "p", action);
    let mut sessions = vec![];
    let mut ids = vec![];
    for n in 0..9 {
        let question = format!("原始凭据第{n}份");
        let id = chat
            .send_with_reader(ask("a", None, &question), &sink, Some(&reader))
            .await
            .unwrap()
            .conversation_id
            .unwrap();
        let text = if n == 0 {
            "借款本金更正为18万，另有3万利息".to_string()
        } else {
            format!("送达地址第{n}次核对")
        };
        let entry = notes(Action::Save {
            session: id.clone(),
            turn: 0,
            version: None,
            text,
        })
        .unwrap()
        .remove(0);
        sessions.push(id);
        ids.push(entry.version.unwrap());
    }
    let query = "现在借款本金是否为18万？";
    let snap = h.notes_snapshot("alice", &scope, query).unwrap();
    assert_eq!(snap.manifest.versions[0], ids[0]);
    assert_eq!(snap.manifest.versions.len(), 6);
    assert_eq!(snap.manifest.versions[1], ids[8]);
    assert_eq!(snap.manifest.omitted, 3);
    assert!(snap
        .manifest
        .exclusions
        .iter()
        .all(|r| r.reason == memory::Reason::Count));
    assert!(!snap.prefix.contains("原始凭据"));
    let local = h.notes_snapshot("alice", &scope, "").unwrap();
    assert_eq!(local.manifest.versions[0], ids[8]);
    assert!(!local.prefix.contains("借款本金"));
    let id = chat
        .send_with_reader(ask("a", None, query), &sink, Some(&reader))
        .await
        .unwrap()
        .conversation_id;
    let preview = chat
        .context_budget(
            context::ContextDraft {
                plan_only: false,
                local_files: vec![],
                skill: None,
                note_query: query.into(),
                note_owner: Some("alice".into()),
                specialized: false,
                case_id: CASE.into(),
                provider: "a".into(),
                connection: "p".into(),
                conversation_id: id,
                case_agent: true,
                workspace_read: false,
                wechat: WechatIntent::None,
                text_bytes: query.len(),
                files: vec![],
            },
            Some(&reader),
        )
        .unwrap();
    assert_eq!(preview.notes, snap.manifest);
    assert_eq!(preview.last_steps[0].notes, preview.notes);
    assert!(driver
        .questions
        .lock()
        .unwrap()
        .last()
        .unwrap()
        .contains(&snap.prefix));
    assert_eq!(
        notes(Action::Search {
            query: "另有3万利息".into()
        })
        .unwrap()
        .len(),
        1
    );
    let trace = || Action::Trace {
        version: ids[0].clone(),
    };
    let source = notes(trace()).unwrap().remove(0);
    assert_eq!(source.question, "原始凭据第0份");
    assert_eq!(source.answer, "yes");
    assert!(h.case_notes("bob", CASE, "a", "p", trace()).is_err());
    assert!(h
        .case_notes("alice", &Uuid::new_v4().to_string(), "a", "p", trace())
        .is_err());
    for (id, session) in ids.iter().zip(sessions).take(6) {
        notes(Action::Save {
            session,
            turn: 0,
            version: Some(id.clone()),
            text: "证据".repeat(200),
        })
        .unwrap();
    }
    assert!(notes(trace()).is_err());
    let heavy = h.notes_snapshot("alice", &scope, "证据").unwrap();
    assert_eq!(heavy.manifest.bytes, heavy.prefix.len());
    assert!(heavy.prefix.len() <= 4096);
    assert!(heavy
        .manifest
        .exclusions
        .iter()
        .any(|r| r.reason == memory::Reason::Size));
    let mut short = context::Size::input(
        context::WEB_TEXT_BYTES - 1,
        &[],
        HistoryMode::ProviderSession,
    );
    let skipped = short.with_notes(HistoryMode::ProviderSession, &heavy);
    assert!(skipped.versions.is_empty());
    assert_eq!(skipped.omitted, 9);
    assert_eq!(skipped.exclusions[0].reason, memory::Reason::Request);
    let legacy: memory::Manifest =
        serde_json::from_str(r#"{"versions":[],"bytes":0,"omitted":1}"#).unwrap();
    assert_eq!(legacy.omitted, 1);
    assert!(legacy.exclusions.is_empty());
}
