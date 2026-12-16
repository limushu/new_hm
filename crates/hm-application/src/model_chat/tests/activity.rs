use super::{
    goal::scripted,
    permissions::{ask, Reader},
    source_access::resume,
    *,
};
use crate::model_chat::history::activity::{Command, Kind, Status};
use std::sync::atomic::AtomicUsize;

#[tokio::test]
async fn timing_groups_approved_and_denied_reads_and_excludes_content_and_identifiers() {
    for choice in [0, 1] {
        let dir = tempfile::tempdir().unwrap();
        let model = scripted(
            HistoryMode::Messages,
            &[r#"{"tool":"parties","offset":0}"#, "私人答复不导出"],
        );
        model.checkpoints.store(true, Ordering::SeqCst);
        let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("history.db"));
        let reader = Reader(AtomicUsize::new(0));
        let q = ask(&app, CASE, "查找当事人。私密标记6789");
        let request = q.request_id.clone();
        let pending = app.send_with_reader(q, &sink, Some(&reader)).await.unwrap();
        let id = pending.conversation_id.as_ref().unwrap();
        let fetch = |c| app.history()?.activity("actor", CASE, id, c);
        let suspended = fetch(Command::Inspect).unwrap();
        assert!(suspended.entries.iter().any(
            |e| e.measurement.kind == Kind::Runtime && e.measurement.status == Status::Waiting
        ));
        assert!(suspended.entries.iter().all(|e| e.turn.is_none()));
        let follow = resume(&app, CASE, &request, &pending, &[choice]);
        app.send_with_reader(follow, &sink, Some(&reader))
            .await
            .unwrap();
        let report = fetch(Command::Inspect).unwrap();
        assert!(report.enabled);
        assert!(report.entries.iter().all(|e| e.turn == Some(1)));
        assert_eq!(
            report
                .entries
                .iter()
                .filter(|e| e.measurement.kind == Kind::Runtime)
                .count(),
            2
        );
        let tool = report
            .entries
            .iter()
            .find(|e| e.measurement.kind == Kind::Tool)
            .unwrap();
        assert_eq!(tool.measurement.label, "case.parties");
        assert_eq!(
            tool.measurement.status,
            if choice == 0 {
                Status::Complete
            } else {
                Status::Denied
            }
        );
        assert!(report.exported("other-version").is_err());
        let body = String::from_utf8(report.exported(&report.digest).unwrap()).unwrap();
        for secret in [
            id.as_str(),
            CASE,
            "actor",
            &request,
            "私密标记",
            "机密标记",
            "私人答复",
            "policy-test",
        ] {
            assert!(!body.contains(secret), "{body}");
        }
        assert!(app
            .history()
            .unwrap()
            .activity("other", CASE, id, Command::Inspect)
            .is_err());
        assert!(app
            .history()
            .unwrap()
            .activity("actor", "wrong", id, Command::Inspect)
            .is_err());
        let db = app.history().unwrap().open().unwrap();
        db.execute(
            "UPDATE measure_events SET value=json_set(value,'$.label','sensitive/path')",
            [],
        )
        .unwrap();
        let fresh = fetch(Command::Inspect).unwrap();
        assert!(fresh.exported(&report.digest).is_err());
        let data = fresh.exported(&fresh.digest).unwrap();
        assert!(!String::from_utf8(data).unwrap().contains("sensitive"));
        let cleared = fetch(Command::Clear {
            version: report.version,
        })
        .unwrap();
        assert!(cleared.entries.is_empty());
        assert!(fetch(Command::Set {
            version: report.version,
            enabled: false
        })
        .is_err());
        assert_eq!(app.history().unwrap().turns(id).unwrap().len(), 1);
    }
}

#[tokio::test]
async fn in_flight_calls_respect_clear_and_disable_and_failures_are_separate_from_stops() {
    let dir = tempfile::tempdir().unwrap();
    let model = Arc::new(Fake::new("retry", HistoryMode::Messages));
    let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
        .with_history(dir.path().join("history.db"));
    let request = |text: &str, id: Option<&str>| {
        let mut q = req("retry", id.map(str::to_owned), text);
        q.tool_owner = Some("owner".into());
        q.display = Some(history::DisplayQuestion {
            question: text.into(),
            refs: vec![],
        });
        q
    };
    let id = app
        .send(request("恢复成功", None), &sink)
        .await
        .unwrap()
        .conversation_id
        .unwrap();
    let run = |text: &str| request(text, Some(&id));
    let fetch = |cmd| app.history()?.activity("owner", CASE, &id, cmd);
    let report = fetch(Command::Inspect).unwrap();
    assert!(report
        .entries
        .iter()
        .any(|e| e.measurement.kind == Kind::Model && e.measurement.status == Status::Failed));
    assert!(report
        .entries
        .iter()
        .any(|e| e.measurement.retries == Some(1)));
    let stopped = run("无法连接");
    let key = stopped.request_id.clone();
    app.send(stopped, &|event| {
        if matches!(event, Event::Retrying(_)) {
            app.cancel(&key)?;
        }
        Ok(())
    })
    .await
    .unwrap();
    assert!(fetch(Command::Inspect)
        .unwrap()
        .entries
        .iter()
        .any(|e| e.measurement.status == Status::Stopped));
    let in_progress = run("无法连接");
    let key = in_progress.request_id.clone();
    app.send(in_progress, &|event| {
        if matches!(event, Event::Retrying(_)) {
            fetch(Command::Clear {
                version: report.version,
            })?;
            app.cancel(&key)?;
        }
        Ok(())
    })
    .await
    .unwrap();
    let cleared = fetch(Command::Inspect).unwrap();
    assert!(cleared.entries.is_empty());
    let off = fetch(Command::Set {
        version: cleared.version,
        enabled: false,
    })
    .unwrap();
    assert!(!off.enabled);
    assert!(app.send(run("结果未知"), &sink).await.is_err());
    assert!(fetch(Command::Inspect).unwrap().entries.is_empty());
    fetch(Command::Set {
        version: off.version,
        enabled: true,
    })
    .unwrap();
    assert!(app.send(run("结果未知"), &sink).await.is_err());
    let latest = fetch(Command::Inspect).unwrap();
    assert_eq!(latest.entries.len(), 2);
    assert!(latest
        .entries
        .iter()
        .all(|e| e.measurement.status == Status::Failed && e.turn.is_none()));
}
