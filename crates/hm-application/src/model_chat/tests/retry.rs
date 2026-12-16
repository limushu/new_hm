use super::*;

#[tokio::test]
async fn retry_only_proven_connection_failures_with_same_exchange_and_a_finite_budget() {
    for (question, count, ok, checkpoint) in [
        ("恢复成功", 2, true, false),
        ("无法连接", 3, false, false),
        ("结果未知", 1, false, false),
        ("已有内容", 1, false, false),
        ("已提交", 1, false, true),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let model = Arc::new(Fake::new("retry", HistoryMode::Messages));
        model.checkpoints.store(checkpoint, Ordering::SeqCst);
        let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("retry.db"));
        let mut input = req("retry", None, question);
        input.display = Some(history::DisplayQuestion {
            question: question.into(),
            refs: vec![],
        });
        let progress = Mutex::new(Vec::new());
        let response = app
            .send(input, &|event| {
                if let Event::Retrying(n) = event {
                    progress.lock().unwrap().push(n);
                }
                Ok(())
            })
            .await;
        assert_eq!(response.is_ok(), ok, "{question}");
        let ids = model.request_ids.lock().unwrap();
        assert_eq!(ids.len(), count, "{question}");
        assert!(ids.iter().all(|s| s == &ids[0]));
        let qs = model.questions.lock().unwrap();
        assert!(qs.iter().all(|s| s == &qs[0]));
        if count == 1 {
            assert!(progress.lock().unwrap().is_empty());
        }
        if ok {
            assert_eq!(*progress.lock().unwrap(), [1, 0]);
            let session = response.unwrap().conversation_id.unwrap();
            let checkpoint = app
                .history()
                .unwrap()
                .checkpoint(
                    &session,
                    &Scope {
                        case_id: CASE.into(),
                        provider: "retry".into(),
                        connection: "p".into(),
                    },
                )
                .unwrap()
                .unwrap();
            assert_eq!(checkpoint.last_steps[0].retries, 1);
            assert!(checkpoint.last_steps[0].elapsed_ms.unwrap() >= 290);
        }
    }
}
#[tokio::test]
async fn cancel_during_backoff_does_not_make_another_attempt() {
    let model = Arc::new(Fake::new("retry", HistoryMode::Messages));
    let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>]);
    let input = req("retry", None, "恢复成功");
    let id = input.request_id.clone();
    let outcome = app
        .send(input, &|ev| {
            if matches!(ev, Event::Retrying(1)) {
                assert!(app.cancel(&id)?);
            }
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(outcome.state, Finish::Stopped);
    assert_eq!(model.request_ids.lock().unwrap().len(), 1);
}
