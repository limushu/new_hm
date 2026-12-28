//! Printing is an explicit handoff of an inspected set of case materials.
//! Paths stay local. Only one pending confirmation is kept per desktop.
use crate::workspace::WorkspaceCell;
use hm_runtime::platform::{DriverError, DriverResult, MaterialPrintDriver};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::File,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct PrintFile {
    id: String,
    name: String,
    digest: String,
    available: bool,
}
#[derive(Serialize)]
pub struct PrintPlan {
    printer: String,
    files: Vec<PrintFile>,
}
#[derive(Serialize)]
pub struct PrintReceipt {
    id: String,
    submitted: bool,
}
struct Pending {
    owner: String,
    case_id: String,
    printer: String,
    files: Vec<PrintFile>,
}

#[derive(Default)]
pub struct PrintSession(Mutex<Option<Pending>>);

fn changed() -> DriverError {
    DriverError::invalid_state("material_print_changed")
}
fn resolve(workspace: &WorkspaceCell, case_id: &str, id: &str) -> DriverResult<(String, PathBuf)> {
    let store = workspace.lock()?;
    let item = store.material(id).map_err(|_| changed())?;
    if item.case_id != case_id || item.kind != "file" {
        return Err(changed());
    }
    let path = store.material_path(id).map_err(|_| changed())?;
    Ok((item.name, path))
}
fn printable(name: &str, path: &Path, driver: &dyn MaterialPrintDriver) -> bool {
    let Some(extension) = path.extension().and_then(|s| s.to_str()) else {
        return false;
    };
    let ext = extension.to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "doc"
            | "docx"
            | "xls"
            | "xlsx"
            | "ppt"
            | "pptx"
            | "rtf"
            | "txt"
            | "wps"
            | "et"
            | "dps"
            | "odt"
            | "ods"
            | "odp"
            | "csv"
    ) && Path::new(name)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case(extension))
        && driver.supports_print(&ext)
}
fn digest(mut file: &File) -> DriverResult<String> {
    let mut hash = Sha256::new();
    if std::io::copy(&mut file, &mut hash).map_err(|_| changed())? == 0 {
        return Err(changed());
    }
    Ok(format!("{:x}", hash.finalize()))
}

