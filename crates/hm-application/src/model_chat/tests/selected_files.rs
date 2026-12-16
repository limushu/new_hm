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
            let contents = format!("不应外发的开头{}末尾验收第六条款", "梧桐🙂".repeat(12500));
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
