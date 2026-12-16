use super::*;
#[test]
fn samples_compile_from_published_sources_and_transform_complete_utf8() {
    for (demo, source, input, expected) in [
        (
            Example::Amounts,
            include_str!("../../../../../docs/examples/panels/amounts.wat"),
            "原始回单。暂列18万；其中3万元属另案。仍需核实。\n尾句未付￥4",
            "暂列18万；\n其中3万元属另案。\n尾句未付￥4",
        ),
        (
            Example::Lines,
            include_str!("../../../../../docs/examples/panels/lines.wat"),
            " 🧾\r\n\n包含前后  \n\t\n尾部✓",
            " 🧾\n包含前后  \n尾部✓",
        ),
    ] {
        let package = Package::parse(&read(demo.file().as_mut()).unwrap()).unwrap();
        assert_eq!(wat::parse_str(source).unwrap(), package.code);
        Wasm.validate(&package.code).unwrap();
        assert_eq!(Wasm.run(&package.code, input).unwrap(), expected);
    }
}

use extensions::{Capability, InspectionScope};
use serde_json::json;
use std::io::Cursor;
use std::sync::Mutex;

#[derive(Clone)]
struct Pick(Arc<Mutex<Vec<u8>>>);
impl Document for Pick {
    fn name(&self) -> &str {
        "工具包.json"
    }
    fn open(&mut self) -> DriverResult<Box<dyn Read + '_>> {
        Ok(Box::new(Cursor::new(self.0.lock().unwrap().clone())))
    }
}
impl DocumentDriver for Pick {
    fn pick(&self, _: &str, _: bool) -> DriverResult<Option<Vec<Box<dyn Document>>>> {
        Ok(Some(vec![Box::new(self.clone())]))
    }
    fn export(&self, _: &str, _: &str, _: &mut dyn Read) -> DriverResult<Option<u64>> {
        panic!("read only")
    }
}
fn sample() -> Vec<u8> {
    read(Example::Amounts.file().as_mut()).unwrap()
}
#[test]
fn runtime_has_no_imports_start_effects_or_unbounded_output_or_compute() {
    let program = |body: &str| {
        wat::parse_str(format!(
            r#"(module (memory (export "memory") 2 2)
        (func (export "transform") (param i32) (result i32) {body}))"#
        ))
        .unwrap()
    };
    for source in [
        r#"(module (import "host" "call" (func)) (memory (export "memory") 2) (func (export "transform") (param i32) (result i32) i32.const 1))"#,
        r#"(module (memory (export "memory") 2) (func $f) (start $f) (func (export "transform") (param i32) (result i32) i32.const 1))"#,
        r#"(module (memory (export "memory") 1000) (func (export "transform") (param i32) (result i32) i32.const 1))"#,
        r#"(module (memory (export "memory") 2 512) (func (export "transform") (param i32) (result i32) i32.const 1))"#,
        r#"(module (memory (export "memory") 2) (func (export "transform") (param i64) (result i32) i32.const 1))"#,
    ] {
        assert!(Wasm.validate(&wat::parse_str(source).unwrap()).is_err());
    }
    for snippet in [
        "(loop (br 0)) i32.const 0",
        "unreachable",
        "i32.const 50000",
        "i32.const -1",
        "i32.const 256 memory.grow",
        "i32.const 65536 i32.const 255 i32.store8 i32.const 1",
    ] {
        assert!(Wasm.run(&program(snippet), "测试").is_err());
    }
    assert!(Wasm
        .run(&program("i32.const 1"), &"a".repeat(INPUT + 1))
        .is_err());
    let mut malformed = sample();
    malformed.extend_from_slice(b"{}");
    assert!(Package::parse(&malformed).is_err());
    let mut over = sample();
    over.resize(LIMIT + 1, b' ');
    assert!(Package::parse(&over).is_err());
}
#[test]
fn explicit_install_activation_change_and_disclosure_are_version_bound() {
    let dir = tempfile::tempdir().unwrap();
    let app = || {
        ModelChat::new([])
            .with_history(dir.path().join("app.sqlite"))
            .with_panels(Wasm)
    };
    let chat = app();
    let case = uid();
    let picker = Pick(Arc::new(Mutex::new(sample())));
    let action = |a| chat.panels("person", &case, a, &picker, || Ok(()));
    let stage = || {
        action(Action::Stage { example: None })
            .unwrap()
            .preview
            .unwrap()
            .ticket
    };
    let ticket = stage();
    picker.0.lock().unwrap().push(32);
    assert!(action(Action::Install { ticket }).is_err());
    assert!(action(Action::List).unwrap().rows.is_empty());
    let ticket = stage();
    assert!(chat
        .panels(
            "b",
            &case,
            Action::Install {
                ticket: ticket.clone()
            },
            &picker,
            || Ok(())
        )
        .is_err());
    let row = action(Action::Install { ticket }).unwrap().rows.remove(0);
    let request = |key: Key, receipt| Action::Run {
        key,
        input: "首句。记录18万元。3万属于另案。尚未核实".into(),
        place: Place::Composer,
        receipt,
    };
    assert_eq!(row.mode, Mode::Disabled);
    assert!(action(request(row.key.clone(), None)).is_err());
    let manual = action(Action::Change {
        key: row.key,
        mode: Mode::Manual,
    })
    .unwrap()
    .rows
    .remove(0);
    let result = action(request(manual.key.clone(), None))
        .unwrap()
        .output
        .unwrap();
    assert_eq!(result.text, "记录18万元。\n3万属于另案。");
    assert!(action(request(manual.key.clone(), Some(result.receipt.clone()))).is_ok());
    assert!(action(request(manual.key.clone(), Some("old".into()))).is_err());
    for (owner, area) in [("b", case.clone()), ("person", uid())] {
        assert!(chat
            .panels(owner, &area, Action::List, &picker, || Ok(()))
            .unwrap()
            .rows
            .is_empty());
        assert!(chat
            .panels(
                owner,
                &area,
                request(manual.key.clone(), None),
                &picker,
                || Ok(())
            )
            .is_err());
    }
    let tool = tool::Run(Arc::new(Wasm));
    let scope = InspectionScope {
        history: chat.history().unwrap().clone(),
        owner: "person".into(),
        case: case.clone(),
    };
    let offer = || {
        tool.offer(&extensions::Context {
            owner: &scope.owner,
            history: &scope.history,
            case: &case,
            available: &[],
            query: "",
            session: None,
        })
        .unwrap()
    };
    assert!(offer().is_none());
    let shared = action(Action::Change {
        key: manual.key.clone(),
        mode: Mode::Assistant,
    })
    .unwrap()
    .rows
    .remove(0);
    assert!(action(request(manual.key, Some(result.receipt))).is_err());
    assert_eq!(
        app()
            .panels("person", &case, Action::List, &picker, || Ok(()))
            .unwrap()
            .rows[0]
            .mode,
        Mode::Assistant
    );
    let pinned = offer().unwrap();
    assert!(!pinned.guidance.contains(&shared.key.revision));
    let input = json!({"id":"sample.amounts","text":"尚欠材料。3万元系另案。"});
    let preview = tool.inspect(&scope, &input, &pinned).unwrap();
    let selected = [&preview.rows[0]];
    assert!(!selected[0].text.contains("尚欠材料"));
    assert!(selected[0].text.contains("3万元系另案"));
    tool.disclose(&scope, &selected).unwrap();
    assert!(action(Action::Stage {
        example: Some(Example::Amounts)
    })
    .is_err());
    let mut next: serde_json::Value = serde_json::from_slice(&sample()).unwrap();
    next["version"] = json!(2);
    next["places"] = json!(["answer"]);
    *picker.0.lock().unwrap() = serde_json::to_vec(&next).unwrap();
    let ticket = stage();
    let updated = action(Action::Install { ticket }).unwrap().rows.remove(0);
    assert_eq!(updated.mode, Mode::Disabled);
    assert_eq!(updated.info.places, [Place::Answer]);
    assert!(offer().is_none());
    assert!(tool.disclose(&scope, &selected).is_err());
    assert!(tool.inspect(&scope, &input, &pinned).is_err());
    assert!(action(Action::Remove { key: shared.key }).is_err());
    let latest = action(Action::Change {
        key: updated.key,
        mode: Mode::Manual,
    })
    .unwrap()
    .rows
    .remove(0);
    assert!(action(request(latest.key.clone(), None)).is_err());
    assert!(action(Action::Remove { key: latest.key })
        .unwrap()
        .rows
        .is_empty());
}
