use super::super::attachments::Reference;
use super::*;
use crate::workspace::WorkspaceCell;
use hm_core::{MaterialTarget, Store};

fn sample(path: &std::path::Path, name: &str, bytes: &[u8]) -> (Store, String) {
    let mut store = Store::open(&path.join("case.db")).unwrap();
    store.seed_example(CASE).unwrap();
    let target = MaterialTarget {
        case_id: CASE.into(),
        proceeding_id: None,
        stage_id: None,
        record_id: None,
        parent_id: None,
    };
    let id = store.import_reader(&target, name, &mut &bytes[..]).unwrap();
    (store, id)
}

#[tokio::test]
async fn pinned_material_is_read_only_after_approval_and_stays_bound_across_restart() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        for choice in 0..3 {
            let directory = tempfile::tempdir().unwrap();
            let root = directory.path();
            let contents = format!(
                "不应外发的开头{}。买方未完成末尾验收第六条款。",
                "梧桐🙂".repeat(12500)
            );
            let (store, id) = sample(root, "待查附件.txt", contents.as_bytes());
            let path = store.material_path(&id).unwrap();
            let model = Arc::new(Fake::new("policy-test", mode));
            let runtime = || {
                ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
                    .with_history(root.join("history.db"))
            };
            let app = runtime();
            assert!(app
                .prepare_reference(&store, &Uuid::new_v4().to_string(), &id, "policy-test")
                .is_err());
            let Reference::Local { file, characters } = app
                .prepare_reference(&store, CASE, &id, "policy-test")
                .unwrap()
            else {
                panic!("wrong mode")
            };
            assert_eq!(characters, contents.chars().count());
            let reader = WorkspaceCell::new(store, || {});
            let mut input = permissions::ask(&app, CASE, "查文末原句");
            input.local_files = vec![file.clone()];
            let request = input.request_id.clone();
            let first = app
                .send_with_reader(input, &sink, Some(&reader))
                .await
                .unwrap();
            assert_eq!(first.state, Finish::Waiting);
            let card = first.interaction.unwrap();
            assert_eq!(card.permission.as_ref().unwrap().capability, "case.find");
            let restart = runtime();
            let mut resume = permissions::ask(&restart, CASE, "获取原答复");
            resume.collect_request_id = Some(request);
            resume.conversation_id = first.conversation_id;
            if choice == 2 {
                std::fs::write(&path, "末尾验收换过的内容").unwrap();
            }
            resume.decision = Some(Decision {
                answer: None,
                id: card.id,
                selected: vec![usize::from(choice == 1)],
            });
            assert!(restart.prepare_interactive(&mut resume).unwrap());
            let reply = restart
                .send_with_reader(resume, &sink, Some(&reader))
                .await
                .unwrap();
            assert_eq!(reply.state, Finish::Complete);
            let questions = model.questions.lock().unwrap();
            assert_eq!(questions.len(), 2);
            assert!(questions[0].contains("待查附件.txt") && questions[0].contains("M1"));
            assert!(!questions[0].contains("第六条款"));
            assert!(questions.iter().all(|q| !q.contains("不应外发的开头")
                && !q.contains("换过的内容")
                && !q.contains(root.to_str().unwrap())));
            assert_eq!(questions[1].contains("第六条款"), choice == 0);
            if choice == 0 {
                let source = reply.steps[0].source.as_ref().unwrap();
                assert_eq!(source.version, file.digest);
                assert_eq!(source.id, id);
                assert!(source.offset > 36000);
                let session = reply.conversation_id.as_deref().unwrap();
                assert!(restart.session("other", session).is_err());
                let access = restart.session("actor", session).unwrap();
                let mut store = reader.lock().unwrap();
                let found = access.locate_source(&*store, CASE, 0, 0).unwrap();
                assert_eq!(found.quote, "买方未完成末尾验收第六条款。");
                let transcript = restart.archive_transcript(&store, CASE, session).unwrap();
                assert!(store
                    .read_text_document(&transcript)
                    .unwrap()
                    .contains("> 买方未完成末尾验收第六条款。"));
                assert_eq!(found.before.chars().count(), 360);
                assert_eq!(found.offset, source.offset);
                assert!(!found.text_only);
                assert!(access.locate_source(&*store, CASE, 1, 0).is_err());
                assert!(access.locate_source(&*store, CASE, 0, 1).is_err());
                assert!(access
                    .locate_source(&*store, &Uuid::new_v4().to_string(), 0, 0)
                    .is_err());
                store.trash_item("material", &id).unwrap();
                assert!(access.locate_source(&*store, CASE, 0, 0).is_err());
                store.restore_item("material", &id).unwrap();
                assert!(access.locate_source(&*store, CASE, 0, 0).is_ok());
                std::fs::write(&path, contents.replace("开头", "改动")).unwrap();
                assert!(access.locate_source(&*store, CASE, 0, 0).is_err());
                std::fs::write(&path, &contents).unwrap();
            } else {
                assert!(reply.steps.iter().all(|s| s.source.is_none()));
            }
            if choice != 2 {
                assert_eq!(std::fs::read(&path).unwrap(), contents.as_bytes());
            }
        }
    }
}

