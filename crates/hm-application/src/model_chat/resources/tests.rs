use super::*;
use crate::model_chat::skills::Action;

fn create_method(chat: &ModelChat, name: &str, personal: bool) -> Base {
    chat.history()
        .unwrap()
        .skills(
            "owner",
            CASE,
            Action::Save {
                base: None,
                draft: Box::new(method(name)),
                personal,
                enabled: true,
                source: None,
            },
        )
        .unwrap()
        .into_iter()
        .find(|s| s.draft.name == name)
        .unwrap()
        .base
}

#[test]
fn library_membership_is_shared_revisioned_and_never_transferred_between_cases() {
    let temp = tempfile::tempdir().unwrap();
    let chat = ModelChat::new([])
        .with_history(temp.path().join("history.db"))
        .with_resources(Fake(Arc::new(AtomicBool::new(false))));
    let resource = |req| chat.resources("owner", CASE, req, || Ok(()));
    let session = key();
    let ResultView::List { rows, .. } = resource(Request::Scan {
        session: session.clone(),
        location: Some("D:\\".into()),
    })
    .unwrap() else {
        panic!()
    };
    let save =
        |personal: bool, idx: usize, draft: Option<Box<crate::model_chat::skills::Draft>>| {
            resource(Request::Save {
                title: format!("资料{idx}"),
                personal,
                keys: vec![rows[idx].key.clone()],
                session: session.clone(),
                request: None,
                library: None,
                draft,
            })
        };
    let ResultView::Saved {
        base: library,
        skill: None,
        ..
    } = save(false, 0, None).unwrap()
    else {
        panic!()
    };
    let ResultView::Saved { base: personal, .. } = save(true, 1, None).unwrap() else {
        panic!()
    };
    assert!(save(false, 2, Some(Box::new(method("")))).is_err());
    let ResultView::Collections { rows } = resource(Request::Collections).unwrap() else {
        panic!()
    };
    assert_eq!(rows.len(), 2);
    assert!(chat
        .history()
        .unwrap()
        .user_skill_index("owner", CASE)
        .unwrap()
        .is_empty());
    let common = create_method(&chat, "校对", true);
    let case = create_method(&chat, "比对", false);
    let second = create_method(&chat, "核对", false);
    let bind = |skill: &Base, libraries: Vec<Base>| {
        resource(Request::Bind {
            skill: skill.clone(),
            libraries,
        })
    };
    assert!(bind(&common, vec![library.clone()]).is_err());
    assert!(bind(&case, vec![library.clone(), library.clone()]).is_err());
    let ResultView::Bound { base: a } =
        bind(&case, vec![library.clone(), personal.clone()]).unwrap()
    else {
        panic!()
    };
    let ResultView::Bound { base: b } = bind(&second, vec![library.clone()]).unwrap() else {
        panic!()
    };
    assert!(bind(&case, vec![]).is_err());
    let browse = |base: &Base| {
        let ResultView::Library { rows, .. } =
            resource(Request::Browse { base: base.clone() }).unwrap()
        else {
            panic!()
        };
        rows
    };
    let first = browse(&a);
    let shared = browse(&b);
    assert_eq!((first.len(), shared.len()), (2, 1));
    assert!(first.iter().any(|item| item.key == shared[0].key));
    let other = key();
    let ResultView::Collections { rows } = chat
        .resources("owner", &other, Request::Collections, || Ok(()))
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(rows.len(), 1);
    assert!(rows[0].skills.is_empty());
    assert!(chat
        .resources(
            "owner",
            &other,
            Request::Browse {
                base: library.clone()
            },
            || Ok(())
        )
        .is_err());
    assert!(chat
        .resources(
            "other",
            CASE,
            Request::Remove {
                base: library.clone()
            },
            || Ok(())
        )
        .is_err());
    chat.history()
        .unwrap()
        .skills("owner", CASE, Action::Delete { base: a })
        .unwrap();
    assert_eq!(browse(&library).len(), 1);
    resource(Request::Remove {
        base: library.clone(),
    })
    .unwrap();
    assert!(resource(Request::Browse { base: b.clone() }).is_err());
    let entries = chat
        .history()
        .unwrap()
        .skills("owner", CASE, Action::List)
        .unwrap();
    assert_eq!(entries.len(), 2);
    assert!(entries
        .iter()
        .any(|s| s.base.id == b.id && s.base.revision != b.revision && s.resources.is_none()));
    assert_eq!(browse(&personal).len(), 1);
}

