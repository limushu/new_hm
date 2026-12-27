//! Windows setup entry point. Never called while launching the app or a conversation.
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs, io,
    io::Write,
    os::windows::fs::MetadataExt,
    path::Path,
    sync::atomic::{AtomicBool, AtomicUsize, Ordering},
    thread,
};
const HOST: &str = include_str!("../../desktop/dsh/host.mjs");
const CATALOG: &str = include_str!("../../desktop/dsh/catalog.mjs");
const SKILLS: &[(&str, &str)] = &[
    (
        "anjian-workspace",
        include_str!("../../desktop/dsh/skills/anjian-workspace/SKILL.md"),
    ),
    (
        "anjian-materials",
        include_str!("../../desktop/dsh/skills/anjian-materials/SKILL.md"),
    ),
];

fn write_bindings(folder: &Path) -> io::Result<()> {
    let bindings = folder.join("bridge");
    fs::create_dir_all(&bindings)?;
    fs::write(bindings.join("host.mjs"), HOST)?;
    fs::write(
        bindings.join("transport.mjs"),
        include_str!("../../desktop/dsh/transport.mjs"),
    )?;
    fs::write(
        bindings.join("im-host.mjs"),
        include_str!("../../desktop/dsh/im-host.mjs"),
    )?;
    fs::write(
        bindings.join("inbox.mjs"),
        include_str!("../../desktop/dsh/inbox.mjs"),
    )?;
    fs::write(
        bindings.join("session-controls.mjs"),
        include_str!("../../desktop/dsh/session-controls.mjs"),
    )?;
    fs::write(bindings.join("catalog.mjs"), CATALOG)?;
    fs::write(
        bindings.join("launcher.mjs"),
        include_str!("../../desktop/dsh/launcher.mjs"),
    )?;
    fs::write(
        bindings.join("plugins.mjs"),
        include_str!("../../desktop/dsh/plugins.mjs"),
    )?;
    fs::write(
        bindings.join("community-market.mjs"),
        include_str!("../../desktop/dsh/community-market.mjs"),
    )?;
    fs::write(
        bindings.join("management.json"),
        include_str!("../../desktop/dsh/management.json"),
    )?;
    fs::write(
        bindings.join("session-view.mjs"),
        include_str!("../../desktop/dsh/session-view.mjs"),
    )?;
    for (name, content) in SKILLS {
        let dir = folder.join("skills").join(name);
        fs::create_dir_all(&dir)?;
        fs::write(dir.join("SKILL.md"), content)?;
    }
    Ok(())
}

const INVENTORY: &str = include_str!(concat!(env!("OUT_DIR"), "/sdk-files.txt"));
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

// NSIS provides the handle of the install-files page, not the main window.
// Only update its standard status label and progress control. Silent setup
// supplies no page, and the operation never depends on a UI acknowledgement.
#[derive(Clone, Copy)]
struct Progress {
    label: usize,
    bar: usize,
    limit: usize,
}
impl Progress {
    fn new(page: usize) -> Self {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetDlgItem, SendMessageTimeoutW, SMTO_ABORTIFHUNG,
        };
        let mut result = Self {
            label: 0,
            bar: 0,
            limit: 0,
        };
        if page != 0 {
            // SAFETY: Windows validates the page and child handles. Query
            // PBM_GETRANGE once. A blocked installer gets no further calls.
            unsafe {
                result.label = GetDlgItem(page as _, 1006) as usize;
                result.bar = GetDlgItem(page as _, 1004) as usize;
                if result.bar != 0 {
                    SendMessageTimeoutW(
                        result.bar as _,
                        0x407,
                        0,
                        0,
                        SMTO_ABORTIFHUNG,
                        150,
                        &mut result.limit,
                    );
                }
            }
        }
        result
    }

    fn show(self, label: &str, percent: usize) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            PostMessageW, SendMessageTimeoutW, SMTO_ABORTIFHUNG, WM_SETTEXT,
        };
        if self.limit == 0 {
            return;
        }
        // SAFETY: PBM_SETPOS carries only a numeric value. Do not block
        // extraction workers on synchronous UI updates for every percentage.
        unsafe {
            PostMessageW(
                self.bar as _,
                0x402,
                self.limit.saturating_mul(percent) / 100,
                0,
            );
        }
        if self.label == 0 || (5..95).contains(&percent) && !percent.is_multiple_of(10) {
            return;
        }
        let text = format!("{label}  {percent}%")
            .encode_utf16()
            .chain([0])
            .collect::<Vec<_>>();
        // SAFETY: WM_SETTEXT is synchronous. Never post a borrowed pointer.
        unsafe {
            SendMessageTimeoutW(
                self.label as _,
                WM_SETTEXT,
                0,
                text.as_ptr() as isize,
                SMTO_ABORTIFHUNG,
                150,
                std::ptr::null_mut(),
            );
        }
    }
}

