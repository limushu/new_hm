use super::{
    goal::scripted,
    permissions::{ask, Reader},
    *,
};
use crate::model_chat::controls::{Command, Message, Mode, Phase};
use std::sync::atomic::AtomicUsize;
const NEXT: &str = r#"{"goal":"continue","progress":"已列出三条待核线索","next":"核实来源"}"#;
const MORE: &str = r#"{"goal":"continue","progress":"找到了两个不一致之处","next":"汇总缺件"}"#;
const ASK: &str = r#"{"tool":"parties","offset":0}"#;
fn follow(app: &ModelChat, id: &str, row: &Message) -> Input {
    let mut input = ask(app, CASE, &row.text);
    input.request_id = row.id.clone();
    input.conversation_id = Some(id.into());
    input.queue_revision = Some(row.revision.clone());
    input
}
async fn open(app: &ModelChat, reader: &Reader) -> String {
    let mut q = ask(app, CASE, "核对全部证据");
    q.goal = Some(q.input.question.clone());
    app.send_with_reader(q, &sink, Some(reader))
        .await
        .unwrap()
        .conversation_id
        .unwrap()
}

#[tokio::test]
async fn only_committed_rounds_advance_and_restart_never_replays_or_grants_access() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let dir = tempfile::tempdir().unwrap();
        let model = scripted(mode, &["核对口径", NEXT, MORE, NEXT, NEXT, "需要用户澄清"]);
        model.checkpoints.store(true, Ordering::SeqCst);
        let make = || {
            ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
                .with_history(dir.path().join("history.db"))
        };
        let app = make();
        let reader = Reader(AtomicUsize::new(0));
        let id = open(&app, &reader).await;
        let control = |cmd| app.history()?.control("actor", CASE, &id, cmd);
        let revision = control(Command::List).unwrap().goal.unwrap().revision;
        for limit in [0, 13] {
            assert!(control(Command::Advance {
                revision: revision.clone(),
                limit
            })
            .is_err());
        }
        let panel = control(Command::Advance { revision, limit: 2 }).unwrap();
        let row = panel.advance.unwrap();
        let q = follow(&app, &id, &row);
        let mut bad = q.clone();
        bad.auto_local = true;
        assert!(app
            .send_with_reader(bad, &sink, Some(&reader))
            .await
            .is_err());
        let mut bad = q.clone();
        bad.input.question.push('!');
        bad.display.as_mut().unwrap().question.push('!');
        assert!(app
            .send_with_reader(bad, &sink, Some(&reader))
            .await
            .is_err());
        let done = app
            .send_with_reader(q.clone(), &sink, Some(&reader))
            .await
            .unwrap();
        assert!(done.answer.starts_with("已列出三条") && !done.answer.contains("continue"));
        assert!(done.steps.last().unwrap().label.contains("1 / 2"));
        assert_eq!(model.questions.lock().unwrap().len(), 2);
        assert!(app.send_with_reader(q, &sink, Some(&reader)).await.is_err());
        drop(app);
        let app = make();
        let control = |cmd| app.history()?.control("actor", CASE, &id, cmd);
        let panel = control(Command::List).unwrap();
        let second = panel.advance.unwrap();
        assert_ne!(row.id, second.id);
        assert_eq!(row.request, second.request);
        assert_eq!(model.questions.lock().unwrap().len(), 2);
        let send = |m: &Message| app.send_with_reader(follow(&app, &id, m), &sink, Some(&reader));
        let done = send(&second).await.unwrap();
        assert!(done.steps.last().unwrap().detail.contains("上限"));
        assert!(control(Command::List).unwrap().advance.is_none());
        let renew = || {
            control(Command::Advance {
                revision: control(Command::List)?.goal.unwrap().revision,
                limit: 8,
            })
        };
        send(&renew().unwrap().advance.unwrap()).await.unwrap();
        let dup = send(&control(Command::List).unwrap().advance.unwrap())
            .await
            .unwrap();
        assert!(dup.steps.last().unwrap().detail.contains("重复"));
        assert!(control(Command::List).unwrap().advance.is_none());
        let last = send(&renew().unwrap().advance.unwrap()).await.unwrap();
        assert_eq!(last.answer, "需要用户澄清");
        assert!(control(Command::List).unwrap().advance.is_none());
        let questions = model.questions.lock().unwrap();
        assert_eq!(questions.len(), 6);
        assert!(questions[1].contains("不能继承上轮权限") && questions[2].contains("核对全部证据"));
        assert_eq!(app.history().unwrap().turns(&id).unwrap().len(), 6);
        assert_eq!(reader.0.load(Ordering::SeqCst), 0);
    }
}

