//! Keep Windows directory identities and share flags behind the local filesystem contract.
use hm_runtime::platform::{DriverError, DriverResult as Result, PinnedDirectory};
fn error(code: &str) -> DriverError {
    DriverError::invalid_state(code)
}
use std::{
    ffi::OsString,
    fs::{File, OpenOptions},
    os::windows::{
        ffi::OsStringExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Path, PathBuf, Prefix},
};

use windows_sys::Win32::Storage::FileSystem::{
    GetFileInformationByHandle, GetFinalPathNameByHandleW, BY_HANDLE_FILE_INFORMATION,
    FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_SYSTEM,
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_NAME_NORMALIZED,
    FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, VOLUME_NAME_DOS,
};

fn invalid() -> DriverError {
    error("agent_workspace_path")
}

// Pin directory identities against moves for the duration of each operation.
// Reject junctions before opening their children. This also covers a swapped
// account or case directory above the actual working directory.
struct Root {
    base: PathBuf,
    _pins: Vec<File>,
}
impl Root {
    fn pin(path: &Path) -> Result<Self> {
        if !path.is_absolute() {
            return Err(invalid());
        }
        let mut pins = Vec::new();
        let dirs = path
            .ancestors()
            .filter(|p| p.parent().is_some())
            .collect::<Vec<_>>();
        for folder in dirs.into_iter().rev() {
            let handle = OpenOptions::new()
                .access_mode(FILE_READ_ATTRIBUTES)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(folder)
                .map_err(|_| error("agent_source_changed"))?;
            let md = handle.metadata()?;
            if !md.is_dir() || md.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Err(invalid());
            }
            pins.push(handle);
        }
        Ok(Self {
            base: path.canonicalize()?,
            _pins: pins,
        })
    }
}

impl PinnedDirectory for Root {
    fn base(&self) -> &Path {
        &self.base
    }
    fn create(&self, path: &Path) -> Result<File> {
        if path.parent().ok_or_else(invalid)?.canonicalize()? != self.base {
            return Err(invalid());
        }
        let file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(path)?;
        self.check(&file)?;
        Ok(file)
    }
    fn shared(&self, path: &Path) -> Result<File> {
        let file = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        self.check(&file)?;
        Ok(file)
    }
    fn attributes(&self, path: &Path) -> Result<File> {
        let file = OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .map_err(|_| error("agent_source_changed"))?;
        self.check(&file)?;
        Ok(file)
    }
    fn check(&self, file: &File) -> Result<()> {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: the File owns the live handle and the output struct is writable.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
            || info.nNumberOfLinks != 1
            || info.dwFileAttributes
                & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM | FILE_ATTRIBUTE_REPARSE_POINT)
                != 0
        {
            return Err(invalid());
        }
        let mut path = vec![0u16; 32768];
        // SAFETY: the supplied count is the writable buffer length in UTF-16 units.
        let n = unsafe {
            GetFinalPathNameByHandleW(
                file.as_raw_handle(),
                path.as_mut_ptr(),
                path.len() as u32,
                FILE_NAME_NORMALIZED | VOLUME_NAME_DOS,
            )
        } as usize;
        if n == 0
            || n >= path.len()
            || !PathBuf::from(OsString::from_wide(&path[..n])).starts_with(&self.base)
        {
            return Err(invalid());
        }
        Ok(())
    }
}

pub(crate) fn pin(path: &Path) -> Result<Box<dyn PinnedDirectory>> {
    Ok(Box::new(Root::pin(path)?))
}
pub(crate) fn resolve_source(cwd: &Path, input: &str) -> Result<PathBuf> {
    let invalid = || error("请提供本地文件或目录的完整路径，或会话工作区内的相对路径");
    if input.trim().is_empty() || input.chars().any(char::is_control) {
        return Err(invalid());
    }
    let raw = PathBuf::from(input);
    if raw.components().any(|p| matches!(p, Component::ParentDir)) {
        return Err(invalid());
    }
    let path = if raw.is_absolute() {
        // Do not implicitly access network shares, device paths or other streams.
        if !matches!(raw.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_)))
        {
            return Err(invalid());
        }
        raw
    } else {
        if raw.has_root()
            || !raw
                .components()
                .all(|p| matches!(p, Component::Normal(_) | Component::CurDir))
        {
            return Err(invalid());
        }
        cwd.join(raw)
    };
    if path.file_name().is_none()
        || path
            .components()
            .any(|c| matches!(c,Component::Normal(n) if n.to_string_lossy().contains(':')))
    {
        return Err(invalid());
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checked_handles_stay_in_scope_and_reject_multiple_links() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("会话目录");
        std::fs::create_dir(&root).unwrap();
        let other = dir.path().join("外部.txt");
        std::fs::write(&other, b"outside").unwrap();
        let pinned = pin(&root).unwrap();
        let file = root.join("报告.docx");
        let mut handle = pinned.create(&file).unwrap();
        use std::io::Write;
        handle.write_all("末段".as_bytes()).unwrap();
        drop(handle);
        assert!(pinned.create(&file).is_err());
        assert!(pinned.shared(&file).is_ok());
        assert!(pinned.attributes(&file).is_ok());
        assert!(pinned.shared(&other).is_err());
        assert!(pinned.create(&dir.path().join("不可创建.txt")).is_err());
        std::fs::hard_link(&other, root.join("别名.txt")).unwrap();
        assert!(pinned.shared(&root.join("别名.txt")).is_err());
        assert_eq!(std::fs::read(file).unwrap(), "末段".as_bytes());
        assert_eq!(std::fs::read(other).unwrap(), b"outside");
    }

    #[test]
    fn filing_resolves_relative_files_but_not_parent_device_share_or_stream() {
        let root = Path::new(r"C:\workspace");
        assert_eq!(
            resolve_source(root, r"子目录\材料.pdf").unwrap(),
            root.join(r"子目录\材料.pdf")
        );
        for input in [
            r"..\other",
            r"\\server\share\file",
            r"\\?\C:\data",
            r"file.txt:stream",
            r"C:relative",
        ] {
            assert!(resolve_source(root, input).is_err(), "{input}");
        }
    }
}
