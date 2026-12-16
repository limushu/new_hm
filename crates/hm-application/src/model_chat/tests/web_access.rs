use super::{permissions::ask, source_access::resume, *};
use crate::model_chat::sources::web::{Document, Reader, Target};
use std::sync::atomic::AtomicUsize;

struct Fixture(Arc<AtomicUsize>);
impl Reader for Fixture {
    fn fetch(&self, t: &Target) -> DriverResult<Document> {
        assert_eq!(t.url(), "https://example.org/report");
        let n = self.0.fetch_add(1, Ordering::SeqCst);
        Ok(Document {
            received: 1_754_200_000,
            body: format!(
                "网页第{n}版。{}末句原文。本批货未签收。\npassword=not_a_real_pw",
                "正文".repeat(1350)
            ),
        })
    }
}
#[tokio::test]
async fn web_read_survives_restart_without_refetch_and_refuses_version_mixing() {
    let dir = tempfile::tempdir().unwrap();
    let model = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
    let calls = Arc::new(AtomicUsize::new(0));
    let make = || {
        ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
            .with_web_reader(Fixture(calls.clone()))
            .with_history(dir.path().join("history.db"))
    };
    let app = make();
    let case = Uuid::nil().to_string();
    let q = ask(&app, &case, "核对 https://example.org/report 的签收情况。");
    let id = q.request_id.clone();
    model.replies.lock().unwrap().extend([
        r#"{"tool":"extension","name":"source.web","input":{"page":1,"find":"签收"}}"#.to_owned(),
        r#"{"tool":"extension","name":"source.web","input":{"page":1,"offset":0}}"#.to_owned(),
        "页面发生变化。".into(),
    ]);
    let first = app.send(q, &sink).await.unwrap();
    let choose = |r: &Reply, s: &[usize]| resume(&app, &case, &id, r, s);
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    let second = make().send(choose(&first, &[0]), &sink).await.unwrap();
    let card = second
        .interaction
        .as_ref()
        .unwrap()
        .permission
        .as_ref()
        .unwrap();
    assert!(card.preview[0].contains("本批货未签收") && !card.preview[0].contains("not_a_real_pw"));
    assert_eq!(model.seen.lock().unwrap().len(), 1);
    let third = make().send(choose(&second, &[1]), &sink).await.unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    let source = third.steps[0].source.as_ref().unwrap();
    assert!(
        source.quote.contains("未签收")
            && source.name.contains("读取于")
            && source.name.contains("https://example.org/report")
    );
    let end = make().send(choose(&third, &[0]), &sink).await.unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(end.answer, "页面发生变化。");
    let questions = model.questions.lock().unwrap().join("\n");
    assert!(
        questions.contains("来源已变化")
            && questions.contains("本批货未签收")
            && !questions.contains("网页第1版")
            && !questions.contains("not_a_real_pw")
    );
}
#[tokio::test]
async fn cannot_add_targets_or_read_a_link_from_provider_text() {
    for (question, input) in [
        ("请核对签收情况", serde_json::json!({"page":1})),
        (
            "核对 https://example.org/report",
            serde_json::json!({"page":1,"url":"https://example.org/new"}),
        ),
        (
            "核对 https://example.org/report",
            serde_json::json!({"page":2}),
        ),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let model = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
        let calls = Arc::new(AtomicUsize::new(0));
        let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
            .with_web_reader(Fixture(calls.clone()))
            .with_history(dir.path().join("history.db"));
        model.replies.lock().unwrap().extend([
            serde_json::json!({"tool":"extension","name":"source.web","input":input}).to_string(),
            "无访问权限".into(),
        ]);
        let reply = app
            .send(ask(&app, &Uuid::nil().to_string(), question), &sink)
            .await;
        assert!(!reply.is_ok_and(|r| r.interaction.is_some()));
        assert_eq!(calls.load(Ordering::SeqCst), 0)
    }
}
