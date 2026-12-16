use super::{
    goal::scripted,
    permissions::{ask, Reader},
    source_access::resume,
    *,
};
use crate::model_chat::resources::{Intent, Request, ResourceDriver, ResultView, Selection};
use crate::model_chat::sources::{Hit, Results};
use crate::workspace::WorkspaceCell;
use serde_json::json;
use std::sync::atomic::AtomicUsize;

const ORIGINAL: &[u8] = include_bytes!("../../../../../tests/native/fixtures/sample-report.docx");
struct Local;
impl ResourceDriver for Local {
    fn location(&self, q: &str) -> Option<String> {
        q.contains("指定目录").then(|| "private".into())
    }
    fn enumerate(&self, path: Option<&str>, _: &AtomicBool) -> DriverResult<Option<Results>> {
        assert_eq!(path, Some("private"));
        Ok(Some(Results {
            local_scope: None,
            incomplete: false,
            skipped: 0,
            hits: ["核对模板.docx", "秘密资料.txt", "重复底本.docx"]
                .iter()
                .enumerate()
                .map(|(i, title)| Hit {
                    title: title.to_string(),
                    version: "1".into(),
                    locator: json!(i),
                    readable: true,
                })
                .collect(),
        }))
    }
    fn origin(&self, _: &Hit) -> String {
        "Z:/私有路径/不可发送".into()
    }
    fn original(&self, hit: &Hit) -> DriverResult<Vec<u8>> {
        Ok(if hit.locator == 1 {
            "另一份隐私正文".as_bytes().to_vec()
        } else {
            ORIGINAL.to_vec()
        })
    }
}

const COLLECT: &str = r#"{"tool":"extension","name":"resource.collect","input":{}}"#;
const AUTHOR: &str = r#"{"tool":"extension","name":"skill.draft","input":{"name":"核对函起草","description":"按核对底本起草","instructions":"核对本案当事人，查明资料来源，最后提出适配修改","dependencies":["resource.read","case.parties","resource.compose"]}}"#;
const READ: &str = r#"{"tool":"extension","name":"resource.read","input":{"query":""}}"#;
const NAME: &str = "核对函初稿.docx";
fn proposal(reference: &str, before: &str) -> String {
    json!({"tool":"extension","name":"resource.compose","input":{"reference":reference,"name":NAME,
        "changes":[{"before":before,"after":"本案当事人核对用机密标记392，末段核实完毕。"}]}})
    .to_string()
}
fn card(r: &Reply) -> &PermissionView {
    r.interaction.as_ref().unwrap().permission.as_ref().unwrap()
}

