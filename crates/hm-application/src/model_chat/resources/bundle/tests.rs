use super::*;
use std::sync::{Arc, Mutex};
const CASE: &str = "11111111-1111-4111-8111-111111111111";
const SKILL:&str="---\nname: filing-kit\ndescription: 核对收件\ndisable-model-invocation: true\nmetadata:\n  anjian-dependencies: resource.read\n---\n查阅[表格](references/凭证.md)，逐笔列出收件情况。\n";
const BODY: &str = "逐笔核对\n☑ 不得省略的末行。";
fn pack(files: &[(&str, &str)]) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(vec![]));
    for (path, data) in files {
        writer
            .start_file(*path, SimpleFileOptions::default())
            .unwrap();
        writer.write_all(data.as_bytes()).unwrap()
    }
    writer.finish().unwrap().into_inner()
}
#[test]
fn reject_aliases_bad_manifest_executable_entries_and_unresolved_dependencies() {
    for extra in [
        "../secret.md",
        "assets/../../escape.md",
        "assets/device:ads.txt",
        "assets/evil.ps1",
        "assets/NUL.md",
        "assets/.git/data.txt",
        "assets/fake.docx",
        "assets/file.exe",
        "references/凭证.MD",
    ] {
        assert!(
            unpack(&pack(&[
                (HEADER, SKILL),
                ("references/凭证.md", BODY),
                (extra, "data")
            ]))
            .is_err(),
            "{extra}"
        );
    }
    assert_eq!(
        unpack(&pack(&[(HEADER, SKILL), ("assets/另一份.txt", "a")]))
            .err()
            .unwrap()
            .code,
        "agent_bundle_missing"
    );
    assert!(unpack(&pack(&[
        (HEADER, SKILL),
        ("references/凭证.md", BODY),
        (
            MANIFEST,
            r#"{"format":"anjian.skill/1","version":2,"dependencies":[],"files":[]}"#
        )
    ]))
    .is_err());
    assert_eq!(
        unpack(&pack(&[
            (HEADER, SKILL),
            ("references/凭证.md", BODY),
            ("assets/b.txt", BODY)
        ]))
        .err()
        .unwrap()
        .code,
        "agent_bundle_duplicate"
    );
}
#[derive(Clone, Default)]
struct Picker(Arc<Mutex<Vec<u8>>>, Arc<Mutex<Vec<u8>>>);
impl Picked for Picker {
    fn name(&self) -> &str {
        "demo.zip"
    }
    fn open(&mut self) -> DriverResult<Box<dyn Read + '_>> {
        Ok(Box::new(Cursor::new(self.0.lock().unwrap().clone())))
    }
}
impl DocumentDriver for Picker {
    fn pick(&self, _: &str, _: bool) -> DriverResult<Option<Vec<Box<dyn Picked>>>> {
        Ok(Some(vec![Box::new(self.clone())]))
    }
    fn export(&self, _: &str, _: &str, source: &mut dyn Read) -> DriverResult<Option<u64>> {
        Ok(Some(source.read_to_end(&mut self.1.lock().unwrap())? as u64))
    }
}
#[test]
fn install_is_versioned_disabled_scoped_and_portable_without_local_identifiers() {
    let temp = tempfile::tempdir().unwrap();
    let chat = ModelChat::default().with_history(temp.path().join("history.db"));
    let driver = Picker::default();
    let original = || {
        pack(&[
            ("filing/SKILL.md", SKILL),
            ("filing/references/凭证.md", BODY),
        ])
    };
    *driver.0.lock().unwrap() = original();
    let run = |owner: &str, cmd| chat.exchange_bundle(owner, CASE, cmd, &driver, || Ok(()));
    let preview = || {
        let Reply::Preview {
            session,
            declared,
            files,
            ..
        } = run("alice", Action::Select).unwrap()
        else {
            panic!()
        };
        assert!(!declared);
        assert_eq!(files.len(), 2);
        session
    };
    let install = |session: String| Action::Install {
        session,
        personal: false,
    };
    let stale = preview();
    driver.0.lock().unwrap().push(1);
    assert!(run("alice", install(stale)).is_err());
    *driver.0.lock().unwrap() = original();
    let session = preview();
    assert!(run("mallory", install(session.clone())).is_err());
    let Reply::Saved { skill, count } = run("alice", install(session.clone())).unwrap() else {
        panic!()
    };
    assert_eq!(count, 1);
    assert!(run("alice", install(session)).is_err());
    let history = chat.history().unwrap();
    let all = |case: &str| history.skills("alice", case, skills::Action::List).unwrap();
    assert!(all(&Uuid::nil().to_string()).is_empty());
    let entries = all(CASE);
    assert_eq!(entries.len(), 1);
    let row = &entries[0];
    assert!(row.draft.manual_only && !row.enabled);
    assert_eq!(row.draft.dependencies, ["resource.read"]);
    assert_eq!(row.source.as_ref().unwrap().digest, hash(&original()));
    let prepare = || {
        let Reply::Preview {
            session,
            declared,
            export,
            ..
        } = run(
            "alice",
            Action::Prepare {
                base: skill.clone(),
            },
        )
        .unwrap()
        else {
            panic!()
        };
        assert!(declared && export);
        session
    };
    let session = prepare();
    assert!(matches!(
        run("alice", Action::Export { session }),
        Ok(Reply::Exported)
    ));
    let result = unpack(&driver.1.lock().unwrap()).unwrap();
    assert_eq!(result.docs[0].bytes, BODY.as_bytes());
    assert_eq!(result.manifest.files[1].path, "references/凭证.md");
    assert_eq!(result.preview.draft, row.draft);
    let session = prepare();
    history
        .skills(
            "alice",
            CASE,
            skills::Action::Activate {
                base: skill.clone(),
                enabled: true,
            },
        )
        .unwrap();
    assert!(run("alice", Action::Export { session }).is_err());
    let current = all(CASE).remove(0);
    let save = |source| {
        history.skills(
            "alice",
            CASE,
            skills::Action::Save {
                base: Some(current.base.clone()),
                personal: false,
                enabled: true,
                draft: Box::new(skills::Draft {
                    description: "核对原件与签收".into(),
                    ..current.draft.clone()
                }),
                source: Some(source),
            },
        )
    };
    let mut wrong = current.source.clone().unwrap();
    wrong.digest = "0".repeat(64);
    assert!(save(wrong).is_err());
    let edited = save(current.source.clone().unwrap()).unwrap();
    assert_eq!(edited[0].version, 2);
    assert_eq!(edited[0].resources, Some(1));
}