fn ordinary(meta: &fs::Metadata) -> bool {
    meta.file_attributes() & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
        == 0
}

fn owned_directory(path: &Path) -> io::Result<bool> {
    let m = fs::symlink_metadata(path)?;
    Ok(m.is_dir() && ordinary(&m))
}

// Windows supplies size and attributes with each directory listing. Do not
// open, read or rehash individual files on the same-SDK upgrade path.
fn reusable(dest: &Path, sha: &str, progress: Progress) -> io::Result<bool> {
    if INVENTORY.is_empty() || !owned_directory(dest)? {
        return Ok(false);
    }
    let marker = dest.join(".installed");
    let meta = fs::symlink_metadata(&marker)?;
    if !meta.is_file() || !ordinary(&meta) || meta.len() != 64 {
        return Ok(false);
    }
    let installed = fs::read_to_string(marker)?;
    if installed != sha && Some(installed.as_str()) != option_env!("ANJIAN_PREVIOUS_SDK_SHA") {
        return Ok(false);
    }
    let mut dirs: HashMap<&str, HashMap<&str, u64>> = HashMap::new();
    for line in INVENTORY.lines() {
        let Some((size, name)) = line.split_once('\t') else {
            return Ok(false);
        };
        let (folder, leaf) = name.rsplit_once('/').unwrap_or(("", name));
        let Ok(size) = size.parse::<u64>() else {
            return Ok(false);
        };
        dirs.entry(folder).or_default().insert(leaf, size);
        let mut prefix = folder;
        while let Some((parent, _)) = prefix.rsplit_once('/') {
            if dirs.contains_key(parent) {
                break;
            }
            dirs.entry(parent).or_default();
            prefix = parent;
        }
    }
    let n = dirs.len();
    let mut ordered = dirs.into_iter().collect::<Vec<_>>();
    ordered.sort_unstable_by_key(|(folder, _)| *folder);
    for (i, (folder, mut files)) in ordered.into_iter().enumerate() {
        let parent = dest.join(folder);
        if !owned_directory(&parent)? {
            return Ok(false);
        }
        if !files.is_empty() {
            for entry in fs::read_dir(&parent)? {
                let entry = entry?;
                if let Some(size) = files.remove(entry.file_name().to_string_lossy().as_ref()) {
                    let meta = entry.metadata()?;
                    if !ordinary(&meta) || !meta.is_file() || meta.len() != size {
                        return Ok(false);
                    }
                }
            }
            if !files.is_empty() {
                return Ok(false);
            }
        }
        if i % 256 == 0 {
            progress.show("正在检查已安装的助手组件", 5 + 85 * i / n);
        }
    }
    Ok(true)
}

fn extract(data: &[u8], dest: &Path, progress: Progress) -> io::Result<()> {
    // Clones share both the archive bytes and its index. Each worker has a
    // separate cursor. Create each parent once, then share read-only paths.
    let mut archive = zip::ZipArchive::new(io::Cursor::new(data))?;
    let mut files = Vec::with_capacity(archive.len());
    let mut dirs = HashSet::new();
    for i in 0..archive.len() {
        let item = archive.by_index_raw(i)?;
        if item.is_dir() {
            continue;
        }
        let path = dest.join(item.enclosed_name().ok_or(io::ErrorKind::InvalidData)?);
        let folder = path.parent().ok_or(io::ErrorKind::InvalidData)?;
        if !dirs.contains(folder) {
            dirs.insert(folder.to_owned());
        }
        files.push((i, path));
    }
    if files.is_empty() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut dirs = dirs.into_iter().collect::<Vec<_>>();
    dirs.sort_unstable();
    for folder in dirs {
        fs::create_dir_all(folder)?;
    }
    let next = AtomicUsize::new(0);
    let finished = AtomicUsize::new(0);
    let failed = AtomicBool::new(false);
    let workers = thread::available_parallelism()
        .map_or(4, usize::from)
        .clamp(2, 8);
    let chunk = 16;
    progress.show("正在安装案件助手组件", 10);
    thread::scope(|scope| -> io::Result<()> {
        let mut handles = Vec::new();
        for _ in 0..workers {
            let mut zip = archive.clone();
            let (files, next, finished, failed) = (&files, &next, &finished, &failed);
            handles.push(scope.spawn(move || {
                let result = (|| -> io::Result<()> {
                    while !failed.load(Ordering::Relaxed) {
                        let start = next.fetch_add(chunk, Ordering::Relaxed);
                        if start >= files.len() {
                            break;
                        }
                        let end = (start + chunk).min(files.len());
                        for (index, path) in &files[start..end] {
                            let mut item = zip.by_index(*index)?;
                            let mut file = io::BufWriter::with_capacity(
                                item.size().clamp(8192, 262144) as usize,
                                fs::File::create_new(path)?,
                            );
                            let written = io::copy(&mut item, &mut file)?;
                            file.flush()?;
                            if written != item.size() {
                                return Err(io::ErrorKind::UnexpectedEof.into());
                            }
                        }
                        let count =
                            finished.fetch_add(end - start, Ordering::Relaxed) + (end - start);
                        if count * 85 / files.len() > (count - (end - start)) * 85 / files.len() {
                            progress.show("正在安装案件助手组件", 10 + count * 85 / files.len());
                        }
                    }
                    Ok(())
                })();
                if result.is_err() {
                    failed.store(true, Ordering::Relaxed);
                }
                result
            }));
        }
        for handle in handles {
            handle
                .join()
                .map_err(|_| io::Error::other("assistant unpacking stopped"))??;
        }
        Ok(())
    })
}

