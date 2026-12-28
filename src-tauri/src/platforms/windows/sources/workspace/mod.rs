//! Windows adapter for explicitly mounted session directories. Every operation
//! re-opens the physical root and keeps all ancestors pinned until completion.
use super::*;
#[cfg(test)]
mod tests;
use hm_application::model_chat::workspace::{
    Driver, Entry, Folder, Listing, Mutation, Relative, MAX_BYTES, MAX_ENTRIES,
};
use std::{
    io::{ErrorKind, Seek, Write},
    mem::{offset_of, size_of},
    os::windows::ffi::OsStrExt,
};
use windows_sys::Win32::Storage::FileSystem::{
    FileDispositionInfo, FileRenameInfo, SetFileInformationByHandle, DELETE, FILE_DISPOSITION_INFO,
    FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_RENAME_INFO,
};

pub(crate) struct WorkspacePicker(pub Arc<dyn LocalFilesystemDriver>, pub PathBuf);
struct Directory {
    path: PathBuf,
    label: String,
    physical: String,
    protected: PathBuf,
}
fn stale() -> DriverError {
    DriverError::invalid_state("agent_workspace_changed")
}
fn info(f: &File) -> DriverResult<BY_HANDLE_FILE_INFORMATION> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the File owns a live handle. The output struct is writable.
    if unsafe { GetFileInformationByHandle(f.as_raw_handle(), &mut info) } == 0 {
        return Err(denied());
    }
    Ok(info)
}
fn identity(handles: &[File]) -> DriverResult<String> {
    let root = handles.last().ok_or_else(denied)?;
    let i = info(root)?;
    Ok(format!(
        "{}:{}:{}:{}",
        i.dwVolumeSerialNumber,
        i.nFileIndexHigh,
        i.nFileIndexLow,
        root.metadata().map_err(|_| denied())?.creation_time()
    ))
}
fn canonical(path: &Path) -> DriverResult<PathBuf> {
    let real = fs::canonicalize(path).map_err(|_| denied())?;
    Ok(PathBuf::from(
        real.to_str().ok_or_else(denied)?.to_lowercase(),
    ))
}
impl Driver for WorkspacePicker {
    fn choose(&self) -> DriverResult<Option<Box<dyn Folder>>> {
        let Some(path) = self.0.pick_folder("选择本次会话的工作区")? else {
            return Ok(None);
        };
        Ok(Some(Box::new(Directory::new(path, &self.1)?)))
    }
}
impl Directory {
    fn new(path: PathBuf, protected: &Path) -> DriverResult<Self> {
        let guards = local_root(&path)?;
        let physical = identity(&guards)?;
        let label = path.to_str().ok_or_else(denied)?.to_owned();
        let result = Self {
            path,
            label,
            physical,
            protected: canonical(protected)?,
        };
        result.check_dir(&result.path)?;
        Ok(result)
    }
    fn check_dir(&self, path: &Path) -> DriverResult<()> {
        if canonical(path)?.starts_with(&self.protected) {
            return Err(denied());
        }
        Ok(())
    }
    fn resolve(&self, relative: &Relative, dir: bool) -> DriverResult<(Vec<File>, PathBuf)> {
        let mut handles = local_root(&self.path)?;
        if identity(&handles)? != self.physical {
            return Err(stale());
        }
        let mut path = self.path.clone();
        self.check_dir(&path)?;
        let mut parts = relative
            .as_str()
            .split('/')
            .filter(|s| !s.is_empty())
            .peekable();
        while let Some(part) = parts.next() {
            path.push(part);
            if dir || parts.peek().is_some() {
                handles.push(pin(&path)?);
                self.check_dir(&path)?;
                exact_name(&path, part)?;
            }
        }
        Ok((handles, path))
    }
}
// Windows may resolve a DOS alias or different spelling. Only operate on the
// actual entry shown in the preview, including the extension.
fn exact_name(path: &Path, expected: &str) -> DriverResult<()> {
    let real = fs::canonicalize(path).map_err(|_| denied())?;
    if real.file_name().and_then(|s| s.to_str()) != Some(expected) {
        return Err(denied());
    }
    Ok(())
}
fn open(path: &Path, access: u32, create: bool) -> DriverResult<Option<File>> {
    let share = if access == FILE_GENERIC_READ {
        FILE_SHARE_READ
    } else {
        0
    };
    let f = match OpenOptions::new()
        .read(true)
        .access_mode(access)
        .write(create)
        .create_new(create)
        .share_mode(share)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
    {
        Ok(file) => file,
        Err(e) if !create && e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(stale()),
    };
    let md = f.metadata().map_err(|_| denied())?;
    if !md.is_file() || !ordinary(&md) || info(&f)?.nNumberOfLinks != 1 {
        return Err(denied());
    }
    exact_name(
        path,
        path.file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(denied)?,
    )?;
    Ok(Some(f))
}
fn bytes(f: &File) -> DriverResult<Vec<u8>> {
    let n = f.metadata().map_err(|_| denied())?.len();
    if n > MAX_BYTES as u64 {
        return Err(DriverError::invalid_state("agent_workspace_text"));
    }
    let mut data = vec![];
    f.take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|_| stale())?;
    if data.len() as u64 != n {
        return Err(stale());
    }
    Ok(data)
}

