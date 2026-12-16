use super::*;

use crate::model_chat::agent::extensions::{Capability, Context, InspectionScope, Offer};
use serde_json::json;
use std::{
    fs::{self, File},
    path::PathBuf,
};

const BODY: &str = "汇总金额18万元。";
#[derive(Clone)]
struct FileStore(PathBuf);
impl CaseFiles for FileStore {
    fn case_file(&self, _: &str, id: &str) -> DriverResult<(String, File)> {
        assert_eq!(id, "a");
        Ok(("回单.txt".into(), File::open(&self.0).unwrap()))
    }
}
struct Fixture {
    _dir: tempfile::TempDir,
    file: FileStore,
    chat: ModelChat,
    case: String,
}
fn at(step: usize) -> Address {
    Address {
        session: "s1".into(),
        turn: 1,
        step,
    }
}
impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("回单.txt");
        fs::write(&path, BODY).unwrap();
        let case = uid();
        let chat = ModelChat::new([]).with_history(dir.path().join("turns.db"));
        let db = chat.history().unwrap().open().unwrap();
        db.execute(
            "INSERT INTO sessions VALUES('s1',?,'mock','test','title',1,'{}')",
            [&case],
        )
        .unwrap();
        db.execute_batch(
            "INSERT INTO turns VALUES(1,'s1','r1','q','a','[]','complete','{}');
            INSERT INTO turns VALUES(2,'s1','r2','q','a','[]','complete','{}');
            INSERT INTO assistant_attempts VALUES('a2','r2','s1','test','mock','test','p');",
        )
        .unwrap();
        let a = Source {
            origin: None,
            page: None,
            id: "a".into(),
            quote: "18万元".into(),
            name: "回单.txt".into(),
            version: format!("{:x}", Sha256::digest(BODY)),
            offset: 4,
        };
        let b = Source {
            origin: Some("source.directory".into()),
            page: None,
            id: "b".into(),
            quote: "他案3万元".into(),
            name: "线索.txt".into(),
            version: "2".repeat(64),
            offset: 0,
        };
        let c = serde_json::from_value(json!({"issue":"资金归属","note":"说明","lines":[
            {"reference":"E1","relation":"supports","reason":"载明总额"},
            {"reference":"E2","relation":"conflicts","reason":"另案部分"},
        ],"gap":"复核票据","scope":null}))
        .unwrap();
        let steps = [
            Step {
                source: Some(a),
                ..Step::default()
            },
            Step {
                source: Some(b),
                ..Step::default()
            },
            Step {
                comparison: Some(c),
                ..Step::default()
            },
        ];
        db.execute(
            "INSERT INTO turn_agent_steps VALUES(2,?)",
            [serde_json::to_string(&steps).unwrap()],
        )
        .unwrap();
        Self {
            _dir: dir,
            file: FileStore(path),
            case,
            chat,
        }
    }
    fn run(&self, action: Action) -> DriverResult<Panel> {
        self.chat
            .evidence_ledger(&self.file, "p", &self.case, action, || Ok(()))
    }
    fn items(&self) -> Vec<Change> {
        let mut items: Vec<_> = self
            .run(Action::Prepare { at: at(2) })
            .unwrap()
            .rows
            .into_iter()
            .map(|r| Change {
                form: r.form,
                target: r.target,
            })
            .collect();
        items[0].form.review = Review::Checked;
        items[0].form.date = Some("2026-11-05".into());
        items
    }
    fn list(&self) -> Vec<Entry> {
        self.run(Action::List {
            search: Search::default(),
        })
        .unwrap()
        .rows
    }
}
fn key(e: &Entry) -> Key {
    e.target.key.clone().unwrap()
}

