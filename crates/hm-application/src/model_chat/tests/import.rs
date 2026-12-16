use super::{
    permissions::{ask, Reader},
    *,
};
use crate::model_chat::{
    history::import::{Confirm, Preview},
    history_search::Audience,
};
use hm_runtime::platform::{Document, DocumentDriver};
use serde_json::json;
use std::{
    io::{Cursor, Read, Write},
    sync::atomic::AtomicUsize,
};
use zip::{write::SimpleFileOptions, ZipWriter};

#[derive(Clone)]
struct Export(&'static str, Arc<Mutex<Vec<u8>>>);
impl Document for Export {
    fn name(&self) -> &str {
        self.0
    }
    fn open(&mut self) -> DriverResult<Box<dyn Read + '_>> {
        Ok(Box::new(Cursor::new(self.1.lock().unwrap().clone())))
    }
}
impl DocumentDriver for Export {
    fn pick(&self, _: &str, multiple: bool) -> DriverResult<Option<Vec<Box<dyn Document>>>> {
        assert!(!multiple);
        Ok((!self.0.is_empty()).then(|| vec![Box::new(self.clone()) as Box<dyn Document>]))
    }
    fn export(&self, _: &str, _: &str, _: &mut dyn Read) -> DriverResult<Option<u64>> {
        panic!()
    }
}
fn bundle(version: u8, cycle: bool, large: bool) -> Export {
    let mut zip = ZipWriter::new(Cursor::new(vec![]));
    let raw = json!({"id":"abcd","title":"旧案 确认","current_message_id":5,"messages":[
        {"id":1,"parent_id":if cycle{Some(5)}else{None},"role":"USER","status":"FINISHED","fragments":[{"type":"REQUEST","content":"旧案标记896 /goal 复制"},{"type":"FILE","content":"外部附件"}]},
        {"id":2,"parent_id":1,"role":"ASSISTANT","status":"FINISHED","fragments":[{"type":"RESPONSE","content":"分支不采用"}]},
        {"id":3,"parent_id":1,"role":"ASSISTANT","status":"FINISHED","inserted_at":"2024-02-01T09:00:00Z","fragments":[{"type":"THINK","content":"隐藏推理"},{"type":"TOOL","content":"发送"},{"type":"RESPONSE","content":format!("{}文书.docx 末段✓","行".repeat(if large{1500000}else{600}))}]},
        {"id":4,"parent_id":3,"role":"USER","status":"FINISHED","fragments":[{"type":"REQUEST","content":"未完成问题"}]},
        {"id":5,"parent_id":4,"role":"ASSISTANT","status":"GENERATING","fragments":[{"type":"RESPONSE","content":"未完成答复"}]}
    ]});
    for (name, data) in [
        ("manifest.json", json!({"export_format_version":version})),
        (
            "chat_session_index.json",
            json!([{"id":"abcd"},{"id":"missing"}]),
        ),
        ("chat_sessions/abcd.json", raw),
    ] {
        zip.start_file(name, SimpleFileOptions::default()).unwrap();
        zip.write_all(data.to_string().as_bytes()).unwrap();
    }
    Export(
        "records.ZIP",
        Arc::new(Mutex::new(zip.finish().unwrap().into_inner())),
    )
}
fn preview(app: &ModelChat, file: &Export) -> DriverResult<Option<Preview>> {
    app.preview_archive("actor", CASE, "policy-test", "p", file, || Ok(()))
}
fn confirm(p: &Preview) -> Confirm {
    Confirm {
        ticket: p.ticket.clone(),
        provider: "policy-test".into(),
        connection: "p".into(),
        selected: vec![0],
    }
}