fn rename(f: &File, to: &Path) -> DriverResult<()> {
    let dest = to.as_os_str().encode_wide().collect::<Vec<_>>();
    if dest.len() > 32760 {
        return Err(denied());
    }
    let size = size_of::<FILE_RENAME_INFO>() + dest.len() * 2;
    // A zeroed, pointer-aligned buffer covers the struct and variable-length
    // filename. Both ReplaceIfExists and RootDirectory remain zero.
    let mut storage = vec![0usize; size.div_ceil(size_of::<usize>())];
    let raw = storage.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    // SAFETY: allocated size and alignment match the layout above. The
    // source handle and both pinned parents remain alive throughout the call.
    let result = unsafe {
        (*raw).FileNameLength = (dest.len() * 2) as u32;
        std::ptr::copy_nonoverlapping(
            dest.as_ptr(),
            raw.cast::<u8>()
                .add(offset_of!(FILE_RENAME_INFO, FileName))
                .cast::<u16>(),
            dest.len(),
        );
        SetFileInformationByHandle(f.as_raw_handle(), FileRenameInfo, raw.cast(), size as u32)
    };
    if result == 0 {
        return Err(stale());
    }
    Ok(())
}
fn remove(f: &File) -> DriverResult<()> {
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    // SAFETY: this is the exclusively held handle checked against the review.
    if unsafe {
        SetFileInformationByHandle(
            f.as_raw_handle(),
            FileDispositionInfo,
            std::ptr::from_ref(&disposition).cast(),
            size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
    } == 0
    {
        return Err(stale());
    }
    Ok(())
}
fn save(file: &mut File, data: &[u8]) -> DriverResult<()> {
    file.rewind()
        .and_then(|_| file.write_all(data))
        .and_then(|_| file.set_len(data.len() as u64))
        .and_then(|_| file.sync_all())
        .and_then(|_| file.rewind())
        .map_err(|_| stale())?;
    if bytes(file)? != data {
        return Err(stale());
    }
    Ok(())
}
impl Folder for Directory {
    fn identity(&self) -> &str {
        &self.physical
    }
    fn location(&self) -> &str {
        &self.label
    }
    fn list(&self, dir: &Relative) -> DriverResult<Listing> {
        let (_pins, path) = self.resolve(dir, true)?;
        let mut result = Listing::default();
        for (idx, row) in fs::read_dir(path).map_err(|_| denied())?.enumerate() {
            if idx == MAX_ENTRIES {
                result.incomplete = true;
                break;
            }
            let inspect = || -> Option<Entry> {
                let row = row.ok()?;
                let name = row.file_name().into_string().ok()?;
                let m = row.metadata().ok()?;
                if !ordinary(&m) {
                    return None;
                }
                dir.child(&name, m.is_dir()).ok()?;
                if m.is_dir() {
                    let _locked = pin(&row.path()).ok()?;
                    self.check_dir(&row.path()).ok()?;
                } else {
                    if m.len() > MAX_BYTES as u64 {
                        return None;
                    }
                    open(&row.path(), FILE_GENERIC_READ, false).ok()??;
                }
                Some(Entry {
                    name,
                    directory: m.is_dir(),
                    bytes: m.len(),
                })
            };
            if let Some(entry) = inspect() {
                result.entries.push(entry)
            } else {
                result.skipped += 1
            }
        }
        result
            .entries
            .sort_by(|a, b| b.directory.cmp(&a.directory).then(a.name.cmp(&b.name)));
        Ok(result)
    }
    fn read(&self, path: &Relative) -> DriverResult<Option<Vec<u8>>> {
        Relative::parse(path.as_str(), false)?;
        let (_pins, path) = self.resolve(path, false)?;
        open(&path, FILE_GENERIC_READ, false)?
            .as_ref()
            .map(bytes)
            .transpose()
    }
    fn commit(&self, c: Mutation<'_>) -> DriverResult<()> {
        Relative::parse(c.path.as_str(), false)?;
        let (_pins, path) = self.resolve(c.path, false)?;
        if c.after.is_some_and(|v| v.len() > MAX_BYTES) {
            return Err(denied());
        }
        let Some(original) = c.before else {
            let after = c
                .after
                .filter(|_| c.destination.is_none())
                .ok_or_else(denied)?;
            let mut f = open(&path, FILE_GENERIC_READ | FILE_GENERIC_WRITE | DELETE, true)?
                .ok_or_else(stale)?;
            if let Err(error) = save(&mut f, after) {
                remove(&f)?;
                return Err(error);
            }
            return Ok(());
        };
        let move_or_delete = c.destination.is_some() || c.after.is_none();
        let mode = FILE_GENERIC_READ
            | if move_or_delete {
                DELETE
            } else {
                FILE_GENERIC_WRITE
            };
        let mut f = open(&path, mode, false)?.ok_or_else(stale)?;
        if bytes(&f)? != original {
            return Err(stale());
        }
        match (c.destination, c.after) {
            (Some(dest), Some(after)) if original == after => {
                Relative::parse(dest.as_str(), false)?;
                let (_destination_pins, dest) = self.resolve(dest, false)?;
                if fs::symlink_metadata(&dest).is_ok() {
                    return Err(stale());
                }
                rename(&f, &dest)
            }
            (None, None) => remove(&f),
            (None, Some(after)) => {
                // Preserve the file's identity and ACL. The journal has a
                // durable before-image even across power loss during a write.
                if let Err(error) = save(&mut f, after) {
                    save(&mut f, original)?;
                    return Err(error);
                }
                Ok(())
            }
            _ => Err(denied()),
        }
    }
}
