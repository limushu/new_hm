use super::{permissions::ask, *};
use crate::model_chat::workspace::{
    Change, Driver, Edit, Folder, Listing, Mutation, Relative, Reply as View, Request,
};
use sha2::{Digest, Sha256};

#[tokio::test]
async fn large_listing_caps_disclosure_and_rechecks_mount_after_preview() {
    let temp = tempfile::tempdir().unwrap();
    let model = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
    let app = ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
        .with_history(temp.path().join("log.db"))
        .with_workspace(Memory::default());
    let case = Uuid::nil().to_string();
    model.replies.lock().unwrap().extend(["准备就绪".to_owned(),r#"{"tool":"extension","name":"workspace.read","input":{"directory":true,"path":"","offset":5}}"#.to_owned()]);
    let session = app
        .send(ask(&app, &case, "会话文件"), &sink)
        .await
        .unwrap()
        .conversation_id
        .unwrap();
    let View::Ready { mount, .. } = app
        .workspace(
            "actor",
            &case,
            &session,
            None,
            Request::Choose {
                writable: false,
                previous: None,
            },
            || Ok(()),
        )
        .unwrap()
    else {
        panic!()
    };
    let mut start = ask(&app, &case, "列出获准文件名");
    start.conversation_id = Some(session.clone());
    let id = start.request_id.clone();
    let consent = app.send(start, &sink).await.unwrap();
    let approve =
        |r: &Reply, selected: &[usize]| super::source_access::resume(&app, &case, &id, r, selected);
    let names = app.send(approve(&consent, &[0]), &sink).await.unwrap();
    let card = names
        .interaction
        .as_ref()
        .unwrap()
        .permission
        .as_ref()
        .unwrap();
    assert_eq!(card.preview.len(), 21);
    assert!(card.preview[0].starts_with("05"));
    app.workspace(
        "actor",
        &case,
        &session,
        Some(&mount),
        Request::Close,
        || Ok(()),
    )
    .unwrap();
    assert!(app.send(approve(&names, &[1]), &sink).await.is_err());
    assert_eq!(model.seen.lock().unwrap().len(), 2);
}

#[derive(Clone, Default)]
struct Memory(Arc<Mutex<Option<Vec<u8>>>>);
impl Driver for Memory {
    fn choose(&self) -> DriverResult<Option<Box<dyn Folder>>> {
        Ok(Some(Box::new(self.clone())))
    }
}
impl Folder for Memory {
    fn identity(&self) -> &str {
        "identity"
    }
    fn location(&self) -> &str {
        "Private Test Location"
    }
    fn list(&self, _: &Relative) -> DriverResult<Listing> {
        Ok(Listing {
            entries: (0..75)
                .map(|n| crate::model_chat::workspace::Entry {
                    name: format!("{n:02}{}.md", "测".repeat(156)),
                    bytes: 4,
                    directory: false,
                })
                .collect(),
            ..Default::default()
        })
    }
    fn read(&self, path: &Relative) -> DriverResult<Option<Vec<u8>>> {
        assert_eq!(path.as_str(), "草稿.md");
        Ok(self.0.lock().unwrap().clone())
    }
    fn commit(&self, c: Mutation<'_>) -> DriverResult<()> {
        let mut db = self.0.lock().unwrap();
        if c.before != db.as_deref() {
            return Err(err("conflict"));
        }
        *db = c.after.map(|v| v.to_vec());
        Ok(())
    }
}
#[test]
fn rejects_noncanonical_paths_and_secret_locations() {
    for bad in [
        "..",
        "../abc.txt",
        "a/../b.md",
        "a//b.md",
        "/p.txt",
        "C:/x.txt",
        r"z\p.txt",
        "run.exe",
        "con.txt",
        "x /test.txt",
        "lpt1.md",
        "aux .md",
        "a.txt:stream.md",
        "a.txt::$DATA",
        "COM².txt",
        "~/key.txt",
        ".git/HEAD.txt",
        ".env",
        "秘密\u{202e}.txt",
        "secrets.txt",
        "a/\0.md",
    ] {
        assert!(Relative::parse(bad, false).is_err(), "{bad:?}");
    }
    assert!(Relative::parse("目录A/另案.证据.MD", false).is_ok())
}

#[tokio::test]
async fn approval_is_not_portable_across_edits_accounts_mounts_or_restarts() {
    let temp = tempfile::tempdir().unwrap();
    let model = Arc::new(Fake::new("policy-test", HistoryMode::Messages));
    let device = Memory::default();
    let build = || {
        ModelChat::new([model.clone() as Arc<dyn ModelDriver>])
            .with_history(temp.path().join("log.db"))
            .with_workspace(device.clone())
    };
    let app = build();
    model.replies.lock().unwrap().push_back("确认任务".into());
    let session = app
        .send_with_reader(
            ask(&app, CASE, "测试会话工作区"),
            &sink,
            Some(&super::permissions::Reader(Default::default())),
        )
        .await
        .unwrap()
        .conversation_id
        .unwrap();
    let call = |app: &ModelChat, rev: Option<&str>, r: Request| {
        app.workspace("actor", CASE, &session, rev, r, || Ok(()))
    };
    let choose = |app: &ModelChat, previous, writable| {
        let View::Ready { mount, .. } =
            call(app, None, Request::Choose { previous, writable }).unwrap()
        else {
            panic!()
        };
        mount
    };
    let initial = choose(&app, None, false);
    let create = || Request::Preview {
        change: Change {
            path: "草稿.md".into(),
            digest: None,
            edit: Edit::Create {
                text: "abcabc尾行".into(),
            },
        },
    };
    assert!(call(&app, Some(&initial), create()).is_err());
    assert!(app
        .workspace("stranger", CASE, &session, None, Request::Status, || Ok(()))
        .is_err());
    assert!(app
        .workspace(
            "actor",
            &Uuid::nil().to_string(),
            &session,
            None,
            Request::Status,
            || Ok(())
        )
        .is_err());
    let new = choose(&app, Some(initial.clone()), true);
    assert!(call(&app, Some(&initial), create()).is_err());
    let preview = || {
        let View::Diff {
            ticket: Some(ticket),
            ..
        } = call(&app, Some(&new), create()).unwrap()
        else {
            panic!()
        };
        ticket
    };
    let discarded = preview();
    call(
        &app,
        Some(&new),
        Request::Dismiss {
            ticket: discarded.clone(),
        },
    )
    .unwrap();
    assert!(call(&app, Some(&new), Request::Apply { ticket: discarded }).is_err());
    let expired = preview();
    let approve = preview();
    assert!(call(&app, Some(&new), Request::Apply { ticket: expired }).is_err());
    assert!(device.0.lock().unwrap().is_none());
    let apply = || Request::Apply {
        ticket: approve.clone(),
    };
    assert!(app
        .workspace("actor", CASE, &session, Some(&new), apply(), || Err(err(
            "sync_account_changed"
        )))
        .is_err());
    let View::Applied { id } = call(&app, Some(&new), apply()).unwrap() else {
        panic!()
    };
    assert!(call(&app, Some(&new), apply()).is_err());
    let patch = Request::Preview {
        change: Change {
            path: "草稿.md".into(),
            digest: Some(format!("{:x}", Sha256::digest("abcabc尾行"))),
            edit: Edit::Patch {
                find: "abc".into(),
                replace: "验证".into(),
            },
        },
    };
    assert_eq!(
        call(&app, Some(&new), patch).err().unwrap().code,
        "agent_workspace_anchor"
    );
    let restart = build();
    assert!(matches!(
        call(&restart, None, Request::Status).unwrap(),
        View::Closed
    ));
    let active = choose(&restart, None, true);
    let View::Diff {
        ticket: Some(ticket),
        ..
    } = call(&restart, Some(&active), Request::Undo { id }).unwrap()
    else {
        panic!()
    };
    *device.0.lock().unwrap() = Some(b"other".to_vec());
    assert!(call(&restart, Some(&active), Request::Apply { ticket }).is_err());
    assert_eq!(*device.0.lock().unwrap(), Some(b"other".to_vec()));
}
