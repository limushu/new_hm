use super::{
    permissions::{ask, Reader},
    *,
};
use crate::model_chat::{
    history::organize::{Command, Response, Topic},
    history_search::Audience,
};
use std::sync::atomic::AtomicUsize;

#[tokio::test]
async fn organizing_preserves_turn_identity_and_private_feedback_across_restart() {
    let dir = tempfile::tempdir().unwrap();
    let driver = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
    let make = || {
        ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("history.db"))
    };
    let app = make();
    let reader = Reader(AtomicUsize::new(0));
    let q = ask(&app, CASE, "核对本案范围 18 万");
    let request = q.request_id.clone();
    let id = app
        .send_with_reader(q, &sink, Some(&reader))
        .await
        .unwrap()
        .conversation_id
        .unwrap();
    let h = app.history().unwrap();
    let act = |c| h.organize("actor", CASE, &id, c);
    assert!(h.organize("another", CASE, &id, Command::Inspect).is_err());
    assert!(h.organize("actor", "other", &id, Command::Inspect).is_err());
    let old = h.list_for_owner("actor").unwrap().remove(0);
    assert!(!old.pinned && !old.archived && !old.custom_title);
    assert_eq!(old.title, "核对本案范围 18 万");
    for title in ["  ", "A\nB", &"账".repeat(101)] {
        assert!(act(Command::Rename {
            revision: None,
            title: Some(title.into())
        })
        .is_err())
    }
    let renamed = act(Command::Rename {
        revision: None,
        title: Some(" 应收款核对 ".into()),
    })
    .unwrap();
    assert!(act(Command::Archive {
        revision: None,
        enabled: true
    })
    .is_err());
    let pinned = act(Command::Pin {
        revision: renamed.revision,
        enabled: true,
    })
    .unwrap();
    let list = h.list_for_owner("actor").unwrap();
    assert!(list[0].pinned && list[0].custom_title);
    assert_eq!(list[0].title, "应收款核对");
    let note = "另案的三万元不能冲减本案债务";
    let feedback = |req: &str, rev| Command::Feedback {
        request: req.to_string(),
        revision: rev,
        response: Some(Response {
            helpful: false,
            topic: Topic::Facts,
            detail: note.into(),
        }),
    };
    assert!(act(feedback("not-my-turn", None)).is_err());
    let view = act(feedback(&request, None)).unwrap();
    let rev = view.feedback[0].revision.clone();
    assert!(act(feedback(&request, None)).is_err());
    let archive = act(Command::Archive {
        revision: pinned.revision,
        enabled: true,
    })
    .unwrap();
    assert!(h
        .search_history("actor", CASE, "本案范围", Audience::Selection)
        .unwrap()
        .is_empty());
    assert_eq!(
        h.search_history("actor", CASE, "本案范围", Audience::Local)
            .unwrap()[0]
            .title,
        "应收款核对"
    );
    assert!(h
        .search_history("actor", CASE, note, Audience::Local)
        .unwrap()
        .is_empty());
    drop(app);
    let app = make();
    let h = app.history().unwrap();
    let act = |c| h.organize("actor", CASE, &id, c);
    assert!(h.list_for_owner("actor").unwrap()[0].archived);
    assert!(h.list_for_owner("other").unwrap().is_empty());
    assert_eq!(
        act(Command::Inspect).unwrap().feedback[0]
            .response
            .as_ref()
            .unwrap()
            .detail,
        note
    );
    let restored = act(Command::Archive {
        revision: archive.revision,
        enabled: false,
    })
    .unwrap();
    act(Command::Rename {
        revision: restored.revision,
        title: None,
    })
    .unwrap();
    assert_eq!(h.list_for_owner("actor").unwrap()[0].title, old.title);
    let mut follow = ask(&app, CASE, "继续按前一口径");
    follow.conversation_id = Some(id.clone());
    app.send_with_reader(follow, &sink, Some(&reader))
        .await
        .unwrap();
    let turns = h.turns(&id).unwrap();
    assert_eq!(turns.len(), 2);
    assert_eq!(turns[0].request_id, request);
    assert!(!serde_json::to_string(&turns).unwrap().contains(note));
    assert!(!serde_json::to_string(&*driver.prior.lock().unwrap())
        .unwrap()
        .contains(note));
    let removed = act(Command::Feedback {
        request: request.clone(),
        revision: Some(rev),
        response: None,
    })
    .unwrap();
    assert!(removed.feedback[0].response.is_none());
    assert!(act(feedback(&request, None)).is_err());
}