#[tokio::test]
async fn collect_and_write_a_method_then_reopen_and_generate_from_approved_facts_and_docx() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let dir = tempfile::tempdir().unwrap();
        let model = scripted(mode, &[COLLECT, AUTHOR, READ]);
        let make = || {
            ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
                .with_history(dir.path().join("history.db"))
                .with_resources(Local)
        };
        let app = make();
        let mut initial = ask(
            &app,
            CASE,
            "从指定目录找底本，去重后建立核对资料库并起草技能",
        );
        initial.auto_local = true;
        let request = initial.request_id.clone();
        let first = app
            .send_with_reader(initial, &sink, Some(&Reader(AtomicUsize::new(0))))
            .await
            .unwrap();
        assert_eq!(first.state, Finish::Complete, "{}", first.answer);
        let session = first
            .steps
            .iter()
            .find_map(|s| match &s.resource {
                Some(Intent::Collect { session, .. }) => session.clone(),
                _ => None,
            })
            .unwrap();
        let draft = first.steps.iter().find_map(|s| s.skill.clone()).unwrap();
        let call = |r| app.resources("actor", CASE, r, || Ok(()));
        let ResultView::List {
            rows, duplicates, ..
        } = call(Request::List {
            session: session.clone(),
        })
        .unwrap()
        else {
            panic!()
        };
        assert_eq!((duplicates, rows.len()), (1, 2));
        let save = |name: &str| {
            call(Request::Save {
                title: name.into(),
                library: None,
                draft: Some(Box::new(draft.clone())),
                session: session.clone(),
                request: Some(request.clone()),
                keys: rows
                    .iter()
                    .map(|r| json!(r)["key"].as_str().unwrap().to_string())
                    .collect(),
                personal: false,
            })
        };
        let ResultView::Saved {
            skill: Some(skill),
            base: library,
            added: 2,
            ..
        } = save("案头核对").unwrap()
        else {
            panic!()
        };
        assert!(matches!(
            save("案头核对").unwrap(),
            ResultView::Saved { added: 0, .. }
        ));
        assert!(save("篡改").is_err());
        drop(app);
        let app = make();
        let reader = Reader(AtomicUsize::new(0));
        let mut input = ask(&app, CASE, "查看关联底本，按本案已核实的事实起草核对函");
        input.skill = Some(skill.clone());
        let id = input.request_id.clone();
        let prompt = app
            .send_with_reader(input, &sink, Some(&reader))
            .await
            .unwrap();
        assert_ne!(first.conversation_id, prompt.conversation_id);
        assert_eq!(card(&prompt).capability, "resource.read");
        assert!(card(&prompt).target.contains("所选技能"));
        let preview = app
            .send_with_reader(resume(&app, CASE, &id, &prompt, &[0]), &sink, Some(&reader))
            .await
            .unwrap();
        let clips = &card(&preview).preview;
        assert_eq!(clips.len(), 2);
        let n = clips
            .iter()
            .position(|s| s.contains("Sample for local archive test."))
            .unwrap();
        let reference = clips[n].split(" · ").next().unwrap();
        let withheld = clips[1 - n].split(" · ").next().unwrap();
        let before = "Sample for local archive test.";
        assert!(model
            .questions
            .lock()
            .unwrap()
            .iter()
            .all(|q| !q.contains(before) && !q.contains("秘密资料.txt")));
        model.replies.lock().unwrap().extend([
            proposal(withheld, "另一份隐私正文"),
            r#"{"tool":"parties","offset":0}"#.to_string(),
            proposal(reference, "未授权的原文"),
            proposal(reference, before),
        ]);
        drop(app);
        let app = make();
        let facts = app
            .send_with_reader(
                resume(&app, CASE, &id, &preview, &[n + 1]),
                &sink,
                Some(&reader),
            )
            .await
            .unwrap();
        assert!(facts.steps.iter().all(|s| s.composition.is_none()));
        assert_eq!(card(&facts).capability, "case.parties");
        let done = app
            .send_with_reader(resume(&app, CASE, &id, &facts, &[0]), &sink, Some(&reader))
            .await
            .unwrap();
        assert_eq!(done.state, Finish::Complete);
        assert_eq!(reader.0.load(Ordering::SeqCst), 1);
        let plan = done
            .steps
            .iter()
            .find_map(|s| s.composition.as_ref())
            .expect("no proposal");
        assert_eq!(plan.base, skill);
        assert_eq!(plan.changes[0].before, before);
        let questions = model.questions.lock().unwrap();
        assert!(questions.iter().any(|s| s.contains(before)));
        assert!(questions.iter().any(|s| s.contains("核对用机密标记392")));
        assert!(questions.iter().all(|s| !s.contains("另一份隐私正文")
            && !s.contains("私有路径")
            && !s.contains("秘密资料.txt")));
        drop(questions);
        drop(app);
        let app = make();
        let review = || Request::Review {
            request: id.clone(),
        };
        assert!(app.resources("other", CASE, review(), || Ok(())).is_err());
        assert!(app
            .resources("actor", &Uuid::new_v4().to_string(), review(), || Ok(()))
            .is_err());
        let ResultView::Reviewed { digest, text, .. } =
            app.resources("actor", CASE, review(), || Ok(())).unwrap()
        else {
            panic!()
        };
        assert!(text.trim().ends_with("末段核实完毕。"));
        let mut store = hm_core::Store::open(&dir.path().join("case.db")).unwrap();
        store.seed_example(CASE).unwrap();
        let work = WorkspaceCell::new(store, || {});
        let write = |d: &str, name: &str, request: &str| {
            app.create_from_resource(
                &work,
                "actor",
                CASE,
                &Selection {
                    base: plan.base.clone(),
                    key: plan.key.clone(),
                    review: Some(d.into()),
                },
                request,
                name,
            )
        };
        assert!(write("fake", NAME, &id).is_err());
        assert!(write(&digest, "替换.docx", &id).is_err());
        assert!(write(&digest, NAME, &request).is_err());
        let saved = write(&digest, NAME, &id).unwrap();
        assert_eq!(saved, write(&digest, NAME, &id).unwrap());
        let bytes = std::fs::read(work.lock().unwrap().material_path(&saved).unwrap()).unwrap();
        assert_ne!(bytes, ORIGINAL);
        assert_eq!(hm_core::Store::word_review_text(&bytes).unwrap(), text);
        let db = app.history().unwrap().open().unwrap();
        let raw: Vec<u8> = db
            .query_row(
                "SELECT content FROM assistant_skill_assets WHERE resource_id=?",
                [&plan.key],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(raw, ORIGINAL);
        app.resources(
            "actor",
            CASE,
            Request::Activate {
                base: library,
                key: plan.key.clone(),
                enabled: false,
            },
            || Ok(()),
        )
        .unwrap();
        assert!(write(&digest, NAME, &id).is_err());
        assert!(app.resources("actor", CASE, review(), || Ok(())).is_err());
    }
}