// Publish only after staging succeeds. A matching runtime only swaps the
// application-owned adapter; the SDK and all user directories stay untouched.
fn publish(tmp: &tempfile::TempDir, dest: &Path) -> Result<()> {
    let backup = tempfile::Builder::new()
        .prefix("previous-")
        .tempdir_in(dest.parent().ok_or("no root")?)?;
    let old = backup.path().join("saved");
    if dest.try_exists()? {
        if !owned_directory(dest)? || !dest.join(".installed").is_file() {
            return Err("unexpected deployment directory".into());
        }
        fs::rename(dest, &old)?;
    }
    if let Err(err) = fs::rename(tmp.path(), dest) {
        if old.exists() && fs::rename(&old, dest).is_err() {
            let _ = backup.keep();
        }
        return Err(err.into());
    }
    Ok(())
}
fn install_app(folder: &Path, sha: &str) -> io::Result<()> {
    write_bindings(folder)?;
    fs::write(folder.join(".installed"), sha)
}

pub fn deploy(reuse_only: bool) -> Result<bool> {
    let progress = Progress::new(
        std::env::args()
            .nth(2)
            .and_then(|s| s.parse().ok())
            .unwrap_or(0),
    );
    let sha = option_env!("ANJIAN_SDK_SHA").ok_or("missing build digest")?;
    let exe = std::env::current_exe()?;
    let root = exe.parent().ok_or("no installation directory")?.join("dsh");
    let dest = root.join("engine");
    if !owned_directory(&root)? {
        return Err("unexpected installation root".into());
    }
    progress.show("正在检查已安装的助手组件", 2);
    if reusable(&dest, sha, progress).unwrap_or(false) {
        progress.show("正在更新案笺接入文件", 95);
        let staged = tempfile::Builder::new()
            .prefix("bindings-")
            .tempdir_in(&dest)?;
        install_app(staged.path(), sha)?;
        publish(&staged, &dest.join("app"))?;
        // Only migrate a complete legacy superset, after updating the bridge.
        let marker = dest.join(".installed");
        if fs::read_to_string(&marker)? != sha {
            let mut next = tempfile::NamedTempFile::new_in(&dest)?;
            next.write_all(sha.as_bytes())?;
            next.persist(marker)?;
        }
    } else {
        if reuse_only {
            return Ok(false);
        }
        progress.show("正在校验助手安装包", 4);
        let data = fs::read(root.join("sdk.zip"))?;
        let expected = option_env!("ANJIAN_SDK_ARCHIVE_SHA").ok_or("missing archive digest")?;
        if format!("{:x}", Sha256::digest(&data)) != expected {
            return Err("invalid deployment archive".into());
        }
        let tmp = tempfile::Builder::new()
            .prefix("deploy-")
            .tempdir_in(&root)?;
        extract(&data, tmp.path(), progress)?;
        progress.show("正在部署案笺接入文件", 97);
        install_app(&tmp.path().join("app"), sha)?;
        fs::write(tmp.path().join(".installed"), sha)?;
        publish(&tmp, &dest)?;
    }
    progress.show("案件助手组件已就绪", 100);
    Ok(true)
}
