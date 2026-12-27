//! Confirm an explicit destination and a fixed set of original versions together.
//! No change to the active session's case or to the source filesystem.
use super::{
    artifact::{self, Artifact},
    err, expired,
};
use crate::{
    errors::core_error,
    model_chat::{documents, workspace::Relative},
    workspace::WorkspaceCell,
};
use hm_core::{CreateCase, Store};
use hm_runtime::platform::DriverResult as Result;
use std::{
    collections::HashMap,
    fs::{self, File},
    path::{Path, PathBuf},
};
use uuid::Uuid;

#[derive(Debug)]
pub struct Destination {
    id: String,
    title: String,
    create: Option<String>,
}

impl Destination {
    pub fn new_case(workspace: &WorkspaceCell, title: &str, kind: &str) -> Result<Self> {
        let title = title.trim();
        if title.is_empty()
            || title.chars().count() > 120
            || title.chars().any(char::is_control)
            || !matches!(kind, "civil" | "other")
        {
            return Err(err("research_arguments_invalid"));
        }
        let target = Self {
            id: Uuid::new_v4().to_string(),
            title: title.to_owned(),
            create: Some(kind.to_owned()),
        };
        target.check(&*workspace.lock()?)?;
        Ok(target)
    }

    pub fn existing(workspace: &WorkspaceCell, id: &str) -> Result<Self> {
        if Uuid::parse_str(id).map_or(true, |id| id.is_nil()) {
            return Err(err(
                "请用 workspace 查询目标案件的 case_id，或用 create_case 新建案件",
            ));
        }
        let title = workspace
            .lock()?
            .case_header(id)
            .map_err(core_error)?
            .item
            .title;
        Ok(Self {
            id: id.to_owned(),
            title,
            create: None,
        })
    }

    pub(super) fn confirmed(case: &str, title: &str) -> Result<Self> {
        if Uuid::parse_str(case).map_or(true, |id| id.is_nil()) || title.trim().is_empty() {
            return Err(err("model_thread_changed"));
        }
        Ok(Self {
            id: case.to_owned(),
            title: title.to_owned(),
            create: None,
        })
    }

    pub(super) fn check(&self, store: &Store) -> Result<()> {
        if self.create.is_some() {
            if store
                .case_index()
                .map_err(core_error)?
                .iter()
                .any(|(_, name)| name.trim().eq_ignore_ascii_case(&self.title))
            {
                return Err(err(
                    "已有同名案件，未新建。请用 workspace 核对目标案件，再用其 case_id 归档",
                ));
            }
        } else if store.case_header(&self.id).map_err(core_error)?.item.title != self.title {
            return Err(err("目标案件已变更，请重新核对"));
        }
        Ok(())
    }

