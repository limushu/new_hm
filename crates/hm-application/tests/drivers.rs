use hm_application::{documents::import_documents, recording::RecordingService};
use hm_core::{CreateCase, MaterialTarget, Store};
use hm_runtime::platform::*;
use std::io::{Cursor, Read};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};

struct MemoryDocument {
    name: String,
    bytes: Vec<u8>,
    drops: Arc<AtomicUsize>,
    fail: bool,
}
impl Drop for MemoryDocument {
    fn drop(&mut self) {
        self.drops.fetch_add(1, Ordering::SeqCst);
    }
}
struct BrokenReader(bool);
impl Read for BrokenReader {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if self.0 {
            return Err(std::io::Error::other("provider disconnected"));
        }
        self.0 = true;
        let n = out.len().min(3);
        out[..n].copy_from_slice(&b"abc"[..n]);
        Ok(n)
    }
}
impl Document for MemoryDocument {
    fn name(&self) -> &str {
        &self.name
    }
    fn open(&mut self) -> DriverResult<Box<dyn Read + '_>> {
        if self.fail {
            Ok(Box::new(BrokenReader(false)))
        } else {
            Ok(Box::new(Cursor::new(&self.bytes)))
        }
    }
}
fn document(drops: Arc<AtomicUsize>, fail: bool) -> Box<dyn Document> {
    Box::new(MemoryDocument {
        name: "证据.txt".into(),
        bytes: b"provider bytes".to_vec(),
        drops,
        fail,
    })
}
fn workspace() -> (tempfile::TempDir, Store, MaterialTarget) {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(&dir.path().join("workspace.sqlite3")).unwrap();
    let case = store
        .create_case(CreateCase {
            id: "11111111-1111-4111-8111-111111111111".into(),
            title: "驱动测试（虚构）".into(),
            case_type: "other".into(),
            status_id: "in_progress".into(),
            tags: None,
        })
        .unwrap();
    let target = MaterialTarget {
        case_id: case.id,
        proceeding_id: None,
        stage_id: None,
        parent_id: None,
        record_id: None,
    };
    (dir, store, target)
}
#[test]
fn pathless_provider_archives_bytes_and_releases_grant() {
    let (_dir, store, target) = workspace();
    let drops = Arc::new(AtomicUsize::new(0));
    let report = import_documents(&store, &target, vec![document(drops.clone(), false)]).unwrap();
    assert_eq!(report.imported, 1);
    let item = store.materials().unwrap().remove(0);
    assert_eq!(report.materials.len(), 1);
    assert_eq!(report.materials[0].id, item.id);
    assert_eq!(report.materials[0].name, item.name);
    assert_eq!(item.name, "证据.txt");
    assert_eq!(
        std::fs::read(store.material_path(&item.id).unwrap()).unwrap(),
        b"provider bytes"
    );
    assert_eq!(drops.load(Ordering::SeqCst), 1);
}
#[test]
fn native_drop_limits_access_and_preserves_partial_success() {
    use hm_application::{documents::import_paths, workspace::WorkspaceCell};
    use std::path::{Path, PathBuf};
    struct Local<'a> {
        cell: &'a WorkspaceCell,
        opens: AtomicUsize,
        drops: Arc<AtomicUsize>,
    }
    impl LocalFilesystemDriver for Local<'_> {
        fn pick_files(&self, _: &str, _: bool) -> DriverResult<Option<Vec<PathBuf>>> {
            unreachable!()
        }
        fn pick_folder(&self, _: &str) -> DriverResult<Option<PathBuf>> {
            unreachable!()
        }
        fn open_document(&self, path: &Path) -> DriverResult<Box<dyn Document>> {
            assert!(
                self.cell.try_lock().is_ok(),
                "provider called under workspace lock"
            );
            self.opens.fetch_add(1, Ordering::SeqCst);
            if path == Path::new("missing.txt") {
                return Err(DriverError::invalid_state("missing"));
            }
            Ok(document(
                self.drops.clone(),
                path == Path::new("broken.txt"),
            ))
        }
    }
    let (_dir, store, target) = workspace();
    let cell = WorkspaceCell::new(store, || {});
    let driver = Local {
        cell: &cell,
        opens: AtomicUsize::new(0),
        drops: Arc::default(),
    };
    let oversized = vec![PathBuf::from("file.txt"); 501];
    let error = import_paths(&cell, &target, oversized, &driver).unwrap_err();
    assert_eq!(error.code, "import_limit_exceeded");
    assert_eq!(driver.opens.load(Ordering::SeqCst), 0);
    let paths = ["missing.txt", "broken.txt", "ok.txt"].map(PathBuf::from);
    let report = import_paths(&cell, &target, paths.into(), &driver).unwrap();
    assert_eq!(report.errors.len(), 2);
    assert_eq!(report.errors[0].name, "missing.txt");
    assert_eq!(report.imported, 1);
    assert_eq!(driver.drops.load(Ordering::SeqCst), 2);
    let store = cell.lock().unwrap();
    assert_eq!(store.materials().unwrap().len(), 1);
    let path = store.material_path(&report.materials[0].id).unwrap();
    assert_eq!(std::fs::read(path).unwrap(), b"provider bytes");
}