#[tokio::test]
async fn changed_goal_invalidates_outstanding_round_before_tool_or_permission() {
    for pause_at in ["reserved", "submitted", "approval"] {
        let dir = tempfile::tempdir().unwrap();
        let model = scripted(HistoryMode::Messages, &["第一份", ASK, "不应收到"]);
        model.checkpoints.store(true, Ordering::SeqCst);
        let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("history.db"));
        let reader = Reader(AtomicUsize::new(0));
        let id = open(&app, &reader).await;
        let control = |cmd| app.history()?.control("actor", CASE, &id, cmd);
        let panel = control(Command::Advance {
            revision: control(Command::List).unwrap().goal.unwrap().revision,
            limit: 3,
        })
        .unwrap();
        let revision = panel.goal.unwrap().revision;
        let msg = panel.advance.unwrap();
        let change = || {
            control(Command::Change {
                revision: revision.clone(),
                phase: Phase::Paused,
            })
        };
        if pause_at == "reserved" {
            change().unwrap();
        }
        let mut q = follow(&app, &id, &msg);
        let mut res = app
            .send_with_reader(
                q.clone(),
                &|ev| {
                    if pause_at == "submitted" && matches!(ev, Event::Submitted(_)) {
                        change()?;
                    }
                    Ok(())
                },
                Some(&reader),
            )
            .await;
        if pause_at == "approval" {
            let item = res.unwrap().interaction.unwrap();
            change().unwrap();
            q.collect_request_id = Some(msg.id);
            q.queue_revision = None;
            q.request_id = Uuid::new_v4().to_string();
            q.decision = Some(Decision {
                id: item.id,
                selected: vec![0],
                answer: None,
            });
            res = app.send_with_reader(q, &sink, Some(&reader)).await;
        }
        let err = res.err().unwrap();
        assert_eq!(
            err.code,
            if pause_at == "reserved" {
                "agent_control_changed"
            } else {
                "agent_round_changed"
            }
        );
        assert!(control(Command::List).unwrap().advance.is_none());
        assert_eq!(
            model.questions.lock().unwrap().len(),
            if pause_at == "reserved" { 1 } else { 2 }
        );
        assert_eq!(reader.0.load(Ordering::SeqCst), 0);
    }
}

#[tokio::test]
async fn a_queued_question_or_new_user_turn_supersedes_automatic_work() {
    let dir = tempfile::tempdir().unwrap();
    let model = scripted(
        HistoryMode::Messages,
        &["初步核对", NEXT, "解释补充", "普通追问"],
    );
    model.checkpoints.store(true, Ordering::SeqCst);
    let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
        .with_history(dir.path().join("history.db"));
    let reader = Reader(AtomicUsize::new(0));
    let id = open(&app, &reader).await;
    let control = |cmd| app.history()?.control("actor", CASE, &id, cmd);
    let renew = || {
        control(Command::Advance {
            revision: control(Command::List)?.goal.unwrap().revision,
            limit: 3,
        })
    };
    let row = renew().unwrap().advance.unwrap();
    app.send_with_reader(
        follow(&app, &id, &row),
        &|ev| {
            if matches!(ev, Event::Submitted(_)) {
                control(Command::Add {
                    request: row.id.clone(),
                    mode: Mode::Queue,
                    text: "请解释照片来源".into(),
                })?;
            }
            Ok(())
        },
        Some(&reader),
    )
    .await
    .unwrap();
    let panel = control(Command::List).unwrap();
    assert!(panel.advance.is_none());
    let queued = follow(&app, &id, &panel.messages[0]);
    app.send_with_reader(queued, &sink, Some(&reader))
        .await
        .unwrap();
    let stale = follow(&app, &id, &renew().unwrap().advance.unwrap());
    let mut human = ask(&app, CASE, "先问别的");
    human.conversation_id = Some(id.clone());
    app.send_with_reader(human, &sink, Some(&reader))
        .await
        .unwrap();
    assert!(app
        .send_with_reader(stale, &sink, Some(&reader))
        .await
        .is_err());
    assert_eq!(model.questions.lock().unwrap().len(), 4);
}
