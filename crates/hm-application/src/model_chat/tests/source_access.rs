use super::permissions::ask;
use super::*;
use crate::model_chat::sources::{Description, Hit, Results, SourceDriver};
use serde_json::{json, Value};
use std::sync::atomic::AtomicUsize;

pub(super) fn script(id: &str, text: &str) -> Option<String> {
    if id != "policy-test" {
        return None;
    }
    let name = if text.contains("\"source.secondary\"") {
        "source.secondary"
    } else {
        "source.testing"
    };
    let input = if text.ends_with("查找末段签收状态") {
        json!({"query":"目录"})
    } else if text.contains(" · 最后回执.txt") {
        let (before, _) = text.split_once(" · 最后回执.txt")?;
        json!({"reference":&before[before.len()-13..],"find":"签收","offset":15})
    } else if text.ends_with("用测试来源核对正文") {
        json!({"query":"单据"})
    } else if text.ends_with("自选系统路径") {
        json!({"query":"C:\\some-secret"})
    } else if text.ends_with("未经选取的编号") {
        json!({"reference":"R123","offset":0})
    } else if text.contains("用测试来源核对正文") && text.contains(" · 准许的名称") {
        let (start, _) = text.split_once(" · 准许的名称")?;
        let reference = &start[start.len() - 13..];
        json!({"reference":reference,"offset":0})
    } else {
        return None;
    };
    Some(json!({"tool":"extension","name":name,"input":input}).to_string())
}
struct TestDriver(Arc<AtomicUsize>, &'static str);
impl SourceDriver for TestDriver {
    fn supports_photo_preview(&self) -> bool {
        self.allow_selected_reads()
    }
    fn photo(&self, locator: &Value, version: &str) -> DriverResult<Vec<u8>> {
        assert_eq!(version, "1");
        assert_eq!(locator["privatePicture"], 0);
        Ok(vec![
            0xff, 0xd8, 0xff, 0xc0, 0, 8, 8, 0, 1, 0, 1, 1, 0xff, 0xd9,
        ])
    }
    fn allow_selected_reads(&self) -> bool {
        self.1 == "source.secondary"
    }
    fn location(&self, text: &str) -> Option<String> {
        text.contains("测试盘").then(|| "approved".to_owned())
    }
    fn search_in(&self, q: &str, location: Option<&str>) -> DriverResult<Option<Results>> {
        assert!(location.is_none_or(|p| p == "approved"));
        self.search(q)
    }
    fn description(&self) -> Description {
        Description {
            id: self.1,
            name: "核对来源",
            guidance: "测试",
            read_notice: "仅在设备预览正文",
            search_notice: "授权访问",
            query_required: true,
        }
    }
    fn search(&self, q: &str) -> DriverResult<Option<Results>> {
        if q == "目录" {
            self.0.fetch_add(1, Ordering::SeqCst);
            let mut hits: Vec<_> = (0..2600)
                .map(|i| Hit {
                    title: format!("照片{i:04}.jpg"),
                    locator: json!({"privatePicture":i}),
                    version: "1".into(),
                    readable: false,
                })
                .collect();
            hits.extend((0..45).map(|i| Hit {
                title: format!("未选 {i}{}.txt", "重".repeat(115)),
                locator: json!({"private":i}),
                version: "1".into(),
                readable: true,
            }));
            hits.push(Hit {
                title: "最后回执.txt".into(),
                locator: json!({"private":"late"}),
                version: "revision".into(),
                readable: true,
            });
            return Ok(Some(Results {
                local_scope: Some("本机检索根目录".into()),
                hits,
                incomplete: false,
                skipped: 0,
            }));
        }
        assert_eq!(q, "单据");
        self.0.fetch_add(1, Ordering::SeqCst);
        Ok(Some(Results {
            local_scope: Some("本机检索根目录".into()),
            hits: ["准许的名称", "不得披露的名称", "另一个选中项"]
                .iter()
                .enumerate()
                .map(|(n, t)| Hit {
                    title: t.to_string(),
                    version: "revision".into(),
                    locator: json!({"private":format!("本机目录不外发{n}")}),
                    readable: true,
                })
                .collect(),
            incomplete: true,
            skipped: 3,
        }))
    }
    fn read(&self, locator: &Value, version: &str) -> DriverResult<String> {
        self.0.fetch_add(1, Ordering::SeqCst);
        if locator["private"] == "late" {
            return Ok("先前签收其他物品。".to_owned()
                + &"段落🌏。".repeat(1300)
                + "本单尚未签收。末段✓");
        }
        assert_eq!(locator["private"], "本机目录不外发0");
        assert_eq!(version, "revision");
        Ok("正文第 1 行。最后一行证据✎".into())
    }
}
pub(super) fn resume(
    app: &ModelChat,
    case: &str,
    request: &str,
    pending: &Reply,
    selected: &[usize],
) -> Input {
    let mut input = ask(app, case, "恢复原任务");
    input.conversation_id = pending.conversation_id.clone();
    input.collect_request_id = Some(request.into());
    input.decision = Some(Decision {
        answer: None,
        id: pending.interaction.as_ref().unwrap().id.clone(),
        selected: selected.into(),
    });
    app.prepare_interactive(&mut input).unwrap();
    input
}
#[tokio::test]
async fn search_and_read_each_require_approval_then_separate_selection_across_restart() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let dir = tempfile::tempdir().unwrap();
        let driver = Arc::new(Fake::new("policy-test", mode));
        let count = Arc::new(AtomicUsize::new(0));
        let make = || {
            ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
                .with_source(TestDriver(count.clone(), "source.testing"))
                .with_history(dir.path().join("jobs.db"))
        };
        let app = make();
        let case = Uuid::nil().to_string();
        let start = ask(&app, &case, "用测试来源核对正文");
        let request = start.request_id.clone();
        let first = app.send(start, &sink).await.unwrap();
        assert_eq!(first.state, Finish::Waiting);
        assert_eq!(count.load(Ordering::SeqCst), 0);
        let choose = |pending: &Reply, sel: &[usize]| resume(&app, &case, &request, pending, sel);
        let old = choose(&first, &[0]);
        let names = app.send(choose(&first, &[0]), &sink).await.unwrap();
        assert_eq!(count.load(Ordering::SeqCst), 1);
        let card = names
            .interaction
            .as_ref()
            .unwrap()
            .permission
            .as_ref()
            .unwrap();
        assert_eq!(card.preview.len(), 3);
        assert!(card.summary.as_deref().unwrap().contains("未覆盖全部"));
        let restart = make();
        let session = names.conversation_id.as_deref();
        let pending = |actor: &str| {
            restart.pending_for_owner(
                case.clone(),
                "policy-test".into(),
                "p".into(),
                session,
                || Ok(actor.into()),
            )
        };
        assert!(pending("wrong").is_err());
        assert_eq!(
            pending("actor").unwrap().unwrap().interaction,
            names.interaction
        );
        assert!(!serde_json::to_string(&names)
            .unwrap()
            .contains("本机目录不外发"));
        assert!(restart.send(old, &sink).await.is_err());
        for invalid in [&[0, 1][..], &[1, 1], &[5]] {
            assert!(restart.send(choose(&names, invalid), &sink).await.is_err());
        }
        assert_eq!(driver.seen.lock().unwrap().len(), 1);
        let read = restart.send(choose(&names, &[1, 3]), &sink).await.unwrap();
        assert_eq!(count.load(Ordering::SeqCst), 1);
        assert_eq!(driver.seen.lock().unwrap().len(), 2);
        assert!(read
            .interaction
            .as_ref()
            .unwrap()
            .permission
            .as_ref()
            .unwrap()
            .target
            .contains("准许的名称"));
        let content = make().send(choose(&read, &[0]), &sink).await.unwrap();
        assert_eq!(count.load(Ordering::SeqCst), 2);
        assert_eq!(driver.seen.lock().unwrap().len(), 2);
        assert!(content
            .interaction
            .as_ref()
            .unwrap()
            .permission
            .as_ref()
            .unwrap()
            .preview[0]
            .ends_with("最后一行证据✎"));
        let done = make().send(choose(&content, &[1]), &sink).await.unwrap();
        assert_eq!(done.state, Finish::Complete);
        // The scripted model asks for the same file twice. It gets a repair
        // observation, never a new grant or a second read.
        assert_eq!(done.steps.len(), 3);
        assert_eq!(done.steps[2].label, "跳过无效操作");
        assert_eq!(count.load(Ordering::SeqCst), 2);
        assert!(!done.answer.contains("授权"));
        let evidence = done.steps[1].source.as_ref().unwrap();
        assert_eq!(evidence.origin.as_deref(), Some("source.testing"));
        assert_eq!(evidence.version.len(), 64);
        assert!(evidence.quote.ends_with("最后一行证据✎"));
        let saved = app.history().unwrap().turns(session.unwrap()).unwrap();
        assert_eq!(saved[0].steps[1].source.as_ref(), Some(evidence));
        assert!(!serde_json::to_string(&done.steps)
            .unwrap()
            .contains("本机目录不外发"));
        let prompts = driver.questions.lock().unwrap();
        assert!(prompts.iter().all(|p| !p.contains("本机检索根目录")));
        assert_eq!(prompts.len(), 4);
        assert!(prompts[3].contains("已经完成"));
        assert!(prompts[1].contains("另一个选中项"));
        assert!(prompts[1].contains("未覆盖全部"));
        assert!(prompts[1].contains("\"reference\""));
        assert!(prompts[2].contains("\"skill.draft\""));
        assert!(!prompts[1].contains("最后一行证据"));
        assert!(prompts[2].contains("最后一行证据"));
        for p in prompts.iter() {
            assert!(!p.contains("不得披露的名称"));
            assert!(!p.contains("本机目录不外发"));
        }
    }
}

