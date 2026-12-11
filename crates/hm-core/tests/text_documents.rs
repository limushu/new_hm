use hm_core::*;
use uuid::Uuid;

fn target(store: &mut Store) -> MaterialTarget {
    let item = store
        .create_case(CreateCase {
            id: Uuid::new_v4().to_string(),
            title: "Document test".into(),
            case_type: "other".into(),
            status_id: "in_progress".into(),
            tags: None,
        })
        .unwrap();
    MaterialTarget {
        case_id: item.id,
        proceeding_id: None,
        stage_id: None,
        parent_id: None,
        record_id: None,
    }
}

#[test]
fn text_documents_round_trip_reopen_and_preserve_duplicate_originals() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("workspace.sqlite3");
    let mut store = Store::open(&path).unwrap();
    let target = target(&mut store);
    let first = store
        .create_text_document(
            target.clone(),
            "meeting.md",
            "# Notes\n<script>literal text</script>\n中文内容",
        )
        .unwrap();
    let second = store
        .create_text_document(target, "meeting.md", "Second copy")
        .unwrap();
    assert_ne!(first, second);
    assert_ne!(
        store.material(&first).unwrap().name,
        store.material(&second).unwrap().name
    );
    drop(store);
    let store = Store::open(&path).unwrap();
    assert_eq!(
        store.read_text_document(&first).unwrap(),
        "# Notes\n<script>literal text</script>\n中文内容"
    );
    assert_eq!(store.read_text_document(&second).unwrap(), "Second copy");
}

#[test]
fn text_documents_reject_invalid_payloads_and_foreign_targets_without_archiving() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(&dir.path().join("workspace.sqlite3")).unwrap();
    let target = target(&mut store);
    for (name, body) in [
        ("bad.html", "body"),
        ("empty.md", "  "),
        ("../outside.md", "body"),
    ] {
        assert!(store
            .create_text_document(target.clone(), name, body)
            .is_err());
    }
    assert!(store
        .create_text_document(target.clone(), "huge.md", &"a".repeat(2 * 1024 * 1024 + 1))
        .is_err());
    let mut wrong = target.clone();
    wrong.case_id = Uuid::new_v4().to_string();
    assert!(store
        .create_text_document(wrong, "missing.md", "body")
        .is_err());
    assert!(store.workspace().unwrap().materials.is_empty());
    assert!(!dir.path().join("outside.md").exists());
    let invalid = store
        .import_reader(
            &target,
            "invalid.txt",
            &mut std::io::Cursor::new([0xff, 0xfe]),
        )
        .unwrap();
    assert!(store.read_text_document(&invalid).is_err());
    let oversized = store
        .import_reader(
            &target,
            "oversized.txt",
            &mut std::io::Cursor::new(vec![b'x'; 2 * 1024 * 1024 + 1]),
        )
        .unwrap();
    assert!(store.read_text_document(&oversized).is_err());
}

#[test]
fn research_word_body_is_case_scoped_and_ignores_external_content() {
    use std::io::{Cursor, Write};
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(&dir.path().join("workspace.sqlite3")).unwrap();
    let a = target(&mut store);
    let other = target(&mut store);
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file(
        "word/document.xml",
        zip::write::SimpleFileOptions::default(),
    )
    .unwrap();
    zip.write_all(br#"<w:document xmlns:w="test"><w:body><w:p><w:r><w:t>one &amp; two</w:t></w:r><w:r><w:t> pieces</w:t></w:r></w:p><w:p><w:t>next</w:t></w:p></w:body></w:document>"#).unwrap();
    zip.start_file(
        "word/comments.xml",
        zip::write::SimpleFileOptions::default(),
    )
    .unwrap();
    zip.write_all(b"excluded comment").unwrap();
    let file = zip.finish().unwrap().into_inner();
    let id = store
        .import_reader(&a, "client.docx", &mut Cursor::new(file))
        .unwrap();
    let (name, mime, bytes) = store.read_case_attachment(&a.case_id, &id).unwrap();
    assert_eq!(name, "client.docx");
    assert_eq!(mime, "text/plain");
    assert_eq!(
        std::str::from_utf8(&bytes).unwrap(),
        "one & two pieces\nnext\n"
    );
    assert!(store.read_case_attachment(&other.case_id, &id).is_err());
    let invalid = store
        .import_reader(&a, "invalid.pdf", &mut Cursor::new(b"not a PDF"))
        .unwrap();
    assert!(store.read_case_attachment(&a.case_id, &invalid).is_err());
}