#[test]
fn large_text_is_not_a_model_upload_or_a_head_excerpt() {
    let dir = tempfile::tempdir().unwrap();
    let content = format!("{}最后一行", "a".repeat(context::ATTACHMENT_BYTES + 1));
    let (store, id) = sample(dir.path(), "超出单次传输.txt", content.as_bytes());
    let app = ModelChat::new([
        Arc::new(Fake::new("policy-test", HistoryMode::Messages)) as Arc<dyn ModelDriver>
    ]);
    let Reference::Local { file, characters } = app
        .prepare_reference(&store, CASE, &id, "policy-test")
        .unwrap()
    else {
        panic!("wrong mode")
    };
    assert_eq!(file.size, content.len());
    assert_eq!(characters, content.chars().count());
    let reader = WorkspaceCell::new(store, || {});
    let result = agent::CaseReader::observe(
        &reader,
        CASE,
        &agent::Tool::Find {
            material: "M1".into(),
            query: "最后一行".into(),
            offset: context::ATTACHMENT_BYTES,
        },
        &[agent::Material {
            id,
            name: file.name.clone(),
            pin: Some(file),
        }],
    )
    .unwrap();
    assert!(result.text.contains("最后一行"));
    assert!(result.text.len() < 2000);
}

#[test]
fn old_receipts_require_both_body_hash_and_exact_position() {
    use sha2::{Digest, Sha256};
    let dir = tempfile::tempdir().unwrap();
    let head = "同一句\r\n🙂\r末尾";
    let text = format!("{head}同一句\n");
    let (store, id) = sample(dir.path(), "说明.txt", text.as_bytes());
    let mut source = agent::Source {
        page: None,
        origin: None,
        id,
        name: "说明.txt".into(),
        offset: head.chars().count(),
        quote: "同一句".into(),
        version: format!("{:x}", Sha256::digest(text.as_bytes()))[..12].into(),
    };
    let locate = |s: &agent::Source| super::super::attachments::locate(&store, CASE, s);
    let found = locate(&source).unwrap();
    assert!(found.text_only);
    assert_eq!(found.line, 3);
    assert_eq!(found.before, head);
    assert_eq!(found.after, "\n");
    source.offset -= 1;
    assert!(locate(&source).is_err());
    source.offset += 1;
    source.origin = Some("external".into());
    assert!(locate(&source).is_err());
    source.origin = None;
    source.version.clear();
    assert!(locate(&source).is_err());
}