#[tokio::test]
async fn same_method_across_transports_and_replaced_source_still_needs_fresh_approvals() {
    use super::skills::{method, save};
    let dir = tempfile::tempdir().unwrap();
    let history = dir.path().join("jobs.db");
    let store = ModelChat::new([]).with_history(history.clone());
    let entry = store
        .history()
        .unwrap()
        .skills(
            "actor",
            CASE,
            save(None, true, method("核对正文并列出末段对应的出处")),
        )
        .unwrap()
        .remove(0);
    let case = Uuid::nil().to_string();
    let mut receipts = Vec::new();
    for (mode, source) in [
        (HistoryMode::Messages, "source.testing"),
        (HistoryMode::ProviderSession, "source.secondary"),
    ] {
        let driver = Arc::new(Fake::new("policy-test", mode));
        let count = Arc::new(AtomicUsize::new(0));
        let app = ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
            .with_source(TestDriver(count.clone(), source))
            .with_history(history.clone());
        let mut input = ask(&app, &case, "用测试来源核对正文");
        input.skill = Some(entry.base.clone());
        let request = input.request_id.clone();
        let mut page = app.send(input, &sink).await.unwrap();
        for (index, decision) in [0, 1, 0, 1].into_iter().enumerate() {
            let form = page
                .interaction
                .as_ref()
                .unwrap()
                .permission
                .as_ref()
                .unwrap();
            assert_eq!(form.capability, source);
            assert_eq!(form.remember_minutes, None);
            assert_eq!(count.load(Ordering::SeqCst), index.div_ceil(2));
            page = app
                .send(resume(&app, &case, &request, &page, &[decision]), &sink)
                .await
                .unwrap();
        }
        assert_eq!(page.state, Finish::Complete);
        assert_eq!(
            page.steps[2].source.as_ref().unwrap().origin.as_deref(),
            Some(source)
        );
        let prompts = driver.questions.lock().unwrap();
        assert!(prompts.iter().all(|p| !p.contains("本机检索根目录")));
        assert!(prompts[0].contains("核对正文并列出末段对应的出处"));
        assert!(!prompts[0].contains("准许的名称"));
        assert!(!prompts[0].contains("最后一行证据"));
        receipts.push((page.conversation_id, page.steps[0].detail.clone()));
    }
    assert_ne!(receipts[0].0, receipts[1].0);
    assert_eq!(receipts[0].1, receipts[1].1);
}