#[test]
fn migration_preserves_original_bytes_keys_and_enabled_state_after_restart() {
    let temp = tempfile::tempdir().unwrap();
    let make = || {
        ModelChat::new([])
            .with_history(temp.path().join("history.db"))
            .with_resources(Fake(Arc::new(AtomicBool::new(false))))
    };
    let chat = make();
    let base = create_method(&chat, "旧版", false);
    let asset = key();
    let bytes = "封面\n旧版资料末段".as_bytes();
    {
        let db = chat.history().unwrap().open().unwrap();
        db.execute_batch("DROP TABLE assistant_skill_assets;
            DROP VIEW assistant_library_access;
            DROP TABLE assistant_skill_libraries;
            DROP TABLE assistant_libraries;
            CREATE TABLE assistant_skill_assets(id TEXT NOT NULL REFERENCES assistant_skills ON DELETE CASCADE,
            resource_id TEXT PRIMARY KEY,name TEXT NOT NULL,origin TEXT NOT NULL,category TEXT NOT NULL,
            digest TEXT NOT NULL,content BLOB NOT NULL,enabled INTEGER NOT NULL,UNIQUE(id,digest));").unwrap();
        db.execute(
            "INSERT INTO assistant_skill_assets VALUES(?,?,'底本.txt','来源','示例',?,?,0)",
            rusqlite::params![base.id, asset, hash(bytes), bytes],
        )
        .unwrap();
    }
    drop(chat);
    for _ in 0..2 {
        let chat = make();
        let ResultView::Collections { rows } = chat
            .resources("owner", CASE, Request::Collections, || Ok(()))
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].skills, vec![base.id.clone()]);
        assert_eq!(rows[0].title, "旧版");
        let ResultView::Library { rows, .. } = chat.browse("owner", CASE, &base, None).unwrap()
        else {
            panic!()
        };
        assert_eq!(rows[0].key, asset);
        assert!(!rows[0].enabled);
        assert_eq!(rows[0].origin, "来源");
        let db = chat.history().unwrap().open().unwrap();
        let actual: Vec<u8> = db
            .query_row(
                "SELECT content FROM assistant_skill_assets WHERE resource_id=?",
                [&asset],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(actual, bytes);
        assert_eq!(
            db.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
    }
}
use crate::workspace::WorkspaceCell;
use serde_json::json;
const CASE: &str = "11111111-1111-4111-8111-111111111111";
struct Fake(Arc<AtomicBool>);
impl ResourceDriver for Fake {
    fn location(&self, q: &str) -> Option<String> {
        q.contains("D 盘").then(|| "D:\\".into())
    }
    fn enumerate(&self, path: Option<&str>, _: &AtomicBool) -> DriverResult<Option<Results>> {
        assert_eq!(path, Some("D:\\"));
        Ok(Some(Results {
            local_scope: None,
            hits: ["空白模板.txt", "其他文件.md", "重复.txt", "待处理.wps"]
                .iter()
                .enumerate()
                .map(|(n, s)| Hit {
                    title: s.to_string(),
                    version: "v".into(),
                    readable: true,
                    locator: json!(n),
                })
                .collect(),
            skipped: 2,
            incomplete: false,
        }))
    }
    fn original(&self, hit: &Hit) -> DriverResult<Vec<u8>> {
        Ok(match hit.locator.as_u64().unwrap() {
            0 if self.0.load(Ordering::Relaxed) => "被替换",
            1 => "日期____末尾",
            3 => "暂不转换",
            _ => "原文末段",
        }
        .as_bytes()
        .to_vec())
    }
}
fn method(name: &str) -> crate::model_chat::skills::Draft {
    crate::model_chat::skills::Draft {
        name: name.into(),
        description: "核对证据".into(),
        manual_only: false,
        instructions: "比对法定代表人和签章，列明依据".into(),
        inputs: "案卷".into(),
        outcome: "冲突表".into(),
        dependencies: vec![],
    }
}
#[test]
fn one_method_many_immutable_resources_and_boundaries() {
    let temp = tempfile::tempdir().unwrap();
    let switched = Arc::new(AtomicBool::new(false));
    let make = || {
        ModelChat::new([])
            .with_history(temp.path().join("history.db"))
            .with_resources(Fake(switched.clone()))
    };
    let chat = make();
    let id = key();
    let use_it = |req| chat.resources("owner", CASE, req, || Ok(()));
    let ResultView::List {
        rows, duplicates, ..
    } = use_it(Request::Scan {
        session: id.clone(),
        location: Some("D:\\".into()),
    })
    .unwrap()
    else {
        panic!()
    };
    assert_eq!((duplicates, rows.len()), (1, 3));
    assert_eq!(rows.iter().filter(|r| r.recommended).count(), 2);
    let list = || Request::List {
        session: id.clone(),
    };
    assert!(chat.resources("other", CASE, list(), || Ok(())).is_err());
    assert!(chat.resources("owner", &key(), list(), || Ok(())).is_err());
    let save = |library: Option<Base>| Request::Save {
        title: "研究材料".into(),
        draft: library.is_none().then(|| Box::new(method("文书校对"))),
        library,
        request: None,
        session: id.clone(),
        keys: rows.iter().map(|r| r.key.clone()).collect(),
        personal: false,
    };
    switched.store(true, Ordering::Relaxed);
    assert!(use_it(save(None)).is_err());
    assert!(chat
        .history()
        .unwrap()
        .user_skill_index("owner", CASE)
        .unwrap()
        .is_empty());
    switched.store(false, Ordering::Relaxed);
    assert!(use_it(Request::Save {
        request: Some(key()),
        title: "资料".into(),
        library: None,
        draft: None,
        session: id.clone(),
        keys: vec![rows[0].key.clone()],
        personal: false
    })
    .is_err());
    let ResultView::Saved {
        base: library,
        skill: Some(base),
        added,
        ..
    } = use_it(save(None)).unwrap()
    else {
        panic!()
    };
    assert_eq!(added, 3);
    assert!(matches!(
        use_it(save(Some(library))).unwrap(),
        ResultView::Saved {
            added: 0,
            count: 3,
            ..
        }
    ));
    assert_eq!(
        chat.history()
            .unwrap()
            .user_skill_index("owner", CASE)
            .unwrap()
            .len(),
        1
    );
    assert!(chat
        .history()
        .unwrap()
        .user_skill_index("owner", &key())
        .unwrap()
        .is_empty());
    use_it(Request::Close {
        session: id.clone(),
    })
    .unwrap();
    assert!(use_it(list()).is_err());
    switched.store(true, Ordering::Relaxed);
    let chat = make();
    let ResultView::Library { rows, .. } = chat
        .resources(
            "owner",
            CASE,
            Request::Browse { base: base.clone() },
            || Ok(()),
        )
        .unwrap()
    else {
        panic!()
    };
    let choice = |name: &str| Selection {
        review: None,
        base: base.clone(),
        key: rows.iter().find(|r| r.name == name).unwrap().key.clone(),
    };
    assert_eq!(
        chat.resource_filter("owner", CASE, &base, "按空白模板生成新文件")
            .unwrap(),
        "空白模板"
    );
    assert!(chat
        .resource_filter("owner", CASE, &base, "未指定文件")
        .unwrap()
        .is_empty());
    assert!(
        !rows
            .iter()
            .find(|r| r.name == "待处理.wps")
            .unwrap()
            .creatable
    );
    let selected = choice("空白模板.txt");
    let mut store = hm_core::Store::open(&temp.path().join("case.db")).unwrap();
    store.seed_example(CASE).unwrap();
    let workspace = WorkspaceCell::new(store, || {});
    let request = key();
    let create = |owner: &str, s: &Selection, name: &str| {
        chat.create_from_resource(&workspace, owner, CASE, s, &request, name)
    };
    assert!(create("other", &selected, "副本.txt").is_err());
    assert!(create("owner", &selected, "伪造.docx").is_err());
    assert!(create("owner", &choice("待处理.wps"), "副本.wps").is_err());
    let copy = create("owner", &selected, "副本.txt").unwrap();
    assert_eq!(copy, create("owner", &selected, "副本.txt").unwrap());
    assert_eq!(
        std::fs::read(workspace.lock().unwrap().material_path(&copy).unwrap()).unwrap(),
        "原文末段".as_bytes()
    );
    let ResultView::Library { base: updated, .. } = chat
        .resources(
            "owner",
            CASE,
            Request::Activate {
                base: base.clone(),
                key: selected.key.clone(),
                enabled: false,
            },
            || Ok(()),
        )
        .unwrap()
    else {
        panic!()
    };
    assert_ne!(updated, base);
    assert!(create("owner", &selected, "第二份.txt").is_err());
    let mut other = choice("其他文件.md");
    other.base = updated.clone();
    chat.history()
        .unwrap()
        .open()
        .unwrap()
        .execute(
            "UPDATE assistant_skill_assets SET content=X'00' WHERE resource_id=?",
            [&other.key],
        )
        .unwrap();
    assert!(create("owner", &other, "拷贝.md").is_err());
    chat.history()
        .unwrap()
        .skills(
            "owner",
            CASE,
            super::super::skills::Action::Delete { base: updated },
        )
        .unwrap();
    assert!(chat.browse("owner", CASE, &base, None).is_err());
}

#[test]
fn read_pinned_pdf_pages_in_a_second_session_then_revoke() {
    use crate::model_chat::{
        agent::extensions::{Capability, InspectionScope, Offer},
        tests::pdf_pages,
    };
    use rusqlite::params;
    let dir = tempfile::tempdir().unwrap();
    let data = pdf_pages(
        &[
            "(first delivery cover) Tj",
            "",
            "(not accepted: delivery ) Tj <8081> Tj",
        ],
        0,
    );
    let name = "查验凭证.pdf";
    let doc = store::Document {
        name: name.into(),
        origin: "D:/private/查验凭证.pdf".into(),
        digest: hash(&data),
        bytes: data.clone(),
        review: inspect::analyze(name, &data).unwrap(),
    };
    let preview = text::preview(&doc).unwrap();
    assert!(
        preview.contains("第 2 页未提取")
            && preview.contains("第 3 页")
            && preview.contains("签章")
    );
    let open = || {
        ModelChat::new([])
            .with_history(dir.path().join("model.db"))
            .with_resources(Fake(Arc::new(AtomicBool::new(false))))
    };
    let chat = open();
    let db = chat.history().unwrap().open().unwrap();
    db.execute(
        "INSERT INTO assistant_libraries VALUES('l','owner',?1,'v1','核查',0)",
        [CASE],
    )
    .unwrap();
    db.execute(
        "INSERT INTO assistant_skill_assets VALUES('l','file1',?1,?2,'仅供参考',?3,?4,1)",
        params![doc.name, doc.origin, doc.digest, doc.bytes],
    )
    .unwrap();
    drop(db);
    drop(chat);
    let chat = open();
    let base = Base {
        id: "l".into(),
        revision: "v1".into(),
    };
    let read = |owner: &str, case: &str, page, offset, find: Option<&str>| {
        chat.resources(
            owner,
            case,
            Request::Passage {
                base: base.clone(),
                key: "file1".into(),
                page,
                offset,
                find: find.map(str::to_string),
            },
            || Ok(()),
        )
    };
    let view = |page, offset, find| {
        let ResultView::Passage { view } = read("owner", CASE, page, offset, find).unwrap() else {
            panic!()
        };
        view
    };
    assert!(read("x", CASE, None, 0, None).is_err());
    assert!(read("owner", &key(), None, 0, None).is_err());
    for n in [0, 4] {
        assert!(read("owner", CASE, Some(n), 0, None).is_err());
    }
    let first = view(None, 0, Some("delivery"));
    assert_eq!(first.page, Some(1));
    assert!(first.coverage.contains("第 2 页未提取"));
    let blank = view(Some(2), 0, None);
    assert_eq!(blank.page, Some(2));
    assert!(blank.text.is_empty());
    let end = view(None, first.find_next.unwrap(), Some("delivery"));
    assert_eq!(end.page, Some(3));
    assert!(end.text.contains("not accepted") && end.text.contains("签章"));
    assert_eq!(end.text, view(None, first.next.unwrap(), None).text);
    assert!(end.next.is_none());
    assert_eq!(end.digest, hash(&data));
    let scope = InspectionScope {
        history: chat.history().unwrap().clone(),
        owner: "owner".into(),
        case: CASE.into(),
    };
    let offer = Offer {
        private: json!({}),
        ..Default::default()
    };
    let rows = reading::Read
        .inspect(&scope, &json!({"query":"核查","find":"accepted"}), &offer)
        .unwrap()
        .rows;
    assert_eq!(rows.len(), 1);
    assert!(!rows[0].text.contains("private") && !rows[0].text.contains("cover"));
    let proof = rows[0].evidence.clone().unwrap();
    let verify =
        |s: &crate::model_chat::agent::Source| text::locate(&scope.history, "owner", CASE, s);
    assert_eq!(verify(&proof).unwrap().page, Some(3));
    assert!(proof.quote.contains("not accepted"));
    assert!(text::locate(&scope.history, "owner", &key(), &proof).is_err());
    let mut forged = proof.clone();
    forged.page = Some(1);
    assert!(verify(&forged).is_err());
    forged = proof.clone();
    forged.offset += 1;
    assert!(verify(&forged).is_err());
    let mut follow = offer;
    follow.private[rows[0].locator["reference"].as_str().unwrap()] = rows[0].locator.clone();
    let ask = json!({"reference":rows[0].locator["reference"],"offset":0});
    chat.resources(
        "owner",
        CASE,
        Request::Activate {
            base: base.clone(),
            key: "file1".into(),
            enabled: false,
        },
        || Ok(()),
    )
    .unwrap();
    assert!(verify(&proof).is_err());
    assert!(reading::Read.inspect(&scope, &ask, &follow).is_err());
    assert!(reading::Read.disclose(&scope, &[&rows[0]]).is_err());
}

#[test]
fn exact_quotation_keeps_160_non_bmp_characters_inside_the_budget() {
    use crate::model_chat::{attachments::DocumentText, passage};
    let term = "𠮷".repeat(160);
    let doc = DocumentText::plain(format!("{}并未{term}！后一句。", "🧾".repeat(500)));
    let part = passage::select(&doc, 0, Some(&term), usize::MAX, 2000).unwrap();
    assert!(part.excerpt.len() <= 2000);
    assert!(part.quote().1.contains(&format!("并未{term}")));
    assert!(part.quote().1.ends_with('！'));
}
