//! A generated document remains in its workspace. Archive only the exact
//! version selected by the user, without asking a model to regenerate it.
use super::super::{err, expired, extension, supported};
use crate::{
    errors::core_error,
    model_chat::{documents, workspace::Relative},
    workspace::WorkspaceCell,
};
use hm_runtime::platform::{DriverError, DriverResult};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::Read,
    path::{Path, PathBuf},
};

/// Limit the local copy buffer independently of any text or model limits.
const MAX_BYTES: u64 = 256 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Artifact {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub sha256: String,
}

fn invalid() -> DriverError {
    err("agent_workspace_path")
}

fn relative(root: &Path, input: &str, document: bool) -> DriverResult<String> {
    let path = if input
        .get(..5)
        .is_some_and(|s| s.eq_ignore_ascii_case("file:"))
    {
        let url = url::Url::parse(input).map_err(|_| invalid())?;
        if url.host_str().is_some() || url.query().is_some() || url.fragment().is_some() {
            return Err(invalid());
        }
        url.to_file_path().map_err(|_| invalid())?
    } else {
        PathBuf::from(input.replace('\\', "/"))
    };
    let path = if path.is_absolute() {
        path.strip_prefix(root).map_err(|_| invalid())?
    } else {
        &path
    };
    let text = path.to_str().ok_or_else(invalid)?.replace('\\', "/");
    let text = text.strip_prefix("./").unwrap_or(&text);
    // Reuse workspace component checks (including hidden files, device names,
    // streams and parent traversal), with a separate document format policy.
    Relative::parse(text, true)?;
    if document {
        check_document(text)?;
    }
    Ok(text.to_owned())
}

pub fn check_document(text: &str) -> DriverResult<()> {
    let ext = extension(text);
    if text.is_empty()
        || text
            .split('/')
            .any(|s| s.eq_ignore_ascii_case("node_modules"))
        || text
            .rsplit('/')
            .next()
            .is_some_and(|s| s.eq_ignore_ascii_case("SKILL.md"))
    {
        return Err(invalid());
    }
    if !supported(&ext)
        && !matches!(
            ext.as_str(),
            "markdown"
                | "odt"
                | "ods"
                | "odp"
                | "png"
                | "jpg"
                | "jpeg"
                | "gif"
                | "webp"
                | "tif"
                | "tiff"
                | "bmp"
                | "heic"
        )
    {
        return Err(err("agent_source_format"));
    }
    Ok(())
}

pub(super) fn ordinary(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Includes directory junctions as well as symbolic links.
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.is_file() && meta.nlink() != 1 {
            return false;
        }
    }
    !meta.is_symlink()
}

// Hash large deliverables in chunks. Only export and archive need a byte copy.
pub(super) fn digest(
    file: &File,
    size: u64,
    mut output: Option<&mut Vec<u8>>,
) -> DriverResult<String> {
    let mut input = file.take(size + 1);
    let mut remaining = size;
    let mut sha = Sha256::new();
    let mut chunk = [0u8; 64 * 1024];
    loop {
        let count = input.read(&mut chunk).map_err(|_| expired())?;
        if count == 0 {
            break;
        }
        remaining = remaining.checked_sub(count as u64).ok_or_else(expired)?;
        sha.update(&chunk[..count]);
        if let Some(bytes) = &mut output {
            bytes.extend_from_slice(&chunk[..count]);
        }
    }
    if remaining != 0 {
        return Err(expired());
    }
    Ok(format!("{:x}", sha.finalize()))
}

pub(super) fn snapshot(
    root: &Path,
    input: &str,
    verify: impl Fn(&File) -> DriverResult<()>,
    output: Option<&mut Vec<u8>>,
    document: bool,
) -> DriverResult<Artifact> {
    let path = relative(root, input, document)?;
    let name = path.rsplit('/').next().ok_or_else(invalid)?.to_owned();
    let source = root.join(&path);
    let ancestors = source
        .ancestors()
        .take_while(|p| p.starts_with(root))
        .collect::<Vec<_>>();
    for ancestor in ancestors.into_iter().rev() {
        let meta = fs::symlink_metadata(ancestor).map_err(|_| expired())?;
        let right_type = if ancestor == source {
            meta.is_file()
        } else {
            meta.is_dir()
        };
        if !ordinary(&meta) || !right_type {
            return Err(invalid());
        }
    }
    let base = root.canonicalize().map_err(|_| expired())?;
    let canonical = source.canonicalize().map_err(|_| expired())?;
    if !canonical.starts_with(&base) {
        return Err(invalid());
    }
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Open a reparse point itself and exclude other writers during the copy.
        opts.share_mode(1).custom_flags(0x0020_0000);
    }
    let file = opts.open(&source).map_err(|_| expired())?;
    let before = file.metadata().map_err(|_| expired())?;
    if !ordinary(&before) || !before.is_file() {
        return Err(invalid());
    }
    verify(&file)?;
    if before.len() > MAX_BYTES {
        return Err(err("agent_artifact_too_large"));
    }
    let sha256 = digest(&file, before.len(), output)?;
    let after = fs::symlink_metadata(&source).map_err(|_| expired())?;
    if before.len() != after.len()
        || before.modified().ok() != after.modified().ok()
        || !ordinary(&after)
        || source.canonicalize().map_err(|_| expired())? != canonical
    {
        return Err(expired());
    }
    Ok(Artifact {
        path,
        name,
        size: before.len(),
        sha256,
    })
}

pub fn inspect(
    root: &Path,
    path: &str,
    verify: impl Fn(&File) -> DriverResult<()>,
) -> DriverResult<Artifact> {
    snapshot(root, path, verify, None, true)
}