#[tokio::test]
async fn removing_a_driver_before_disclosure_invalidates_the_pending_request() {
    let dir = tempfile::tempdir().unwrap();
    let model = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
    let count = Arc::new(AtomicUsize::new(0));
    let make = || {
        ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("jobs.db"))
    };
    let app = make().with_source(TestDriver(count.clone(), "source.testing"));
    let case = Uuid::nil().to_string();
    let input = ask(&app, &case, "用测试来源核对正文");
    let request = input.request_id.clone();
    let first = app.send(input, &sink).await.unwrap();
    let names = app
        .send(resume(&app, &case, &request, &first, &[0]), &sink)
        .await
        .unwrap();
    let replacement = make();
    let input = resume(&replacement, &case, &request, &names, &[1]);
    assert!(matches!(replacement.send(input,&sink).await,Err(e) if e.code=="agent_lease_changed"));
    assert!(replacement
        .pending_for_owner(
            case,
            "policy-test".into(),
            "p".into(),
            names.conversation_id.as_deref(),
            || Ok("actor".into())
        )
        .unwrap()
        .is_none());
    assert_eq!(model.questions.lock().unwrap().len(), 1);
    assert_eq!(count.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn no_implicit_access_no_cross_task_reference_and_no_disclosure_after_refusal() {
    let dir = tempfile::tempdir().unwrap();
    let driver = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
    let count = Arc::new(AtomicUsize::new(0));
    let app = ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
        .with_source(TestDriver(count.clone(), "source.testing"))
        .with_history(dir.path().join("jobs.db"));
    let case = Uuid::nil().to_string();
    for invalid in ["自选系统路径", "未经选取的编号"] {
        assert!(app
            .send(ask(&app, &case, invalid), &sink)
            .await
            .unwrap()
            .interaction
            .is_none());
    }
    let start = ask(&app, &case, "用测试来源核对正文");
    let req = start.request_id.clone();
    let first = app.send(start, &sink).await.unwrap();
    let no = app
        .send(resume(&app, &case, &req, &first, &[1]), &sink)
        .await
        .unwrap();
    assert_eq!(no.state, Finish::Complete);
    assert_eq!(count.load(Ordering::SeqCst), 0);
    let start = ask(&app, &case, "用测试来源核对正文");
    let req = start.request_id.clone();
    let first = app.send(start, &sink).await.unwrap();
    let names = app
        .send(resume(&app, &case, &req, &first, &[0]), &sink)
        .await
        .unwrap();
    let no = app
        .send(resume(&app, &case, &req, &names, &[0]), &sink)
        .await
        .unwrap();
    assert_eq!(no.state, Finish::Complete);
    assert_eq!(count.load(Ordering::SeqCst), 1);
    for text in driver.questions.lock().unwrap().iter() {
        assert!(!text.contains("准许的名称"));
    }
}

#[tokio::test]
async fn read_only_the_chosen_file_without_prompting_for_each_slice() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let dir = tempfile::tempdir().unwrap();
        let driver = Arc::new(Fake::new("policy-test", mode));
        let count = Arc::new(AtomicUsize::new(0));
        let make = || {
            ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
                .with_source(TestDriver(count.clone(), "source.secondary"))
                .with_history(dir.path().join("jobs.db"))
        };
        let app = make();
        let case = Uuid::nil().to_string();
        let start = ask(&app, &case, "用测试来源核对正文");
        let request = start.request_id.clone();
        let first = app.send(start, &sink).await.unwrap();
        let choose = |pending: &Reply, sel: &[usize]| resume(&app, &case, &request, pending, sel);
        let names = app.send(choose(&first, &[0]), &sink).await.unwrap();
        assert!(
            names
                .interaction
                .as_ref()
                .unwrap()
                .permission
                .as_ref()
                .unwrap()
                .selected_reads
        );
        assert!(make().send(choose(&names, &[4]), &sink).await.is_err());
        assert_eq!(count.load(Ordering::SeqCst), 1);
        let done = make().send(choose(&names, &[1, 4]), &sink).await.unwrap();
        assert_eq!(done.state, Finish::Complete);
        assert_eq!(count.load(Ordering::SeqCst), 2);
        assert!(done.steps[1]
            .source
            .as_ref()
            .unwrap()
            .quote
            .contains("最后一行"));
        let prompts = driver.questions.lock().unwrap();
        assert!(prompts.iter().all(|p| !p.contains("本机检索根目录")));
        assert!(!prompts.iter().any(|p| p.contains("不得披露")
            || p.contains("本机目录不外发")
            || p.contains("另一个选中项")));
    }
}