#[test]
fn interrupted_provider_leaves_no_row_or_partial_object_and_other_files_continue() {
    let (dir, store, target) = workspace();
    let drops = Arc::new(AtomicUsize::new(0));
    let report = import_documents(
        &store,
        &target,
        vec![
            document(drops.clone(), true),
            document(drops.clone(), false),
        ],
    )
    .unwrap();
    assert_eq!(report.imported, 1);
    assert_eq!(report.errors.len(), 1);
    assert_eq!(report.materials.len(), 1);
    assert!(store.material(&report.materials[0].id).is_ok());
    assert_eq!(store.materials().unwrap().len(), 1);
    assert_eq!(drops.load(Ordering::SeqCst), 2);
    fn files(path: &std::path::Path) -> usize {
        std::fs::read_dir(path)
            .map(|entries| {
                entries
                    .map(|entry| {
                        let path = entry.unwrap().path();
                        if path.is_dir() {
                            files(&path)
                        } else {
                            1
                        }
                    })
                    .sum()
            })
            .unwrap_or(0)
    }
    // Compare with the single material's object directory; no failed sibling survives.
    let archived = store
        .material_path(&store.materials().unwrap()[0].id)
        .unwrap();
    let objects = archived.parent().unwrap().parent().unwrap();
    assert_eq!(
        files(objects),
        1,
        "partial import under {}",
        dir.path().display()
    );
}