#[test]
fn exact_turn_atomic_compare_calendar_and_owner() {
    let f = Fixture::new();
    assert!(f
        .run(Action::Prepare {
            at: Address { turn: 0, ..at(0) }
        })
        .is_err());
    assert!(f.run(Action::Prepare { at: at(12) }).is_err());
    let rows = f.run(Action::Prepare { at: at(2) }).unwrap().rows;
    assert_eq!(rows[0].proof, Proof::Original);
    assert_eq!(rows[1].proof, Proof::Historical);
    let mut items = f.items();
    items[1].form.review = Review::Checked;
    assert!(f.run(Action::Save { items }).is_err());
    let mut items = f.items();
    items[1].form.date = Some("2026-02-29".into());
    assert!(f.run(Action::Save { items }).is_err());
    let mut items = f.items();
    items[1].target.at.step = 0;
    assert!(f.run(Action::Save { items }).is_err());
    assert!(f.list().is_empty());
    let old = f.items();
    let saved = f.run(Action::Save { items: f.items() }).unwrap().rows;
    assert_eq!(saved.len(), 2);
    assert!(f.run(Action::Save { items: old }).is_err());
    let find = |q: &str| {
        f.run(Action::List {
            search: Search {
                query: q.into(),
                timeline: true,
                ..Search::default()
            },
        })
        .unwrap()
        .rows
    };
    assert_eq!(find("18万元").len(), 1);
    assert_eq!(find("线索").len(), 1);
    assert_eq!(find("归属")[0].form.review, Review::Checked);
    assert_eq!(find("复核票据")[0].proof, Proof::Unchecked);
    let items = f.items();
    assert_eq!(items[0].target.key, Some(key(&saved[0])));
    for (owner, case) in [("other", f.case.clone()), ("p", uid())] {
        let run = |a| f.chat.evidence_ledger(&f.file, owner, &case, a, || Ok(()));
        assert!(run(Action::Prepare { at: at(0) }).is_err());
        assert!(run(Action::Remove {
            key: key(&saved[0])
        })
        .is_err());
        assert!(run(Action::List {
            search: Search::default()
        })
        .unwrap()
        .rows
        .is_empty());
    }
    let keys = vec![key(&saved[0])];
    let text = f
        .run(Action::Excerpt { keys: keys.clone() })
        .unwrap()
        .excerpt
        .unwrap();
    assert!(text.contains("18万元") && text.contains("复核票据") && !text.contains("他案"));
    assert!(f
        .run(Action::Excerpt {
            keys: saved.iter().map(key).collect()
        })
        .is_err());
    f.run(Action::Save { items }).unwrap();
    assert!(f.run(Action::Check { keys }).is_err());
    f.run(Action::Remove {
        key: key(&f.list()[0]),
    })
    .unwrap();
    assert_eq!(f.list().len(), 1);
    f.chat
        .history()
        .unwrap()
        .open()
        .unwrap()
        .execute("DELETE FROM sessions", [])
        .unwrap();
    assert_eq!(f.list().len(), 0);
}

#[test]
fn inspect_and_disclose_revalidate_approval_bytes_and_annotation() {
    let f = Fixture::new();
    let t = tool::Lookup(f.file.clone());
    let scope = InspectionScope {
        history: f.chat.history().unwrap().clone(),
        owner: "p".into(),
        case: f.case.clone(),
    };
    let ctx = Context {
        history: &scope.history,
        owner: &scope.owner,
        case: &scope.case,
        available: &[],
        query: "",
        session: None,
    };
    assert!(t.offer(&ctx).unwrap().is_none());
    f.run(Action::Save { items: f.items() }).unwrap();
    assert!(t.offer(&ctx).unwrap().is_some());
    assert!(t
        .propose(&json!({"query":"x","case":"other"}), &Offer::default())
        .is_err());
    let read = || {
        t.inspect(&scope, &json!({"query":"资金"}), &Offer::default())
            .unwrap()
    };
    let preview = read();
    assert_eq!(preview.rows.len(), 1);
    let selected = [&preview.rows[0]];
    t.disclose(&scope, &selected).unwrap();
    let mut changes = f.items();
    changes[0].form.reason = "人工更正".into();
    let saved = f.run(Action::Save { items: changes }).unwrap().rows;
    assert!(t.disclose(&scope, &selected).is_err());
    let fresh = read();
    fs::write(&f.file.0, format!("{BODY}补记")).unwrap();
    assert!(t.disclose(&scope, &[&fresh.rows[0]]).is_err());
    assert_eq!(read().rows.len(), 0);
    let keys = vec![key(&saved[0])];
    assert_eq!(
        f.run(Action::Check { keys: keys.clone() }).unwrap().rows[0].proof,
        Proof::Changed
    );
    assert!(f.run(Action::Excerpt { keys }).is_err());
    assert!(f.run(Action::Save { items: f.items() }).is_err());
}

#[test]
fn account_change_aborts_a_whole_batch() {
    let f = Fixture::new();
    let count = std::cell::Cell::new(0);
    let result = f.chat.evidence_ledger(
        &f.file,
        "p",
        &f.case,
        Action::Save { items: f.items() },
        || {
            count.set(count.get() + 1);
            if count.get() >= 3 {
                Err(err("sync_account_changed"))
            } else {
                Ok(())
            }
        },
    );
    assert!(result.is_err());
    assert!(f.list().is_empty());
}

#[test]
fn imported_turn_is_untrusted_without_hiding_later_local_receipts() {
    let f = Fixture::new();
    let db = f.chat.history().unwrap().open().unwrap();
    db.execute(
        "INSERT INTO imported_conversations VALUES('s1','p',?,'fingerprint','digest')",
        [&f.case],
    )
    .unwrap();
    db.execute_batch(
        "INSERT INTO imported_turns VALUES(1,'{}');
        INSERT INTO turn_agent_steps SELECT 1,steps FROM turn_agent_steps WHERE seq=2;",
    )
    .unwrap();
    assert!(f
        .run(Action::Prepare {
            at: Address { turn: 0, ..at(0) }
        })
        .is_err());
    let saved = f.run(Action::Save { items: f.items() }).unwrap().rows;
    assert_eq!(f.list().len(), 2);
    assert_eq!(saved[0].target.at.turn, 1);
    assert!(f
        .run(Action::Excerpt {
            keys: vec![key(&saved[0])]
        })
        .is_ok());
}