pub fn read(
    root: &Path,
    expected: &Artifact,
    verify: impl Fn(&File) -> DriverResult<()>,
) -> DriverResult<Vec<u8>> {
    let mut bytes = Vec::new();
    let current = snapshot(root, &expected.path, verify, Some(&mut bytes), true)?;
    if &current != expected {
        return Err(expired());
    }
    Ok(bytes)
}

/// Preview only the inspected version, using the same checks as archive and export.
pub fn preview_word(
    root: &Path,
    expected: &Artifact,
    verify: impl Fn(&File) -> DriverResult<()>,
) -> DriverResult<crate::documents::WordSnapshot> {
    let format = crate::documents::WordFormat::from_name(&expected.name)?;
    let bytes = read(root, expected, |file| {
        verify(file)?;
        format.check_size(file.metadata()?.len())
    })?;
    format.preview(&bytes)
}

#[derive(Debug)]
pub struct Archived {
    pub material: String,
    pub name: String,
}

/// Recheck ownership after reading the file. Check the approved destination
/// and commit under one workspace lock, just like a confirmed batch.
pub fn archive(
    workspace: &WorkspaceCell,
    case: &str,
    approved_title: &str,
    root: &Path,
    expected: &Artifact,
    verify: impl Fn(&File) -> DriverResult<()>,
    check_owner: impl FnOnce() -> DriverResult<()>,
) -> DriverResult<Archived> {
    let dest = super::filing::Destination::confirmed(case, approved_title)?;
    let bytes = read(root, expected, verify)?;
    check_owner()?;
    let store = workspace.lock()?;
    dest.check(&store)
        .map_err(|_| err("model_thread_changed"))?;
    let material = archive_bytes(&store, &documents::target(case), expected, &bytes)?;
    // Use the store's disambiguated name. Never retry an already committed
    // write merely because its display name could not be read.
    let name = store
        .material(&material)
        .map(|m| m.name)
        .unwrap_or_else(|_| expected.name.clone());
    Ok(Archived { material, name })
}

pub(super) fn archive_bytes(
    store: &hm_core::Store,
    target: &hm_core::MaterialTarget,
    expected: &Artifact,
    mut bytes: &[u8],
) -> DriverResult<String> {
    // Keep prior receipt IDs for top-level files. The same document can also
    // exist in different case folders without merging those distinct entries.
    let case = &target.case_id;
    let id = documents::material_id(
        case,
        target.parent_id.as_ref().unwrap_or(case),
        &format!("artifact/{}/{}", expected.name, expected.sha256),
    )?;
    let id = store
        .import_reader_with_id(target, &expected.name, &mut bytes, &id)
        .map_err(core_error)?;
    let path = store.material_path(&id).map_err(core_error)?;
    if digest(&File::open(path)?, expected.size, None)? != expected.sha256 {
        return Err(expired());
    }
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::super::{copy_material, pin_material};
    use super::*;
    use std::io::Seek;

    #[test]
    fn archive_roundtrip_is_case_scoped_and_version_checked() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = hm_core::Store::open(&dir.path().join("case.db")).unwrap();
        let case = "af46b9c9-2e64-45b8-b8ea-023798e70191";
        store.seed_example(case).unwrap();
        let cell = WorkspaceCell::new(store, || {});
        let root = dir.path().join("work");
        fs::create_dir(&root).unwrap();
        let name = "测试 成品.docx";
        let file = root.join(name);
        let bytes = ["正文".repeat(50000), "末段核对".to_owned()]
            .concat()
            .into_bytes();
        fs::write(&file, &bytes).unwrap();
        let first = inspect(&root, name, |_| Ok(())).unwrap();
        let title = cell.lock().unwrap().case_header(case).unwrap().item.title;
        let save = |item: &Artifact| {
            archive(&cell, case, &title, &root, item, |_| Ok(()), || Ok(())).map(|r| r.material)
        };
        let count = cell.lock().unwrap().case_files(case).unwrap().len();
        assert!(archive(
            &cell,
            case,
            "过期的案名",
            &root,
            &first,
            |_| Ok(()),
            || Ok(())
        )
        .is_err());
        assert!(archive(
            &cell,
            case,
            &title,
            &root,
            &first,
            |_| Ok(()),
            || Err(err("sync_account_changed"))
        )
        .is_err());
        assert_eq!(cell.lock().unwrap().case_files(case).unwrap().len(), count);
        let id = save(&first).unwrap();
        assert_eq!(id, save(&first).unwrap());
        let material = cell.lock().unwrap().material_path(&id).unwrap();
        assert_eq!(fs::read(&material).unwrap(), bytes);
        assert!(pin_material(&cell, "cf5362a0-3beb-405a-9cbe-a9f3c466a2ce", &id).is_err());
        let pin = pin_material(&cell, case, &id).unwrap();
        fs::write(&file, vec![65u8; bytes.len()]).unwrap();
        assert!(save(&first).is_err());
        let changed = inspect(&root, name, |_| Ok(())).unwrap();
        let second = save(&changed).unwrap();
        assert_ne!(id, second);
        fs::rename(&file, root.join("移动后.docx")).unwrap();
        assert!(save(&changed).is_err());
        assert_eq!(fs::read(&material).unwrap(), bytes);
        let mut copy = tempfile::tempfile().unwrap();
        copy_material(&cell, case, &pin, &mut copy).unwrap();
        assert_eq!(fs::read(&material).unwrap(), bytes);
        let mut back = Vec::new();
        copy.rewind().unwrap();
        copy.read_to_end(&mut back).unwrap();
        assert_eq!(back, bytes);
    }
}