#[test]
fn material_tags_preserve_each_files_metadata_and_notify_once_per_change() {
    use hm_application::{case_system::CaseSystem, workspace::WorkspaceCell};
    use hm_core::case_system::*;
    let (_dir, store, target) = workspace();
    let case = &target.case_id;
    let system = CaseSystem::default();
    let files = import_documents(
        &store,
        &target,
        (0..3).map(|_| document(Arc::default(), false)).collect(),
    )
    .unwrap()
    .materials;
    let ids: Vec<_> = files.iter().map(|m| m.id.clone()).collect();
    for (index, label) in ["原件", "复印件"].iter().enumerate() {
        system
            .annotate(
                &store,
                ResourceMetadata {
                    case_id: case.clone(),
                    resource: ResourceRef {
                        kind: "material".into(),
                        id: ids[index].clone(),
                    },
                    importance: if index == 0 {
                        Importance::Important
                    } else {
                        Importance::Normal
                    },
                    tags: vec![label.to_string()],
                    properties: vec![],
                },
            )
            .unwrap();
    }
    system
        .save_property(
            &store,
            ObjectPropertyInput {
                case_id: case.clone(),
                resource: ResourceRef {
                    kind: "material".into(),
                    id: ids[0].clone(),
                },
                property: ObjectProperty {
                    id: uuid::Uuid::new_v4().to_string(),
                    name: "页数".into(),
                    kind: PropertyKind::Number,
                    options: vec![],
                    value: 12.into(),
                },
                related: None,
            },
        )
        .unwrap();
    let original = store.sync_fingerprint().unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let notify = calls.clone();
    let cell = WorkspaceCell::new(store, move || {
        notify.fetch_add(1, Ordering::SeqCst);
    });
    let apply = |tag, remove| {
        system
            .change_material_tags(&cell.lock().unwrap(), case, &ids, tag, remove)
            .unwrap();
    };
    apply("审核A", true);
    assert_eq!(cell.lock().unwrap().resource_metadata().unwrap().len(), 2);
    apply("  审核A ", false);
    apply("审核a", false);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    {
        let store = cell.lock().unwrap();
        assert_ne!(store.sync_fingerprint().unwrap(), original);
        let saved = store.workspace().unwrap().resource_metadata;
        let at = |i: usize| saved.iter().find(|m| m.resource.id == ids[i]).unwrap();
        assert_eq!(at(0).tags, ["原件", "审核A"]);
        assert_eq!(at(0).importance, Importance::Important);
        assert_eq!(at(1).tags, ["复印件", "审核A"]);
        assert_eq!(at(1).importance, Importance::Normal);
        assert_eq!(at(2).tags, ["审核A"]);
    }
    apply(" 审核a", true);
    apply("审核A", true);
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    let store = cell.lock().unwrap();
    let saved = store.resource_metadata().unwrap();
    let first = saved.iter().find(|m| m.resource.id == ids[0]).unwrap();
    assert_eq!(first.tags, ["原件"]);
    assert_eq!(first.properties[0].value, 12);
    assert!(saved.iter().all(|m| !m.tags.iter().any(|t| t == "审核A")));
    assert_eq!(
        std::fs::read(store.material_path(&ids[0]).unwrap()).unwrap(),
        b"provider bytes"
    );
}

#[test]
fn material_tags_reject_an_invalid_selection_or_full_file_before_any_write() {
    use hm_application::case_system::CaseSystem;
    use hm_core::case_system::*;
    let (_dir, mut store, target) = workspace();
    let system = CaseSystem::default();
    let case = &target.case_id;
    let file = |target: &MaterialTarget| {
        store
            .create_text_document(target.clone(), "测试.txt", "末段")
            .unwrap()
    };
    let first = file(&target);
    let full = file(&target);
    let deleted = file(&target);
    let folder = store
        .create_material_folder(target.clone(), "文件夹")
        .unwrap();
    let other = store
        .seed_example("af46b9c9-2e64-45b8-b8ea-023798e70191")
        .unwrap();
    let foreign = store
        .materials()
        .unwrap()
        .into_iter()
        .find(|m| m.case_id == other && m.kind == "file")
        .unwrap()
        .id;
    store.trash_item("material", &deleted).unwrap();
    system
        .annotate(
            &store,
            ResourceMetadata {
                case_id: case.clone(),
                resource: ResourceRef {
                    kind: "material".into(),
                    id: full.clone(),
                },
                importance: Importance::Normal,
                tags: (0..20).map(|i| format!("Tag{i}")).collect(),
                properties: vec![],
            },
        )
        .unwrap();
    let generation = store.sync_generation();
    let add =
        |ids: &[String], tag: &str| system.change_material_tags(&store, case, ids, tag, false);
    add(&[full.clone(), full.clone()], "tag1").unwrap();
    for bad in [full, foreign, deleted, folder, "missing".into()] {
        assert!(add(&[first.clone(), bad], "新增").is_err());
    }
    for tag in ["  ", "A\nB", &"字".repeat(41)] {
        assert!(add(std::slice::from_ref(&first), tag).is_err());
    }
    assert!(add(&[], "标签").is_err());
    assert!(add(&vec![first; 501], "标签").is_err());
    assert_eq!(store.sync_generation(), generation);
    let saved = store.resource_metadata().unwrap();
    assert_eq!(saved.len(), 1);
    assert_eq!(saved[0].tags.len(), 20);
}

