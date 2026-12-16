use super::{
    permissions::{ask, Reader},
    *,
};
use std::sync::atomic::AtomicUsize;
const SECRET: &str = "sk-proj-demoSECRET123456789";
#[tokio::test]
async fn local_text_model_tool_results_and_history_do_not_forward_credentials() {
    let dir = tempfile::tempdir().unwrap();
    let driver = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
    let app = ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
        .with_history(dir.path().join("mask.db"));
    let reader = Reader(AtomicUsize::new(0));
    let raw = format!("核对授权 {SECRET} 保留尾句");
    let send = |text: &str| app.send_with_reader(ask(&app, CASE, text), &sink, Some(&reader));
    assert!(matches!(send(&raw).await,Err(e) if e.code=="agent_secret_input"));
    assert!(driver.questions.lock().unwrap().is_empty());
    let safe = super::super::privacy::masked(&raw).unwrap();
    assert!(safe.ends_with("保留尾句"));
    driver
        .replies
        .lock()
        .unwrap()
        .push_back(format!("答复 {SECRET} 保留后文"));
    let result = send(&safe).await.unwrap();
    assert!(result.answer.ends_with("保留后文") && result.answer.contains("凭据已隐藏"));
    let h = app.history().unwrap();
    let id = result.conversation_id.unwrap();
    assert!(!serde_json::to_string(&h.turns(&id).unwrap())
        .unwrap()
        .contains(SECRET));
    let db = h.open().unwrap();
    for sql in ["SELECT title || checkpoint FROM sessions WHERE id=?","SELECT question || answer || submitted FROM turns JOIN turn_outputs USING(seq) WHERE session_id=?"]{
      assert!(!db.query_row(sql,[&id],|r|r.get::<_,String>(0)).unwrap().contains(SECRET))
  }
    for command in [
        crate::model_chat::controls::Command::Add {
            mode: crate::model_chat::controls::Mode::Queue,
            request: Uuid::new_v4().to_string(),
            text: raw.clone(),
        },
        crate::model_chat::controls::Command::SetGoal {
            text: raw.clone(),
            revision: None,
        },
    ] {
        assert!(
            matches!(h.control("actor",CASE,&id,command),Err(e) if e.code=="agent_secret_input")
        );
    }
    driver.replies.lock().unwrap().push_back(
        serde_json::json!({"tool":"extension","name":"case.task.draft","input":{"body":raw}})
            .to_string(),
    );
    assert!(matches!(send("新建待办").await,Err(e) if e.code=="agent_secret_output"));
    assert_eq!(reader.0.load(Ordering::SeqCst), 0);
    assert!(!driver.questions.lock().unwrap().join("").contains(SECRET));
    // A legacy row can be displayed without rewriting the source database.
    db.execute(
        "UPDATE turns SET question=?,answer=? WHERE session_id=?",
        rusqlite::params![raw, SECRET, id],
    )
    .unwrap();
    assert!(!serde_json::to_string(&h.turns(&id).unwrap())
        .unwrap()
        .contains(SECRET));
    let old: String = db
        .query_row("SELECT answer FROM turns WHERE session_id=?", [&id], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(old, SECRET);
}
