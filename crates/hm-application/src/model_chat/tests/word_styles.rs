use super::*;
use crate::model_chat::documents::WordSelection;
use std::io::{Cursor, Read, Write};

fn mixed_word() -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let doc = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>金额为</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>18</w:t></w:r><w:r><w:t>万元</w:t></w:r></w:p><w:p><w:r><w:t>收到</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>货款</w:t></w:r></w:p><w:p><w:r><w:t>末段附记。</w:t></w:r></w:p></w:body></w:document>"#;
    for (name, data) in [
        (
            "[Content_Types].xml",
            r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#,
        ),
        ("word/document.xml", doc),
    ] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(data.as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

#[tokio::test]
async fn reviewed_style_is_pinned_to_the_exact_changes_across_restart() {
    for selection in [&[0usize][..], &[1][..], &[0, 1][..]] {
        let temp = tempfile::tempdir().unwrap();
        let mut store = hm_core::Store::open(&temp.path().join("case.db")).unwrap();
        store.seed_example(CASE).unwrap();
        let target = hm_core::MaterialTarget {
            case_id: CASE.into(),
            proceeding_id: None,
            parent_id: None,
            stage_id: None,
            record_id: None,
        };
        let original = mixed_word();
        let material = store
            .import_reader(&target, "核对.docx", &mut &original[..])
            .unwrap();
        let workspace = crate::workspace::WorkspaceCell::new(store, || {});
        let history = temp.path().join("history.db");
        let chat = ModelChat::new([
            Arc::new(Fake::new("review-test", HistoryMode::Messages)) as Arc<dyn ModelDriver>
        ])
        .with_history(history.clone());
        let mut request = req("review-test", None, "调整混排");
        request.edit_material = Some(material.clone());
        request.display = Some(history::DisplayQuestion {
            question: "调整混排".into(),
            refs: vec!["核对.docx".into()],
        });
        let result = chat
            .send_with_reader(request, &sink, Some(&workspace))
            .await
            .unwrap();
        let session = result.conversation_id.unwrap();
        let proposal = result.steps.iter().find_map(|s| s.edit.as_ref()).unwrap();
        assert_eq!(proposal.mixed, [1]);
        let restarted = ModelChat::default().with_history(history);
        let store = workspace.lock().unwrap();
        let apply = |confirmed: &[usize]| {
            restarted.commit_word_selection(
                &store,
                CASE,
                &session,
                0,
                WordSelection {
                    selected: selection,
                    author: None,
                    confirmed_mixed: confirmed,
                },
            )
        };
        let requires = selection.contains(&1);
        if requires {
            assert!(matches!(apply(&[]),Err(e) if e.code=="word_edit_confirm_style"));
        }
        assert!(matches!(apply(&[0]),Err(e) if e.code=="word_edit_confirm_style"));
        assert_eq!(store.case_word_bytes(CASE, &material).unwrap(), original);
        let confirmed: &[usize] = if requires { &[1] } else { &[] };
        assert_eq!(apply(confirmed).unwrap(), material);
        let bytes = store.case_word_bytes(CASE, &material).unwrap();
        let mut zip = zip::ZipArchive::new(Cursor::new(&bytes)).unwrap();
        let mut text = String::new();
        zip.by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut text)
            .unwrap();
        assert!(text.contains(if selection.contains(&0) {
            "<w:b/></w:rPr><w:t>15</w:t>"
        } else {
            "<w:b/></w:rPr><w:t>18</w:t>"
        }));
        assert_eq!(text.contains("核对金额与凭证"), requires);
        assert!(text.contains("末段附记。"));
        assert_eq!(apply(confirmed).unwrap(), material);
        assert_eq!(store.case_word_bytes(CASE, &material).unwrap(), bytes);
    }
}