#[test]
fn oversized_word_with_media_keeps_the_original_and_finds_the_last_paragraph() {
    use sha2::{Digest, Sha256};
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};
    let dir = tempfile::tempdir().unwrap();
    let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    archive.start_file("[Content_Types].xml", stored).unwrap();
    archive.write_all(br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="bin" ContentType="application/octet-stream"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#).unwrap();
    archive
        .start_file("word/media/embedded.bin", stored)
        .unwrap();
    for _ in 0..17 {
        archive.write_all(&vec![0u8; 1024 * 1024]).unwrap();
    }
    archive.start_file("word/document.xml", stored).unwrap();
    let intro = "摘要🙂".repeat(3000);
    write!(archive, r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{intro}</w:t></w:r></w:p><w:p><w:r><w:t>末页签章</w:t></w:r></w:p></w:body></w:document>"#).unwrap();
    let original = archive.finish().unwrap().into_inner();
    let (store, id) = sample(dir.path(), "案卷.docx", &original);
    let app = ModelChat::new([
        Arc::new(Fake::new("policy-test", HistoryMode::Messages)) as Arc<dyn ModelDriver>
    ]);
    let Reference::Local { file, characters } = app
        .prepare_reference(&store, CASE, &id, "policy-test")
        .unwrap()
    else {
        panic!("expected reference")
    };
    assert_eq!(file.digest, format!("{:x}", Sha256::digest(&original)));
    assert_eq!(file.size, original.len());
    assert!(characters >= intro.chars().count() + 4);
    let reader = WorkspaceCell::new(store, || {});
    let hit = agent::CaseReader::observe(
        &reader,
        CASE,
        &agent::Tool::Find {
            material: "M1".into(),
            query: "末页签章".into(),
            offset: 0,
        },
        &[agent::Material {
            id,
            name: file.name.clone(),
            pin: Some(file),
        }],
    )
    .unwrap();
    assert!(hit.text.contains("末页签章"));
    assert!(hit.text.len() < 2000);
}

pub(in crate::model_chat) fn pdf_pages(contents: &[&str], padding: usize) -> Vec<u8> {
    use lopdf::{dictionary, Document, Object, Stream};
    let mut pdf = Document::with_version("1.7");
    let parent = pdf.new_object_id();
    let cmap = "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Unicode def\n/CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n1 beginbfrange\n<20> <7E> <0020>\nendbfrange\n2 beginbfchar\n<80> <7B7E>\n<81> <7AE0>\nendbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n";
    let map = pdf.add_object(Stream::new(dictionary! {}, cmap.as_bytes().to_vec()));
    let font = pdf.add_object(
        dictionary! {"Type"=>"Font", "Subtype"=>"Type1", "BaseFont"=>"Helvetica","ToUnicode"=>map},
    );
    let mut kids = Vec::new();
    for &content in contents {
        let stream = pdf.add_object(Stream::new(
            dictionary! {},
            format!("BT /F1 16 Tf 48 700 Td {content} ET\n").into_bytes(),
        ));
        let page=pdf.add_object(dictionary!{"Type"=>"Page","Parent"=>parent,"Contents"=>stream,
          "MediaBox"=>vec![0.into(),0.into(),612.into(),792.into()],"Resources"=>dictionary!{"Font"=>dictionary!{"F1"=>font}}});
        kids.push(Object::Reference(page));
    }
    pdf.objects.insert(
        parent,
        dictionary! {"Type"=>"Pages", "Count"=>kids.len() as i64, "Kids"=>kids}.into(),
    );
    let metadata = pdf.add_object(Stream::new(dictionary! {}, vec![b' '; padding]));
    let root = pdf.add_object(dictionary! {"Type"=>"Catalog","Pages"=>parent,"Metadata"=>metadata});
    pdf.trailer.set("Root", root);
    let mut bytes = Vec::new();
    pdf.save_to(&mut bytes).unwrap();
    bytes
}

#[test]
fn pdf_page_search_and_verification_preserve_positions_and_empty_pages() {
    use super::super::attachments;
    let dir = tempfile::tempdir().unwrap();
    let content = pdf_pages(&["(first same) Tj", "", "(same ) Tj <8081> Tj"], 0);
    let (store, id) = sample(dir.path(), "卷宗.PDF", &content);
    let app = ModelChat::new([
        Arc::new(Fake::new("policy-test", HistoryMode::Messages)) as Arc<dyn ModelDriver>
    ]);
    let Reference::Paged {
        file,
        pages,
        missing,
        ..
    } = app
        .prepare_reference(&store, CASE, &id, "policy-test")
        .unwrap()
    else {
        panic!("expected local page reference")
    };
    assert_eq!((pages, missing), (3, 1));
    let path = store.material_path(&id).unwrap();
    let known = [agent::Material {
        id,
        name: file.name.clone(),
        pin: Some(file),
    }];
    let reader = WorkspaceCell::new(store, || {});
    let observe = |tool| agent::CaseReader::observe(&reader, CASE, &tool, &known).unwrap();
    let page = |page, offset| {
        observe(agent::Tool::Page {
            material: "M1".into(),
            page,
            offset,
        })
    };
    for n in [0, 2, 4, usize::MAX] {
        assert!(page(n, 0).step.source.is_none());
    }
    assert!(page(3, usize::MAX).step.source.is_none());
    let last = page(3, 0);
    assert!(
        last.text.contains("签章")
            && last.text.contains("第 2 页未提取")
            && !last.text.contains("first"),
        "{}",
        last.text
    );
    let first = observe(agent::Tool::Read {
        material: "M1".into(),
        offset: 0,
    });
    assert!(!first.text.contains("签章"));
    let next = observe(agent::Tool::Find {
        material: "M1".into(),
        offset: 10,
        query: "same".into(),
    });
    let mut source = next.step.source.unwrap();
    assert_eq!(source.page, Some(3));
    let locate = |s: &agent::Source| attachments::locate(&reader, CASE, s);
    let location = locate(&source).unwrap();
    assert_eq!(location.page, Some(3));
    assert_eq!(location.line, 1);
    assert!(location.before.is_empty() && location.after.is_empty());
    assert!(attachments::locate(&reader, &Uuid::new_v4().to_string(), &source).is_err());
    source.page = Some(1);
    assert!(locate(&source).is_err());
    source.page = Some(3);
    assert_eq!(std::fs::read(&path).unwrap(), content);
    std::fs::write(
        path,
        pdf_pages(&["(first same) Tj", "", "(same ) Tj <8081> Tj"], 1),
    )
    .unwrap();
    assert!(locate(&source).is_err());
    assert!(page(3, 0).step.source.is_none());
}

#[test]
fn pdf_oversized_container_stays_local_and_unreadable_is_never_silent() {
    let app = ModelChat::new([
        Arc::new(Fake::new("policy-test", HistoryMode::Messages)) as Arc<dyn ModelDriver>
    ]);
    for (content, expected) in [
        (pdf_pages(&["", ""], 0), "agent_pdf_no_text"),
        (b"%PDF-1.7\ninvalid\n%%EOF".to_vec(), "agent_pdf_unreadable"),
        (
            pdf_pages(&["(end-proof) Tj"], context::ATTACHMENT_BYTES + 1),
            "",
        ),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let (store, id) = sample(dir.path(), "证据.pdf", &content);
        let result = app.prepare_reference(&store, CASE, &id, "policy-test");
        if expected.is_empty() {
            let Reference::Paged {
                file, characters, ..
            } = result.unwrap()
            else {
                panic!("expected page reference")
            };
            assert_eq!(characters, 9);
            assert_eq!(file.size, content.len());
            assert_eq!(
                std::fs::read(store.material_path(&id).unwrap()).unwrap(),
                content
            );
        } else {
            assert_eq!(result.err().unwrap().code, expected);
        }
    }
}