impl PrintSession {
    fn lock(&self) -> DriverResult<MutexGuard<'_, Option<Pending>>> {
        self.0
            .try_lock()
            .map_err(|_| DriverError::invalid_state("material_print_busy"))
    }

    pub fn prepare(
        &self,
        workspace: &WorkspaceCell,
        driver: &dyn MaterialPrintDriver,
        owner: String,
        case_id: String,
        ids: Vec<String>,
    ) -> DriverResult<PrintPlan> {
        let mut pending = self.lock()?;
        *pending = None;
        if ids.is_empty()
            || ids.len() > 500
            || ids.iter().collect::<HashSet<_>>().len() != ids.len()
        {
            return Err(DriverError::invalid_state("material_print_invalid"));
        }
        let printer = driver.default_printer()?;
        let mut files = Vec::with_capacity(ids.len());
        for id in ids {
            let (name, path) = resolve(workspace, &case_id, &id)?;
            let available = printable(&name, &path, driver);
            let digest = if available {
                digest(&File::open(path).map_err(|_| changed())?)?
            } else {
                String::new()
            };
            files.push(PrintFile {
                id,
                name,
                digest,
                available,
            });
        }
        *pending = Some(Pending {
            owner,
            case_id,
            printer: printer.clone(),
            files: files.iter().filter(|f| f.available).cloned().collect(),
        });
        Ok(PrintPlan { printer, files })
    }

    pub fn submit(
        &self,
        workspace: &WorkspaceCell,
        driver: &dyn MaterialPrintDriver,
        owner: impl Fn() -> DriverResult<String>,
        case_id: &str,
        printer: &str,
        files: Vec<PrintFile>,
    ) -> DriverResult<Vec<PrintReceipt>> {
        let mut pending = self.lock()?;
        // Consume even on failure. A retry always starts with another review.
        let plan = pending.take().ok_or_else(changed)?;
        if files.is_empty()
            || plan.case_id != case_id
            || plan.owner != owner()?
            || printer != plan.printer
            || files != plan.files
            || driver.default_printer()? != printer
        {
            return Err(changed());
        }
        // Check every item before dispatching the first. Keep the file handles
        // pinned, without holding the workspace mutex during hashing or OS I/O.
        let mut checked = Vec::with_capacity(files.len());
        for file in files {
            let (name, path) = resolve(workspace, case_id, &file.id)?;
            if name != file.name || !printable(&name, &path, driver) {
                return Err(changed());
            }
            let handle = driver.pin(&path).map_err(|_| changed())?;
            if digest(&handle)? != file.digest {
                return Err(changed());
            }
            checked.push((file, path, handle));
        }
        // A late user switch, trash operation or device error after a partial
        // submission must not make the client retry already dispatched items.
        let mut receipts = Vec::with_capacity(checked.len());
        for (file, path, _pin) in checked {
            let submitted = owner().is_ok_and(|current| current == plan.owner)
                && resolve(workspace, case_id, &file.id)
                    .is_ok_and(|(name, live)| name == file.name && live == path)
                && driver.submit(&path, printer).is_ok();
            receipts.push(PrintReceipt {
                id: file.id,
                submitted,
            });
        }
        Ok(receipts)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use hm_core::{MaterialTarget, Store};

    #[derive(Default)]
    struct FakeDriver {
        sent: Mutex<Vec<Vec<u8>>>,
        printer: Mutex<String>,
    }
    impl MaterialPrintDriver for FakeDriver {
        fn default_printer(&self) -> DriverResult<String> {
            Ok(self.printer.lock().unwrap().clone())
        }
        fn supports_print(&self, ext: &str) -> bool {
            ext != "rtf"
        }
        fn pin(&self, path: &Path) -> DriverResult<File> {
            Ok(File::open(path)?)
        }
        fn submit(&self, path: &Path, printer: &str) -> DriverResult<()> {
            assert_eq!(printer, "测试设备");
            let mut sent = self.sent.lock().unwrap();
            sent.push(std::fs::read(path)?);
            if sent.len() == 2 {
                return Err(DriverError::invalid_state("material_print_failed"));
            }
            Ok(())
        }
    }
    const CASE: &str = "af46b9c9-2e64-45b8-b8ea-023798e70191";
    fn fixture() -> (tempfile::TempDir, WorkspaceCell, FakeDriver, Vec<String>) {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::open(&root.path().join("case.db")).unwrap();
        store.seed_example(CASE).unwrap();
        let target = MaterialTarget {
            case_id: CASE.into(),
            proceeding_id: None,
            stage_id: None,
            parent_id: None,
            record_id: None,
        };
        let ids = ["甲.DOCX", "乙.doc", "无关联.rtf", "无打印动作.zip"]
            .into_iter()
            .map(|name| {
                store
                    .import_reader(&target, name, &mut name.as_bytes())
                    .unwrap()
            })
            .collect();
        let driver = FakeDriver::default();
        *driver.printer.lock().unwrap() = "测试设备".into();
        (root, WorkspaceCell::new(store, || {}), driver, ids)
    }

    #[test]
    fn review_limits_the_handoff_to_the_exact_eligible_subset_once() {
        let (_root, db, driver, ids) = fixture();
        let session = PrintSession::default();
        let plan = session
            .prepare(&db, &driver, "local".into(), CASE.into(), ids.clone())
            .unwrap();
        assert!(driver.sent.lock().unwrap().is_empty());
        assert_eq!(
            plan.files.iter().map(|f| f.available).collect::<Vec<_>>(),
            [true, true, false, false]
        );
        let submit =
            |files| session.submit(&db, &driver, || Ok("local".into()), CASE, "测试设备", files);
        assert!(submit(plan.files).is_err());
        assert!(driver.sent.lock().unwrap().is_empty());

        let plan = session
            .prepare(&db, &driver, "local".into(), CASE.into(), ids.clone())
            .unwrap();
        let eligible: Vec<_> = plan.files.into_iter().filter(|f| f.available).collect();
        let out = submit(eligible.clone()).unwrap();
        assert_eq!(out.len(), 2);
        assert!(out[0].submitted);
        assert_eq!(out[0].id, ids[0]);
        assert!(!out[1].submitted);
        assert_eq!(out[1].id, ids[1]);
        assert!(submit(eligible).is_err());
        let sent = driver.sent.lock().unwrap();
        assert_eq!(sent.as_slice(), ["甲.DOCX".as_bytes(), "乙.doc".as_bytes()]);
    }

    #[test]
    fn invalid_or_changed_selections_never_start_printing() {
        let (_root, db, driver, ids) = fixture();
        let session = PrintSession::default();
        let prepare =
            |case: &str, ids| session.prepare(&db, &driver, "local".into(), case.into(), ids);
        assert!(prepare(CASE, vec![]).is_err());
        assert!(prepare(CASE, vec![ids[0].clone(); 2]).is_err());
        assert!(prepare("other", ids.clone()).is_err());
        let review = || prepare(CASE, ids[..2].to_vec()).unwrap().files;
        let submit =
            |files| session.submit(&db, &driver, || Ok("local".into()), CASE, "测试设备", files);
        let mut files = review();
        files[0].digest.clear();
        assert!(submit(files).is_err());
        let files = review();
        assert!(session
            .submit(&db, &driver, || Ok("other".into()), CASE, "测试设备", files)
            .is_err());
        let files = review();
        *driver.printer.lock().unwrap() = "changed".into();
        assert!(submit(files).is_err());
        *driver.printer.lock().unwrap() = "测试设备".into();
        let files = review();
        let second = db.lock().unwrap().material_path(&ids[1]).unwrap();
        std::fs::write(second, "丙.doc").unwrap();
        assert!(submit(files).is_err());
        let files = review();
        db.lock().unwrap().trash_item("material", &ids[1]).unwrap();
        assert!(submit(files).is_err());
        assert!(driver.sent.lock().unwrap().is_empty());
    }
}