#[test]
fn material_tags_roll_back_the_first_file_on_a_later_storage_error() {
    use hm_application::case_system::CaseSystem;
    let (dir, store, target) = workspace();
    let ids: Vec<_> = ["首份.txt", "末份.txt"]
        .into_iter()
        .map(|name| {
            store
                .create_text_document(target.clone(), name, "原件")
                .unwrap()
        })
        .collect();
    let db = rusqlite::Connection::open(dir.path().join("workspace.sqlite3")).unwrap();
    db.execute_batch(
        "CREATE TRIGGER reject_second BEFORE INSERT ON resource_metadata
         WHEN EXISTS(SELECT 1 FROM resource_metadata)
         BEGIN SELECT RAISE(ABORT, 'test write failure'); END;",
    )
    .unwrap();
    let system = CaseSystem::default();
    let add = || system.change_material_tags(&store, &target.case_id, &ids, "一审", false);
    assert!(matches!(add(), Err(hm_core::Error::Database(_))));
    assert!(store.resource_metadata().unwrap().is_empty());
    db.execute_batch("DROP TRIGGER reject_second").unwrap();
    add().unwrap();
    assert_eq!(store.resource_metadata().unwrap().len(), 2);
}

struct TestRecorder {
    drops: Arc<AtomicUsize>,
}
struct TestSession {
    state: RecordingState,
    drops: Arc<AtomicUsize>,
}
impl Drop for TestSession {
    fn drop(&mut self) {
        self.drops.fetch_add(1, Ordering::SeqCst);
    }
}
impl RecordingDriver for TestRecorder {
    fn support(&self) -> RecordingSupport {
        RecordingSupport {
            capture: true,
            pause: true,
        }
    }
    fn start(&self) -> DriverResult<Box<dyn RecordingSession>> {
        Ok(Box::new(TestSession {
            state: RecordingState::Recording,
            drops: self.drops.clone(),
        }))
    }
}
impl RecordingSession for TestSession {
    fn state(&self) -> RecordingState {
        self.state
    }
    fn pause(&mut self) -> DriverResult<()> {
        self.state = RecordingState::Paused;
        Ok(())
    }
    fn resume(&mut self) -> DriverResult<()> {
        self.state = RecordingState::Recording;
        Ok(())
    }
    fn finish(&mut self) -> DriverResult<Box<dyn Document>> {
        self.state = RecordingState::Finished;
        Ok(document(Arc::new(AtomicUsize::new(0)), false))
    }
    fn cancel(&mut self) -> DriverResult<()> {
        self.state = RecordingState::Finished;
        Ok(())
    }
}
#[test]
fn interchangeable_recording_driver_preserves_artifact_on_failed_archive() {
    let (_dir, store, target) = workspace();
    let drops = Arc::new(AtomicUsize::new(0));
    let mut service = RecordingService::new(Box::new(TestRecorder {
        drops: drops.clone(),
    }));
    service.start().unwrap();
    assert!(service.start().is_err());
    service.pause().unwrap();
    assert!(service.pause().is_err());
    service.resume().unwrap();
    service.finish().unwrap();
    assert_eq!(drops.load(Ordering::SeqCst), 1); // microphone released before archiving
    assert_eq!(service.state(), Some(RecordingState::Finished));
    assert!(service.archive(&store, &target, "../invalid").is_err());
    assert!(service.start().is_err());
    let id = service.archive(&store, &target, "录音.txt").unwrap();
    assert_eq!(
        std::fs::read(store.material_path(&id).unwrap()).unwrap(),
        b"provider bytes"
    );
    assert_eq!(service.state(), None);
    service.start().unwrap();
    service.cancel().unwrap();
    assert_eq!(drops.load(Ordering::SeqCst), 2);
}
#[test]
fn dropping_service_releases_active_microphone() {
    let drops = Arc::new(AtomicUsize::new(0));
    let mut service = RecordingService::new(Box::new(TestRecorder {
        drops: drops.clone(),
    }));
    service.start().unwrap();
    drop(service);
    assert_eq!(drops.load(Ordering::SeqCst), 1);
}
#[test]
fn unsupported_capture_returns_typed_error_without_a_session() {
    let mut service = RecordingService::new(Box::new(UnavailableRecording));
    assert_eq!(
        service.start().unwrap_err().kind,
        DriverErrorKind::Unsupported
    );
    assert_eq!(service.state(), None);
}
