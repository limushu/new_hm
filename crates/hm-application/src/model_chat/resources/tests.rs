use super::*;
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
    let save = || Request::Save {
        request: None,
        session: id.clone(),
        keys: rows.iter().map(|r| r.key.clone()).collect(),
        personal: false,
    };
    switched.store(true, Ordering::Relaxed);
    assert!(use_it(save()).is_err());
    assert!(chat
        .history()
        .unwrap()
        .user_skill_index("owner", CASE)
        .unwrap()
        .is_empty());
    switched.store(false, Ordering::Relaxed);
    assert!(use_it(Request::Save {
        request: Some(key()),
        session: id.clone(),
        keys: vec![rows[0].key.clone()],
        personal: false
    })
    .is_err());
    let ResultView::Saved { base, added, .. } = use_it(save()).unwrap() else {
        panic!()
    };
    assert_eq!(added, 3);
    assert!(matches!(
        use_it(save()).unwrap(),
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
    let ResultView::Library { rows } = chat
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
    chat.resources(
        "owner",
        CASE,
        Request::Activate {
            base: base.clone(),
            key: selected.key.clone(),
            enabled: false,
        },
        || Ok(()),
    )
    .unwrap();
    assert!(create("owner", &selected, "第二份.txt").is_err());
    let other = choice("其他文件.md");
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
            super::super::skills::Action::Delete { base: base.clone() },
        )
        .unwrap();
    assert!(chat.browse("owner", CASE, &base, None).is_err());
}
