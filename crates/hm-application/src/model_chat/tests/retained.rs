use super::{
    permissions::{ask, Reader},
    source_access::resume,
    *,
};
use crate::model_chat::agent::retained::{Address, Page, Record};
use sha2::{Digest, Sha256};
use std::sync::atomic::AtomicUsize;
pub(super) fn large_text() -> String {
    format!(
        "核验首句{}完整中段标记871{}不可截断末句✓",
        "试算🍐".repeat(950),
        "台账".repeat(1900)
    )
}
#[tokio::test]
async fn replay_of_long_tool_body_requires_original_scope_and_request() {
    let dir = tempfile::tempdir().unwrap();
    let driver = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
    let make = || {
        ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("log.db"))
    };
    let reader = Reader(AtomicUsize::new(0));
    let app = make();
    let start = ask(&app, CASE, "核对结果");
    let id = start.request_id.clone();
    driver.replies.lock().unwrap().extend([
        r#"{"tool":"parties","offset":120}"#.to_owned(),
        r#"{"tool":"parties","offset":0}"#.to_owned(),
    ]);
    let first = app
        .send_with_reader(start, &sink, Some(&reader))
        .await
        .unwrap();
    let second = make()
        .send_with_reader(resume(&app, CASE, &id, &first, &[0]), &sink, Some(&reader))
        .await
        .unwrap();
    assert_eq!(second.state, Finish::Waiting);
    let Some(Record::Text {
        ticket,
        characters,
        digest,
        bytes,
    }) = &second.steps[0].output
    else {
        panic!()
    };
    let raw = large_text();
    assert_eq!(*characters, raw.chars().count());
    assert_eq!(*bytes, raw.len());
    assert_eq!(digest, &format!("{:x}", Sha256::digest(raw.as_bytes())));
    let projected = driver.questions.lock().unwrap()[1].clone();
    assert!(
        projected.contains(ticket)
            && projected.contains("核验首句")
            && projected.contains("不可截断末句✓")
    );
    assert!(!projected.contains("完整中段标记871"));
    let access=serde_json::json!({"tool":"extension","name":"result.read","input":{"ticket":ticket,"offset":0,"find":"完整中段标记871"}}).to_string();
    driver
        .replies
        .lock()
        .unwrap()
        .extend([access.clone(), "核验已完成".into()]);
    let done = make()
        .send_with_reader(resume(&app, CASE, &id, &second, &[0]), &sink, Some(&reader))
        .await
        .unwrap();
    assert!(driver
        .questions
        .lock()
        .unwrap()
        .last()
        .unwrap()
        .contains("完整中段标记871"));
    let session = done.conversation_id.unwrap();
    let disk = make();
    let h = disk.history().unwrap();
    let files = hm_core::Store::open(&dir.path().join("files.db")).unwrap();
    let addr = |offset| Address {
        session: session.clone(),
        turn: 0,
        step: 0,
        offset,
        digest: digest.clone(),
    };
    let mut index = 0;
    let mut joined = String::new();
    while index < *characters {
        let Page::Text { offset, end, text } =
            h.result_page("actor", CASE, addr(index), &files).unwrap()
        else {
            panic!()
        };
        assert_eq!(offset, index);
        assert!(end > index);
        index = end;
        joined.push_str(&text);
    }
    assert_eq!(joined.as_bytes(), raw.as_bytes());
    assert!(h.result_page("other", CASE, addr(0), &files).is_err());
    assert!(h
        .result_page("actor", &Uuid::nil().to_string(), addr(0), &files)
        .is_err());
    assert!(h
        .result_page("actor", CASE, addr(*characters), &files)
        .is_err());
    assert!(h
        .result_page(
            "actor",
            CASE,
            Address {
                digest: "different".into(),
                ..addr(0)
            },
            &files
        )
        .is_err());
    driver
        .replies
        .lock()
        .unwrap()
        .extend([access, "缺少依据".into()]);
    let later = disk
        .send_with_reader(ask(&disk, CASE, "新会话"), &sink, Some(&reader))
        .await
        .unwrap();
    assert_eq!(later.steps[0].label, "结果不可用");
    assert!(!driver
        .questions
        .lock()
        .unwrap()
        .last()
        .unwrap()
        .contains("完整中段标记871"));
    h.open()
        .unwrap()
        .execute("UPDATE tool_results SET body='changed'", [])
        .unwrap();
    assert!(h.result_page("actor", CASE, addr(0), &files).is_err());
}
#[tokio::test]
async fn approved_image_uses_only_the_pinned_original_and_can_page_bytes() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let dir = tempfile::tempdir().unwrap();
    let mut store = hm_core::Store::open(&dir.path().join("files.db")).unwrap();
    store.seed_example(CASE).unwrap();
    let target = hm_core::MaterialTarget {
        case_id: CASE.into(),
        parent_id: None,
        record_id: None,
        proceeding_id: None,
        stage_id: None,
    };
    let mut data = b"\x89PNG\r\n\x1a\n".to_vec();
    data.extend(vec![0u8; 535000]);
    data.extend(b"image-tail-not-in-prompt");
    let file = store
        .import_reader(&target, "核验图片.png", &mut data.as_slice())
        .unwrap();
    let path = store.material_path(&file).unwrap();
    let workspace = crate::workspace::WorkspaceCell::new(store, || {});
    let driver = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
    driver.replies.lock().unwrap().extend([
        r#"{"tool":"materials","query":"核验图片"}"#.into(),
        r#"{"tool":"read","material":"M1"}"#.into(),
        "仅定位原件".into(),
    ]);
    let make = || {
        ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("log.db"))
    };
    let app = make();
    let mut initial = ask(&app, CASE, "定位本案图片");
    initial.case_agent = true;
    let reply = app
        .send_with_reader(initial, &sink, Some(&workspace))
        .await
        .unwrap();
    assert!(!driver
        .questions
        .lock()
        .unwrap()
        .join("")
        .contains("image-tail-not-in-prompt"));
    let Some(Record::Image { file: pin }) = &reply.steps[1].output else {
        panic!()
    };
    assert_eq!(pin.id, file);
    let address = |offset| Address {
        session: reply.conversation_id.clone().unwrap(),
        turn: 0,
        step: 1,
        offset,
        digest: pin.digest.clone(),
    };
    let disk = make();
    let h = disk.history().unwrap();
    let mut result = vec![];
    for _ in 0..2 {
        let Page::Image {
            offset,
            end,
            content,
        } = h
            .result_page("actor", CASE, address(result.len()), &workspace)
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(offset, result.len());
        result.extend(STANDARD.decode(content).unwrap());
        assert_eq!(end, result.len());
    }
    assert_eq!(result, data);
    std::fs::write(path, b"\x89PNG\r\n\x1a\nchanged").unwrap();
    assert!(h
        .result_page("actor", CASE, address(0), &workspace)
        .is_err());
}
