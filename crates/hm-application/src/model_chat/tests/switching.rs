use super::*;
fn turn(provider: &str, id: Option<String>, shown: &str) -> Input {
    let mut input = req(provider, id, "机密引用，不可转交");
    input.tool_owner = Some("owner".into());
    input.display = Some(history::DisplayQuestion {
        question: shown.into(),
        refs: vec!["材料.docx".into()],
    });
    input
}
fn change(session: &str, provider: &str, target: &str) -> SwitchModel {
    SwitchModel {
        session: session.into(),
        case_id: CASE.into(),
        provider: provider.into(),
        connection: "p".into(),
        target_provider: target.into(),
        target_connection: "p".into(),
        model: None,
        confirm_transfer: true,
    }
}
#[tokio::test]
async fn keep_session_across_restart_and_never_move_cursors_files_or_hidden_inputs() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("chat.db");
    let api = Arc::new(Fake::new("api", HistoryMode::Messages));
    let site = Arc::new(Fake::new("site", HistoryMode::ProviderSession));
    let start = || {
        ModelChat::new([api.clone() as Arc<dyn ModelDriver>, site.clone()])
            .with_history(path.clone())
    };
    let chat = start();
    let mut input = turn("site", None, "首问");
    input.input.question.push_str("请交付示例");
    let request_id = input.request_id.clone();
    let id = chat
        .send(input, &sink)
        .await
        .unwrap()
        .conversation_id
        .unwrap();
    let change_to_api = || change(&id, "site", "api");
    let mut denied = change_to_api();
    denied.confirm_transfer = false;
    assert_eq!(
        chat.switch_model(denied, "owner").await.unwrap_err().code,
        "permission_denied"
    );
    let mut wrong = change_to_api();
    wrong.case_id = Uuid::new_v4().to_string();
    assert_eq!(
        chat.switch_model(wrong, "owner").await.unwrap_err().code,
        "model_thread_changed"
    );
    assert_eq!(
        chat.switch_model(change_to_api(), "other")
            .await
            .unwrap_err()
            .code,
        "sync_account_changed"
    );
    let mut expired = change_to_api();
    expired.target_connection = "stale".into();
    assert_eq!(
        chat.switch_model(expired, "owner").await.unwrap_err().code,
        "research_endpoint_expired"
    );
    let db = chat.history().unwrap().open().unwrap();
    db.execute("INSERT INTO assistant_jobs VALUES(?,'pending','{}')", [&id])
        .unwrap();
    assert_eq!(
        chat.switch_model(change_to_api(), "owner")
            .await
            .unwrap_err()
            .code,
        "model_turn_pending"
    );
    db.execute("DELETE FROM assistant_jobs WHERE session_id=?", [&id])
        .unwrap();
    chat.switch_model(change_to_api(), "owner").await.unwrap();
    assert_eq!(
        chat.switch_model(change_to_api(), "owner")
            .await
            .unwrap_err()
            .code,
        "model_thread_changed"
    );
    assert!(api.seen.lock().unwrap().is_empty());
    drop(chat);
    let chat = start();
    let history = chat.history().unwrap();
    let receipt = history.receipts().unwrap();
    let request = super::super::task_runtime::RequestScope {
        id: &request_id,
        owner: "owner",
        session: Some(&id),
        provider: "site",
        connection: "p",
        case_id: CASE,
    };
    assert_eq!(receipt.get(request).unwrap().unwrap().session, id);
    assert!(receipt
        .get(super::super::task_runtime::RequestScope {
            provider: "api",
            ..request
        })
        .unwrap()
        .is_none());
    assert!(history.route_changed(&id, CASE, "site", "p").unwrap());
    let (original, source) = history.source(CASE, &id, 0, "样例.docx").unwrap();
    assert_eq!(original.scope.provider, "site");
    assert_eq!(source.cursor, "provider-private-cursor");
    chat.send(turn("api", Some(id.clone()), "次问"), &sink)
        .await
        .unwrap();
    assert_eq!(api.seen.lock().unwrap().as_slice(), &[(None, 1)]);
    chat.switch_model(change(&id, "api", "site"), "owner")
        .await
        .unwrap();
    chat.send(turn("site", Some(id.clone()), "追问"), &sink)
        .await
        .unwrap();
    {
        let questions = site.questions.lock().unwrap();
        let prompt = questions.last().unwrap();
        assert!(prompt.contains("首问") && prompt.contains("次问"));
        assert_eq!(prompt.matches("机密引用").count(), 1);
        assert!(!prompt.contains("材料.docx") && !prompt.contains("provider-private-cursor"));
    }
    assert_eq!(site.seen.lock().unwrap()[1], (None, 0));
    let sessions = history.list().unwrap();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].id, id);
    assert_eq!(sessions[0].title, "首问");
    assert_eq!(history.turns(&id).unwrap().len(), 3);
    assert_eq!(
        history
            .source(CASE, &id, 0, "样例.docx")
            .unwrap()
            .0
            .scope
            .provider,
        "site"
    );
}