#[tokio::test]
async fn large_private_preview_restarts_and_sends_only_selected_late_passage() {
    let dir = tempfile::tempdir().unwrap();
    let driver = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
    let count = Arc::new(AtomicUsize::new(0));
    let make = || {
        ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
            .with_source(TestDriver(count.clone(), "source.secondary"))
            .with_history(dir.path().join("jobs.db"))
    };
    let case = Uuid::nil().to_string();
    let app = make();
    let mut start = ask(&app, &case, "在测试盘查找末段签收状态");
    start.auto_local = true;
    let id = start.request_id.clone();
    let names = app.send(start, &sink).await.unwrap();
    let view = names
        .interaction
        .as_ref()
        .unwrap()
        .permission
        .as_ref()
        .unwrap();
    assert_eq!(view.preview.len(), 2048);
    assert_eq!(
        view.name_selection.as_ref().unwrap().scope.as_deref(),
        Some("本机检索根目录")
    );
    assert!(view.summary.as_deref().unwrap().contains("未覆盖全部"));
    assert_eq!(view.name_selection.as_ref().unwrap().readable.len(), 46);
    assert!(view.preview[45].contains("最后回执.txt"));
    assert_eq!(view.name_selection.as_ref().unwrap().photos.len(), 2002);
    assert!(!serde_json::to_string(view)
        .unwrap()
        .contains("privatePicture"));
    let photo = |row| crate::model_chat::sources::photos::Address {
        row,
        session: names.conversation_id.clone().unwrap(),
        choice: names.interaction.as_ref().unwrap().id.clone(),
    };
    let picture = make().directory_photo("actor", &case, photo(47)).unwrap();
    assert_eq!(picture.last(), Some(&0xd9));
    for row in [0, 1, 46, 2049] {
        assert!(make().directory_photo("actor", &case, photo(row)).is_err());
    }
    let mut expired = photo(47);
    expired.choice.push('x');
    assert!(make().directory_photo("actor", &case, expired).is_err());
    assert!(make().directory_photo("someone", &case, photo(47)).is_err());
    assert!(make().directory_photo("actor", "other", photo(47)).is_err());
    let choose = |s: &[usize]| resume(&app, &case, &id, &names, s);
    for invalid in [
        (47..80).collect::<Vec<_>>(),
        (1..33).collect(),
        vec![47, 2049],
    ] {
        assert!(make().send(choose(&invalid), &sink).await.is_err());
    }
    assert_eq!(driver.seen.lock().unwrap().len(), 1);
    let done = make().send(choose(&[46, 2049]), &sink).await.unwrap();
    assert_eq!(done.state, Finish::Complete);
    assert!(make().directory_photo("actor", &case, photo(47)).is_err());
    assert_eq!(count.load(Ordering::SeqCst), 2);
    let evidence = done.steps[1].source.as_ref().unwrap();
    assert_eq!(evidence.quote, "本单尚未签收。");
    let saved = make()
        .history()
        .unwrap()
        .turns(names.conversation_id.as_ref().unwrap())
        .unwrap();
    let record = saved[0].steps[0].selection.as_ref().unwrap();
    assert!(record.target.contains("本机检索根目录"));
    assert_eq!(record.names, [view.preview[45].clone()]);
    assert!(record.body);
    assert_eq!(
        evidence.offset,
        "先前签收其他物品。".chars().count() + 4 * 1300
    );
    let prompts = driver.questions.lock().unwrap();
    assert!(prompts.iter().all(|p| !p.contains("本机检索根目录")));
    assert!(prompts
        .iter()
        .any(|p| p.contains("末段✓") && p.contains("next_offset=")));
    assert!(prompts.iter().all(|p| !p.contains("照片000")
        && !p.contains("未选 0")
        && !p.contains("先前签收其他物品")));
}