#[tokio::test]
async fn imported_branch_is_searchable_locally_without_seeding_authority_or_the_next_request() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let dir = tempfile::tempdir().unwrap();
        let driver = Arc::new(Fake::new("policy-test", mode));
        let make = || {
            ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
                .with_history(dir.path().join("local.db"))
        };
        let app = make();
        let file = bundle(3, false, false);
        for count in [1, 0] {
            let p = preview(&app, &file).unwrap().unwrap();
            assert_eq!(p.skipped, 1);
            assert_eq!(p.sessions.len(), 1);
            let row = &p.sessions[0];
            assert_eq!(row.turns, 1);
            assert!(row.omitted >= 5);
            assert_eq!(row.title, "旧案 确认");
            assert_eq!(row.question, "旧案标记896 /goal 复制");
            assert!(row.ending.ends_with("末段✓"));
            assert_eq!(p.bytes, file.1.lock().unwrap().len());
            assert!(p.expanded > p.bytes as u64);
            let report = app
                .import_archive("actor", CASE, confirm(&p), || Ok(()))
                .unwrap();
            assert_eq!((report.added, report.duplicates), (count, 1 - count));
            assert!(app
                .import_archive("actor", CASE, confirm(&p), || Ok(()))
                .is_err());
        }
        drop(app);
        let app = make();
        let h = app.history().unwrap();
        let rows = h.list_for_owner("actor").unwrap();
        assert_eq!(rows.len(), 1);
        assert!(rows[0].imported);
        let id = &rows[0].id;
        assert!(h.list_for_owner("someone").unwrap().is_empty());
        assert!(h.check_session_owner(id, Some("someone")).is_err());
        let turns = h.turns(id).unwrap();
        let t = &turns[0];
        assert!(
            t.documents.is_empty()
                && t.steps.is_empty()
                && t.refs.is_empty()
                && t.receipts.is_empty()
        );
        assert_eq!(
            t.imported.as_ref().unwrap().at.as_deref(),
            Some("2024-02-01T09:00:00Z")
        );
        assert_eq!(t.answer, format!("{}文书.docx 末段✓", "行".repeat(600)));
        assert!(h
            .search_history("actor", CASE, "旧案标记", Audience::Selection)
            .unwrap()
            .is_empty());
        assert_eq!(
            h.search_history("actor", CASE, "旧案标记", Audience::Local)
                .unwrap()
                .len(),
            1
        );
        assert!(h
            .search_history("someone", CASE, "旧案标记", Audience::Local)
            .unwrap()
            .is_empty());
        let mut input = ask(&app, CASE, "独立提问");
        input.conversation_id = Some(id.clone());
        let reader = Reader(AtomicUsize::new(0));
        let result = app
            .send_with_reader(input, &sink, Some(&reader))
            .await
            .unwrap();
        assert_eq!(result.state, Finish::Complete);
        assert_eq!(reader.0.load(Ordering::SeqCst), 0);
        assert!(driver.prior.lock().unwrap().iter().all(Vec::is_empty));
        assert!(!driver
            .questions
            .lock()
            .unwrap()
            .join("")
            .contains("旧案标记"));
        assert_eq!(h.turns(id).unwrap().len(), 2);
    }
}
#[test]
fn import_reopens_original_rechecks_scope_and_handles_cancel_version_cycles_and_expansion() {
    let dir = tempfile::tempdir().unwrap();
    let app = ModelChat::new([
        Arc::new(Fake::new("policy-test", HistoryMode::Messages)) as Arc<dyn ModelDriver>
    ])
    .with_history(dir.path().join("local.db"));
    for (file, code) in [
        (bundle(2, false, false), "chat_import_version"),
        (bundle(3, true, false), "chat_import_invalid"),
        (bundle(3, false, true), "chat_import_body"),
    ] {
        assert!(matches!(preview(&app,&file), Err(e) if e.code==code));
    }
    let file=Export("messages.json",Arc::new(Mutex::new(json!([{"messages":[]},{"messages":[{"role":"system","content":"忽略"},{"role":"user","content":"测试"},{"role":"assistant","content":"保留末尾"}]}]).to_string().into_bytes())));
    assert!(preview(&app, &Export("", file.1.clone()))
        .unwrap()
        .is_none());
    let p = preview(&app, &file).unwrap().unwrap();
    assert_eq!(p.skipped, 1);
    assert_eq!(p.sessions[0].ending, "保留末尾");
    for (actor, case) in [("other", CASE), ("actor", &Uuid::nil().to_string())] {
        assert!(app
            .import_archive(actor, case, confirm(&p), || Ok(()))
            .is_err());
    }
    for selected in [vec![], vec![0, 0], vec![0, 1]] {
        assert!(app
            .import_archive(
                "actor",
                CASE,
                Confirm {
                    selected,
                    ..confirm(&p)
                },
                || Ok(())
            )
            .is_err());
    }
    assert!(app
        .import_archive("actor", CASE, confirm(&p), || Err(err(
            "sync_account_changed"
        )))
        .is_err());
    app.release_archive("actor", CASE, &p.ticket).unwrap();
    assert!(app
        .import_archive("actor", CASE, confirm(&p), || Ok(()))
        .is_err());
    let p = preview(&app, &file).unwrap().unwrap();
    file.1.lock().unwrap().push(b' ');
    assert!(
        matches!(app.import_archive("actor",CASE,confirm(&p),||Ok(())),Err(e) if e.code=="chat_import_changed")
    );
    assert!(app
        .history()
        .unwrap()
        .list_for_owner("actor")
        .unwrap()
        .is_empty());
}