    pub fn title(&self) -> &str {
        &self.title
    }
    pub fn id(&self) -> &str {
        &self.id
    }
    pub fn case_type(&self) -> Option<&str> {
        self.create.as_deref()
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct Batch {
    root: PathBuf,
    single: Option<String>,
    files: Vec<Artifact>,
}

fn invalid() -> hm_runtime::platform::DriverError {
    err("agent_workspace_path")
}

impl Batch {
    // The platform pins the permitted root and verifies every opened file handle.
    pub fn inspect(
        root: &Path,
        single: Option<String>,
        verify: &impl Fn(&File) -> Result<()>,
    ) -> Result<Self> {
        let mut batch = Self {
            root: root.to_owned(),
            single: single.clone(),
            files: vec![],
        };
        if let Some(name) = single {
            batch.push(&name, verify)?;
        } else {
            batch.scan(root, verify)?;
        }
        if batch.files.is_empty() {
            return Err(err("未找到可归档的文件，未写入案件"));
        }
        batch.files.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(batch)
    }

    pub fn files(&self) -> &[Artifact] {
        &self.files
    }

    fn push(&mut self, name: &str, verify: &impl Fn(&File) -> Result<()>) -> Result<()> {
        if self.files.len() >= 500 {
            return Err(err("单次最多归档 500 份材料，请分目录导入"));
        }
        self.files
            .push(artifact::snapshot(&self.root, name, verify, None, false)?);
        Ok(())
    }

    fn scan(&mut self, path: &Path, verify: &impl Fn(&File) -> Result<()>) -> Result<()> {
        if !artifact::ordinary(&fs::symlink_metadata(path)?) {
            return Err(invalid());
        }
        for entry in fs::read_dir(path)? {
            let path = entry?.path();
            let name = path
                .strip_prefix(&self.root)
                .map_err(|_| invalid())?
                .to_str()
                .ok_or_else(invalid)?
                .replace('\\', "/");
            let meta = fs::symlink_metadata(&path)?;
            if !artifact::ordinary(&meta) {
                return Err(invalid());
            }
            Relative::parse(&name, true)?;
            if meta.is_dir() {
                self.scan(&path, verify)?;
            } else if meta.is_file() {
                self.push(&name, verify)?;
            } else {
                return Err(invalid());
            }
        }
        Ok(())
    }
}

#[derive(Debug)]
pub struct Receipt {
    pub case_id: String,
    pub title: String,
    pub created: bool,
    pub materials: Vec<String>,
    pub failures: Vec<(String, String)>,
}

fn store_file(
    store: &Store,
    case: &str,
    folders: &mut HashMap<(Option<String>, String), String>,
    item: &Artifact,
    bytes: &[u8],
) -> Result<String> {
    let mut target = documents::target(case);
    if let Some((parent, _)) = item.path.rsplit_once('/') {
        for name in parent.split('/') {
            let key = (target.parent_id.clone(), name.to_owned());
            let id = match folders.get(&key) {
                Some(id) => id.clone(),
                None => {
                    let id = store
                        .create_material_folder(target.clone(), name)
                        .map_err(core_error)?;
                    folders.insert(key, id.clone());
                    id
                }
            };
            target.parent_id = Some(id);
        }
    }
    artifact::archive_bytes(store, &target, item, bytes)
}

/// Called only with the destination and manifest that were shown to the user.
/// Preflight the entire set again before the first durable write.
pub fn commit(
    workspace: &WorkspaceCell,
    dest: Destination,
    batch: Option<Batch>,
    verify: impl Fn(&File) -> Result<()>,
    check_owner: impl Fn() -> Result<()>,
) -> Result<Receipt> {
    if let Some(batch) = &batch {
        if Batch::inspect(&batch.root, batch.single.clone(), &verify)? != *batch {
            return Err(expired());
        }
    }
    check_owner()?;
    let mut store = workspace.lock()?;
    dest.check(&store)?;
    let mut folders = HashMap::new();
    if let Some(kind) = &dest.create {
        store
            .create_case(CreateCase {
                id: dest.id.clone(),
                title: dest.title.clone(),
                case_type: kind.clone(),
                status_id: "not_started".into(),
                tags: None,
            })
            .map_err(core_error)?;
    } else if batch.as_ref().is_some_and(|b| b.single.is_none()) {
        for row in store.materials().map_err(core_error)? {
            if row.case_id == dest.id
                && row.deleted_at.is_none()
                && row.kind == "folder"
                && row.proceeding_id.is_none()
            {
                folders.insert((row.parent_id, row.name), row.id);
            }
        }
    }
    let mut receipt = Receipt {
        case_id: dest.id,
        title: dest.title,
        created: dest.create.is_some(),
        materials: vec![],
        failures: vec![],
    };
    if let Some(batch) = batch {
        for file in batch.files {
            let result = (|| {
                let mut bytes = Vec::new();
                let current =
                    artifact::snapshot(&batch.root, &file.path, &verify, Some(&mut bytes), false)?;
                if current != file {
                    return Err(expired());
                }
                store_file(&store, &receipt.case_id, &mut folders, &file, &bytes)
            })();
            match result {
                Ok(id) => receipt.materials.push(id),
                Err(e) => receipt.failures.push((file.path, e.code)),
            }
        }
    }
    Ok(receipt)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model_chat::resources::harness::WorkspaceQuery;

    fn snapshot(dir: &Path) -> Batch {
        Batch::inspect(dir, None, &|_| Ok(())).unwrap()
    }

    #[test]
    fn create_from_another_case_preserves_originals_folders_and_retry_ids() {
        let temp = tempfile::tempdir().unwrap();
        let mut store = Store::open(&temp.path().join("workspace.db")).unwrap();
        let active = Uuid::new_v4().to_string();
        store.seed_example(&active).unwrap();
        let old = store.case_files(&active).unwrap().len();
        let workspace = WorkspaceCell::new(store, || {});
        let root = temp.path().join("一审 案件");
        let mut files = HashMap::new();
        for folder in ["委托手续", "庭审笔录"] {
            fs::create_dir_all(root.join(folder).join("附件")).unwrap();
            for index in 0..11 {
                let key = format!("{folder}/附件/材料{index}.txt");
                let content = format!("{}末段 {key}", "样本".repeat(50000)).into_bytes();
                fs::write(root.join(&key), &content).unwrap();
                files.insert(key, content);
            }
        }
        let dest = Destination::new_case(&workspace, "甲诉乙", "civil").unwrap();
        let reviewed = snapshot(&root);
        let names = reviewed
            .files()
            .iter()
            .map(|file| file.path.clone())
            .collect::<Vec<_>>();
        let receipt = commit(&workspace, dest, Some(reviewed), |_| Ok(()), || Ok(())).unwrap();
        assert!(receipt.created && receipt.failures.is_empty());
        assert_eq!(receipt.materials.len(), 22);
        assert_ne!(receipt.case_id, active);
        assert!(Destination::new_case(&workspace, " 甲诉乙 ", "civil").is_err());
        let query: WorkspaceQuery =
            serde_json::from_str(r#"{"area":"cases","query":"甲诉乙"}"#).unwrap();
        let rows = query.read(&workspace, &active).unwrap();
        assert_eq!(rows["rows"][0]["case_id"], receipt.case_id);
        let again = commit(
            &workspace,
            Destination::existing(&workspace, &receipt.case_id).unwrap(),
            Some(snapshot(&root)),
            |_| Ok(()),
            || Ok(()),
        )
        .unwrap();
        assert!(!again.created);
        assert_eq!(again.materials, receipt.materials);
        let store = workspace.lock().unwrap();
        assert_eq!(store.case_files(&active).unwrap().len(), old);
        assert_eq!(store.case_files(&receipt.case_id).unwrap().len(), 22);
        assert_eq!(
            store
                .materials()
                .unwrap()
                .iter()
                .filter(|m| m.case_id == receipt.case_id && m.kind == "folder")
                .count(),
            4
        );
        for (id, path) in receipt.materials.iter().zip(names) {
            let entry = store.material(id).unwrap();
            let parent = store.material(&entry.parent_id.unwrap()).unwrap();
            let folder = store.material(&parent.parent_id.unwrap()).unwrap();
            assert_eq!(
                path,
                format!("{}/{}/{}", folder.name, parent.name, entry.name)
            );
            assert_eq!(fs::read(root.join(&path)).unwrap(), files[&path]);
            assert_eq!(
                fs::read(store.material_path(id).unwrap()).unwrap(),
                files[&path]
            );
        }
    }

    #[test]
    fn stale_folder_owner_or_destination_does_not_create_an_empty_case() {
        let temp = tempfile::tempdir().unwrap();
        let workspace = WorkspaceCell::new(
            Store::open(&temp.path().join("workspace.db")).unwrap(),
            || {},
        );
        let root = temp.path().join("资料");
        fs::create_dir(&root).unwrap();
        assert!(Batch::inspect(&root, None, &|_| Ok(())).is_err());
        fs::write(root.join("甲.txt"), b"first").unwrap();
        fs::write(root.join("乙.txt"), b"second").unwrap();
        let make = || Destination::new_case(&workspace, "独立样案", "other").unwrap();
        let batch = snapshot(&root);
        fs::write(root.join("乙.txt"), b"SECOND").unwrap();
        assert!(commit(&workspace, make(), Some(batch), |_| Ok(()), || Ok(())).is_err());
        let batch = snapshot(&root);
        fs::write(root.join("新附件.txt"), b"new").unwrap();
        assert!(commit(&workspace, make(), Some(batch), |_| Ok(()), || Ok(())).is_err());
        assert!(commit(
            &workspace,
            make(),
            None,
            |_| Ok(()),
            || Err(err("sync_account_changed"))
        )
        .is_err());
        assert!(workspace.lock().unwrap().case_index().unwrap().is_empty());
        let race = make();
        let receipt = commit(&workspace, make(), None, |_| Ok(()), || Ok(())).unwrap();
        assert!(receipt.created && receipt.materials.is_empty());
        assert!(commit(
            &workspace,
            race,
            Some(snapshot(&root)),
            |_| Ok(()),
            || Ok(())
        )
        .is_err());
        assert!(Destination::existing(&workspace, &Uuid::nil().to_string()).is_err());
        let dest = Destination::existing(&workspace, &receipt.case_id).unwrap();
        workspace
            .lock()
            .unwrap()
            .update_case(hm_core::UpdateCase {
                id: receipt.case_id.clone(),
                title: "目标已变更".into(),
                case_type: "other".into(),
                status_id: "not_started".into(),
                tags: None,
            })
            .unwrap();
        assert!(commit(
            &workspace,
            dest,
            Some(snapshot(&root)),
            |_| Ok(()),
            || Ok(())
        )
        .is_err());
        assert!(workspace
            .lock()
            .unwrap()
            .case_files(&receipt.case_id)
            .unwrap()
            .is_empty());
    }
}
