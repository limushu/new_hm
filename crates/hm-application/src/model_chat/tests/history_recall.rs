use super::{
    permissions::{ask, Reader},
    source_access::resume,
    *,
};
use crate::model_chat::{
    history_search::{Audience, Role},
    memory::Action,
};
use std::sync::atomic::AtomicUsize;

#[tokio::test]
async fn recall_is_case_bound_and_shares_only_selected_speaker_across_restart() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let dir = tempfile::tempdir().unwrap();
        let driver = Arc::new(Fake::new("policy-test", mode));
        let make = || {
            ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
                .with_history(dir.path().join("history.db"))
        };
        let reader = Reader(AtomicUsize::new(0));
        let app = make();
        let h = app.history().unwrap();
        let old = ask(
            &app,
            CASE,
            &format!("案名私密{}预付款原话未核对", "🎯".repeat(90)),
        );
        let original = app
            .send_with_reader(old, &sink, Some(&reader))
            .await
            .unwrap()
            .conversation_id
            .unwrap();
        let others = Uuid::new_v4().to_string();
        let db = h.open().unwrap();
        db.execute(
            "UPDATE turns SET answer=?1 WHERE session_id=?2",
            rusqlite::params![
                format!("{}预付款为12.3万，尚未核实", "🌿".repeat(280)),
                original
            ],
        )
        .unwrap();
        let notes = |action| {
            h.case_notes("actor", CASE, "policy-test", "p", action)
                .unwrap()
        };
        notes(Action::Save {
            session: original.clone(),
            turn: 0,
            text: "私人总结不许发".into(),
            version: None,
        });
        let local = notes(Action::Search {
            query: "预付款".into(),
        });
        assert_eq!(local.len(), 1);
        assert!(local[0].answer.ends_with("12.3万，尚未核实"));
        assert!(!local[0].question.contains("私密"));
        assert_eq!(
            notes(Action::Search {
                query: "私人总结".into()
            })
            .len(),
            1
        );
        for (owner, case, q) in [
            ("actor", CASE, "私人总结"),
            ("other", CASE, "预付款"),
            ("actor", &others, "预付款"),
        ] {
            assert!(h
                .search_history(owner, case, q, Audience::Selection)
                .unwrap()
                .is_empty());
        }
        let start = ask(&app, CASE, "找回上次的金额");
        let request = start.request_id.clone();
        let first = app
            .send_with_reader(start, &sink, Some(&reader))
            .await
            .unwrap();
        assert_eq!(first.state, Finish::Waiting);
        let choose = |p: &Reply, selection: &[usize]| resume(&app, CASE, &request, p, selection);
        let send = |input| async {
            make()
                .send_with_reader(input, &sink, Some(&reader))
                .await
                .unwrap()
        };
        let preview = send(choose(&first, &[0])).await;
        let rows = &preview
            .interaction
            .as_ref()
            .unwrap()
            .permission
            .as_ref()
            .unwrap()
            .preview;
        assert_eq!(rows.len(), 2);
        assert!(rows[0].contains("用户陈述"));
        assert!(rows[1].contains("助手答复，待核实"));
        assert!(!rows.join("").contains("私人总结"));
        assert_eq!(driver.questions.lock().unwrap().len(), 2);
        let done = send(choose(&preview, &[2])).await;
        assert_eq!(done.state, Finish::Complete);
        let sent = driver.questions.lock().unwrap().last().unwrap().clone();
        assert!(sent.contains("12.3万"));
        for private in ["原话未核对", "案名私密", "私人总结", original.as_str()] {
            assert!(!sent.contains(private))
        }
        let saved = h.turns(done.conversation_id.as_deref().unwrap()).unwrap();
        let step = &saved[0].steps[0];
        assert_eq!(step.history.len(), 1);
        let item = &step.history[0];
        assert_eq!(item.role, Role::Assistant);
        assert!(step.source.is_none() && sent.contains(&item.reference));
        let source = notes(Action::Source {
            session: item.session.clone(),
            turn: item.turn as usize,
        });
        assert!(source[0].answer.contains(&item.quote));
        assert!(app
            .send_with_reader(choose(&preview, &[1]), &sink, Some(&reader))
            .await
            .is_err());
    }
}

#[tokio::test]
async fn rejecting_search_or_selection_never_discloses_prior_turn() {
    for inspect in [true, false] {
        let dir = tempfile::tempdir().unwrap();
        let driver = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
        let app = ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("history.db"));
        let reader = Reader(AtomicUsize::new(0));
        let send = |input| app.send_with_reader(input, &sink, Some(&reader));
        send(ask(&app, CASE, "预付款为43万")).await.unwrap();
        let start = ask(&app, CASE, "找回上次的金额");
        let request = start.request_id.clone();
        let mut reply = send(start).await.unwrap();
        if inspect {
            reply = send(resume(&app, CASE, &request, &reply, &[0]))
                .await
                .unwrap()
        }
        let done = send(resume(
            &app,
            CASE,
            &request,
            &reply,
            &[if inspect { 0 } else { 1 }],
        ))
        .await
        .unwrap();
        assert_eq!(done.state, Finish::Complete);
        assert!(done.steps.iter().all(|step| step.history.is_empty()));
        assert!(driver
            .questions
            .lock()
            .unwrap()
            .iter()
            .skip(1)
            .all(|x| !x.contains("43万")));
    }
}
