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

#[test]
fn comment_review_preserves_the_original_material_and_rejects_stale_or_ambiguous_edits() {
    use hm_core::word_comments::WordComment;
    use sha2::{Digest, Sha256};
    use std::io::{Cursor, Write};
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(&dir.path().join("workspace.sqlite3")).unwrap();
    let case = target(&mut db);
    let other = target(&mut db);
    let mut out = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in [
        (
            "[Content_Types].xml",
            r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#,
        ),
        (
            "word/document.xml",
            r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr/><w:r><w:t>共同、签收日期</w:t></w:r></w:p><w:p><w:r><w:t>共同、合同付款</w:t></w:r></w:p></w:body></w:document>"#,
        ),
        ("word/styles.xml", "unchanged"),
    ] {
        out.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        out.write_all(data.as_bytes()).unwrap();
    }
    let original = out.finish().unwrap().into_inner();
    let digest = format!("{:x}", Sha256::digest(&original));
    let id = db
        .import_reader(&case, "原件.docx", &mut Cursor::new(&original))
        .unwrap();
    let path = db.material_path(&id).unwrap();
    let note = |quote: &str| WordComment {
        quote: quote.into(),
        comment: "核实凭据 <时间> & 日期".into(),
    };
    assert!(db
        .annotate_case_word(&other.case_id, &id, &digest, &[note("签收日期")])
        .is_err());
    assert!(db
        .annotate_case_word(
            &case.case_id,
            &id,
            &digest,
            &[note("签收日期"), note("共同")]
        )
        .is_err());
    assert_eq!(db.material_path(&id).unwrap(), path);
    db.annotate_case_word(&case.case_id, &id, &digest, &[note("签收日期")])
        .unwrap();
    let first = std::fs::read(db.material_path(&id).unwrap()).unwrap();
    assert!(db
        .annotate_case_word(&case.case_id, &id, &digest, &[note("合同付款")])
        .is_err());
    for invalid in ["   ", "名字\n换行", &"字".repeat(81)] {
        assert!(db.set_setting("word_comment_author", invalid).is_err());
    }
    db.set_setting("word_comment_author", "  审阅 <陈> & \"吴\"  ")
        .unwrap();
    db.annotate_case_word(
        &case.case_id,
        &id,
        &format!("{:x}", Sha256::digest(&first)),
        &[note("合同付款")],
    )
    .unwrap();
    let final_bytes = std::fs::read(db.material_path(&id).unwrap()).unwrap();
    let notes = hm_core::word_comments::read_comments(&final_bytes).unwrap();
    assert_eq!(
        notes[0].author,
        hm_core::word_comments::DEFAULT_COMMENT_AUTHOR
    );
    assert_eq!(notes[1].author, "审阅 <陈> & \"吴\"");
    let mut zip = zip::ZipArchive::new(Cursor::new(final_bytes)).unwrap();
    use std::io::Read;
    let mut comments = String::new();
    zip.by_name("word/comments.xml")
        .unwrap()
        .read_to_string(&mut comments)
        .unwrap();
    let xml = roxmltree::Document::parse(&comments).unwrap();
    assert_eq!(
        xml.descendants()
            .filter(|n| n.tag_name().name() == "comment")
            .count(),
        2
    );
    assert_eq!(std::fs::read(&path).unwrap(), original);
    assert_eq!(db.material(&id).unwrap().name, "原件.docx");
}

#[test]
fn replace_word_spans_preserves_existing_comments_and_rejects_overlapping_edits() {
    use hm_core::word_comments::{apply, replace_text, Replacement, WordComment};
    use std::io::{Cursor, Read, Write};
    let main = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>甲方收到</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>货款后付款</w:t></w:r></w:p><w:p><w:r><w:t>另须付款</w:t></w:r></w:p></w:body></w:document>"#;
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in [
        ("word/document.xml", main),
        (
            "[Content_Types].xml",
            r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#,
        ),
    ] {
        writer
            .start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        writer.write_all(data.as_bytes()).unwrap();
    }
    let original = writer.finish().unwrap().into_inner();
    let reviewed = apply(
        &original,
        &[WordComment {
            quote: "甲方收到".into(),
            comment: "核对收款日期".into(),
        }],
    )
    .unwrap();
    let change = |before: &str, after: &str| Replacement {
        before: before.into(),
        after: after.into(),
    };
    assert!(replace_text(&reviewed, &[change("付款", "交付")]).is_err());
    assert!(replace_text(
        &reviewed,
        &[change("收到货款", "核对"), change("货款", "费用")]
    )
    .is_err());
    let changed = replace_text(
        &reviewed,
        &[change("收到货款", "核对金额 & 凭证"), change("另须", "")],
    )
    .unwrap();
    let read = |bytes: &[u8], name: &str| {
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut text = String::new();
        zip.by_name(name)
            .unwrap()
            .read_to_string(&mut text)
            .unwrap();
        text
    };
    assert_eq!(
        read(&reviewed, "word/comments.xml"),
        read(&changed, "word/comments.xml")
    );
    let rendered = read(&changed, "word/document.xml");
    assert!(
        rendered.contains("核对金额 &amp; 凭证")
            && rendered.contains("<w:b/>")
            && rendered.contains("commentRangeStart")
    );
    assert!(!rendered.contains("另须") && !rendered.contains("货款"));
}