#[tokio::test]
async fn automatic_scoped_search_stages_names_without_disclosure_and_honors_refusal() {
    for (source, text, scoped) in [
        ("source.secondary", "在测试盘用测试来源核对正文", true),
        ("source.testing", "在测试盘用测试来源核对正文", false),
        ("source.secondary", "用测试来源核对正文", false),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let driver = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
        let count = Arc::new(AtomicUsize::new(0));
        let app = ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
            .with_source(TestDriver(count.clone(), source))
            .with_history(dir.path().join("jobs.db"));
        let case = Uuid::nil().to_string();
        let mut start = ask(&app, &case, text);
        start.auto_local = true;
        let id = start.request_id.clone();
        let first = app.send(start, &sink).await.unwrap();
        assert_eq!(first.state, Finish::Waiting);
        let expected = usize::from(scoped);
        assert_eq!(count.load(Ordering::SeqCst), expected);
        assert_eq!(driver.seen.lock().unwrap().len(), 1);
        assert_eq!(
            first
                .interaction
                .as_ref()
                .unwrap()
                .permission
                .as_ref()
                .unwrap()
                .preview
                .len(),
            expected * 3
        );
        let decline = resume(&app, &case, &id, &first, &[usize::from(!scoped)]);
        let done = app.send(decline, &sink).await.unwrap();
        assert_eq!(done.state, Finish::Complete);
        assert_eq!(count.load(Ordering::SeqCst), expected);
        assert!(driver
            .questions
            .lock()
            .unwrap()
            .iter()
            .all(|q| !q.contains("准许的名称")));
    }
}
