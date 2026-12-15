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
            skill: None,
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
