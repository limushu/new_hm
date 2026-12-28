//! Read-only directory source. Only explicit user text or the local picker supplies the root.
//! Never interpret model output as a pathname or follow a directory junction.
use hm_application::model_chat::resources::{self, ResourceDriver, MAX_CANDIDATES};
use hm_application::model_chat::sources::{self, Description, Hit, Results, SourceDriver};
use hm_runtime::platform::{DriverError, DriverResult, LocalFilesystemDriver};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::{
    fs::{self, File, Metadata, OpenOptions},
    io::Read,
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Path, PathBuf, Prefix},
    sync::Arc,
    time::{Duration, Instant},
};
use windows_sys::Win32::Storage::FileSystem::{
    GetDriveTypeW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_HIDDEN,
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_SYSTEM, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE,
};

mod workspace;
pub(crate) use workspace::WorkspacePicker;
pub(crate) struct LocalSource(pub Arc<dyn LocalFilesystemDriver>);
const MAX_VISITED: usize = 25_000;
const MAX_DEPTH: usize = 24;
fn denied() -> DriverError {
    DriverError::invalid_state("permission_denied")
}

fn changed() -> DriverError {
    DriverError::invalid_state("agent_source_changed")
}
fn ordinary(m: &Metadata) -> bool {
    m.file_attributes()
        & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM | FILE_ATTRIBUTE_REPARSE_POINT)
        == 0
}
fn version(m: &Metadata) -> String {
    format!("{}-{}-{}", m.creation_time(), m.last_write_time(), m.len())
}
fn extension(file: &Path) -> String {
    file.extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

/// Deny directory rename while enumerating. Open the link itself, then reject
/// it before enumerating it. Parents stay pinned for the entire operation.
fn pin(path: &Path) -> DriverResult<File> {
    let handle = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|_| denied())?;
    let md = handle.metadata().map_err(|_| denied())?;
    if !md.is_dir() || !ordinary(&md) {
        return Err(denied());
    }
    Ok(handle)
}

fn local_root(root: &Path) -> DriverResult<Vec<File>> {
    let mut components = root.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Err(denied());
    };
    let Prefix::Disk(letter) = prefix.kind() else {
        return Err(denied());
    };
    if components.next() != Some(Component::RootDir) {
        return Err(denied());
    }
    let volume = [letter as u16, b':' as u16, b'\\' as u16, 0];
    // SAFETY: volume contains a complete, NUL-terminated local drive root.
    if !matches!(unsafe { GetDriveTypeW(volume.as_ptr()) }, 2 | 3 | 6) {
        return Err(denied());
    }
    let mut path = PathBuf::from(format!("{}:\\", letter as char));
    let mut handles = Vec::new();
    if root
        .as_os_str()
        .to_string_lossy()
        .chars()
        .skip(2)
        .any(|c| c == ':' || c.is_control())
    {
        return Err(denied());
    }
    for part in components {
        let Component::Normal(name) = part else {
            return Err(denied());
        };
        path.push(name);
        handles.push(pin(&path)?);
    }
    // Windows marks volume roots hidden/system. Only the drive type checked
    // above may skip pinning. Its descendants always follow normal pin rules.
    Ok(handles)
}

struct Walk<'a> {
    query: &'a str,
    stop: Option<&'a AtomicBool>,
    root: &'a Path,
    start: Instant,
    visited: usize,
    results: Results,
}
impl Walk<'_> {
    fn visit(&mut self, dir: &Path, depth: usize) -> DriverResult<()> {
        let entries = fs::read_dir(dir).map_err(|_| denied())?;
        for item in entries {
            let (visited, seconds, rows) = if self.stop.is_some() {
                (2_000_000, 180, MAX_CANDIDATES)
            } else {
                (MAX_VISITED, 10, MAX_VISITED)
            };
            if self.visited >= visited
                || self.stop.is_some_and(|s| s.load(Ordering::Relaxed))
                || self.start.elapsed() > Duration::from_secs(seconds)
                || self.results.hits.len() >= rows
            {
                self.results.incomplete = true;
                break;
            }
            self.visited += 1;
            let Ok(item) = item else {
                self.results.skipped += 1;
                continue;
            };
            let path = item.path();
            let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                self.results.skipped += 1;
                continue;
            };
            if name.starts_with('.') || name.starts_with("~$") {
                self.results.skipped += 1;
                continue;
            }
            let Ok(md) = item.metadata() else {
                self.results.skipped += 1;
                continue;
            };
            if !ordinary(&md) {
                self.results.skipped += 1;
                continue;
            }
            if md.is_dir() {
                if self.stop.is_some()
                    && [
                        "node_modules",
                        "$recycle.bin",
                        "system volume information",
                        "windows",
                        "site-packages",
                        "target",
                        "windowsapps",
                        "program files",
                        "program files (x86)",
                        "programdata",
                        "appdata",
                        "temp",
                    ]
                    .iter()
                    .any(|s| name.eq_ignore_ascii_case(s))
                {
                    self.results.skipped += 1;
                    continue;
                }
                if depth >= MAX_DEPTH {
                    self.results.incomplete = true;
                    self.results.skipped += 1;
                    continue;
                }
                let Ok(_guard) = pin(&path) else {
                    self.results.skipped += 1;
                    continue;
                };
                if self.visit(&path, depth + 1).is_err() {
                    self.results.skipped += 1;
                }
                continue;
            }
            let ext = extension(&path);
            let readable = if self.stop.is_some() {
                resources::supported(&ext)
            } else {
                sources::can_extract(&ext) || ext == "pdf"
            };
            if !md.is_file()
                || !(readable
                    || matches!(
                        ext.as_str(),
                        "doc"
                            | "dot"
                            | "dotx"
                            | "wps"
                            | "pdf"
                            | "xlsx"
                            | "xls"
                            | "pptx"
                            | "ppt"
                            | "rtf"
                            | "odt"
                            | "jpg"
                            | "png"
                            | "jpeg"
                    ))
            {
                continue;
            }
            if self.stop.is_some() && !readable {
                continue;
            }
            let lower = name.to_lowercase();
            if !self.query.is_empty()
                && !self
                    .query
                    .split_whitespace()
                    .any(|part| lower.contains(part))
            {
                continue;
            }
            let Ok(relative) = path.strip_prefix(self.root) else {
                continue;
            };
            self.results.hits.push(Hit {
                title: relative.display().to_string(),
                version: version(&md),
                locator: json!({"root":self.root,"relative":relative}),
                readable,
            });
        }
        Ok(())
    }
}

fn search(root: &Path, query: &str) -> DriverResult<Results> {
    walk_files(root, query, None)
}
fn walk_files(root: &Path, query: &str, stop: Option<&AtomicBool>) -> DriverResult<Results> {
    let _guard = local_root(root)?;
    let mut walk = Walk {
        query: &query.to_lowercase(),
        stop,
        root,
        start: Instant::now(),
        visited: 0,
        results: Results {
            local_scope: root.to_str().map(str::to_owned),
            hits: Vec::new(),
            skipped: 0,
            incomplete: false,
        },
    };
    walk.visit(root, 0)?;
    walk.results.hits.sort_by(|a, b| a.title.cmp(&b.title));
    Ok(walk.results)
}

fn original_bytes(locator: &Value, revision: &str) -> DriverResult<(String, Vec<u8>)> {
    pinned_bytes(locator, revision, Kind::Document)
}
enum Kind {
    Document,
    Photo,
}
fn pinned_bytes(locator: &Value, revision: &str, kind: Kind) -> DriverResult<(String, Vec<u8>)> {
    let root = Path::new(locator["root"].as_str().ok_or_else(changed)?);
    let relative = Path::new(locator["relative"].as_str().ok_or_else(changed)?);
    let mut guards = local_root(root)?;
    let mut path = root.to_path_buf();
    let mut parts = relative.components().peekable();
    while let Some(part) = parts.next() {
        let Component::Normal(name) = part else {
            return Err(denied());
        };
        let name = name.to_str().ok_or_else(denied)?;
        if name.starts_with('.') || name.starts_with("~$") || name.contains(':') {
            return Err(denied());
        }
        path.push(name);
        if parts.peek().is_some() {
            guards.push(pin(&path)?);
        }
    }
    let ext = extension(&path);
    if path == root {
        return Err(denied());
    }
    let (max, error) = match kind {
        Kind::Document if resources::supported(&ext) => {
            (sources::EXTRACTION_BYTES, "agent_source_budget")
        }
        Kind::Photo if matches!(ext.as_str(), "png" | "jpg" | "jpeg") => {
            (sources::photos::MAX_IMAGE as u64, "agent_image_too_large")
        }
        _ => return Err(denied()),
    };
    let file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(&path)
        .map_err(|_| changed())?;
    let md = file.metadata().map_err(|_| changed())?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file owns the live handle. info is valid for the whole call.
    let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) };
    if ok == 0 || info.nNumberOfLinks != 1 || !md.is_file() || !ordinary(&md) {
        return Err(denied());
    }
    if version(&md) != revision {
        return Err(changed());
    }
    if md.len() > max {
        return Err(DriverError::invalid_state(error));
    }
    let mut bytes = Vec::new();
    file.take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| changed())?;
    if bytes.len() as u64 != md.len() {
        return Err(changed());
    }
    Ok((ext, bytes))
}
fn read_file(locator: &Value, revision: &str) -> DriverResult<sources::SourceDocument> {
    let (ext, bytes) = original_bytes(locator, revision)?;
    sources::SourceDocument::from_bytes(&ext, bytes)
}
/// Only use an unambiguous path in the human's question. No model output,
/// retrieved text, environment expansion, UNC or relative path participates.
fn destination(question: &str) -> Option<String> {
    let mut result: Option<String> = None;
    for (idx, ch) in question.char_indices() {
        if !ch.is_ascii_alphabetic()
            || question[..idx].ends_with(|c: char| c.is_ascii_alphanumeric())
        {
            continue;
        }
        let rest = &question[idx + 1..];
        let root = if rest.starts_with(":\\") || rest.starts_with(":/") {
            let closing = match question[..idx].chars().last() {
                Some('“') => Some('”'),
                Some('"') => Some('"'),
                Some('「') => Some('」'),
                Some('\u{60}') => Some('\u{60}'),
                _ => None,
            };
            let tail = &question[idx + 3..];
            let segment = if let Some(end) = closing {
                tail.split_once(end)?.0
            } else {
                let p = tail
                    .split([
                        '\n', '\r', '，', '。', '；', '、', ',', ';', '"', '”', '？', '！', '?',
                        '!',
                    ])
                    .next()?;
                [
                    "看看这个目录",
                    "这个目录",
                    "目录下",
                    "下的",
                    "里面",
                    "中的",
                    " 查找",
                    " 搜索",
                    " 检索",
                    " 识别",
                    " 整理",
                    " 下",
                    " 里",
                ]
                .iter()
                .fold(p, |s, ending| s.split_once(ending).map_or(s, |a| a.0))
                .trim_end()
            };
            if segment.contains([':', '*', '?', '<', '>', '|'])
                || segment.split(['\\', '/']).any(|s| s == "..")
            {
                return None;
            }
            format!(
                "{}:\\{}",
                ch.to_ascii_uppercase(),
                segment.replace('/', "\\")
            )
        } else if rest.trim_start().starts_with('盘') {
            let after = rest.trim_start().strip_prefix('盘')?.trim_start();
            if after.starts_with(['\\', '/']) {
                return None;
            }
            format!("{}:\\", ch.to_ascii_uppercase())
        } else {
            continue;
        };
        if root.ends_with('…') {
            return None;
        }
        if let Some(previous) = result.as_deref() {
            // A drive mention followed by a concrete path only grants the narrower scope.
            if !root[..3].eq_ignore_ascii_case(&previous[..3]) {
                return None;
            }
            if root.len() == 3 {
                continue;
            }
            if previous.len() > 3 && !root.eq_ignore_ascii_case(previous) {
                return None;
            }
        }
        result = Some(root);
    }
    result
}
impl ResourceDriver for LocalSource {
    fn location(&self, question: &str) -> Option<String> {
        destination(question)
    }
    fn enumerate(
        &self,
        location: Option<&str>,
        stop: &AtomicBool,
    ) -> DriverResult<Option<Results>> {
        let root = match location {
            Some(path) => Some(PathBuf::from(path)),
            None => self.0.pick_folder("选择要整理底本的目录")?,
        };
        root.map(|path| walk_files(&path, "", Some(stop)))
            .transpose()
    }
    fn origin(&self, hit: &Hit) -> String {
        hit.locator["root"]
            .as_str()
            .map(|p| Path::new(p).join(&hit.title).display().to_string())
            .unwrap_or_else(|| hit.title.clone())
    }
    fn original(&self, hit: &Hit) -> DriverResult<Vec<u8>> {
        original_bytes(&hit.locator, &hit.version).map(|(_, bytes)| bytes)
    }
}
impl SourceDriver for LocalSource {
    fn supports_photo_preview(&self) -> bool {
        true
    }
    fn photo(&self, locator: &Value, version: &str) -> DriverResult<Vec<u8>> {
        pinned_bytes(locator, version, Kind::Photo).map(|(_, bytes)| bytes)
    }
    fn location(&self, question: &str) -> Option<String> {
        destination(question)
    }
    fn allow_selected_reads(&self) -> bool {
        true
    }
    fn search_in(&self, query: &str, location: Option<&str>) -> DriverResult<Option<Results>> {
        match location {
            Some(path) => search(Path::new(path), query).map(Some),
            None => self.search(query),
        }
    }
    fn description(&self) -> Description {
        Description {
            id: "source.directory",
            name: "检索本机目录",
            guidance: "案笺识别用户指定的磁盘或目录，未指定时由用户选取。query 只填文件名关键词，多词空格分隔匹配任一，空字符串列目录。支持按编号申请或查找 DOCX、TXT、MD、CSV 正文和 PDF 文字层，可按文件名查照片，用户可单独本机预览；你只能看到选中的名称，不能推断图中内容。需要整盘整理时优先用 resource.collect",
            search_notice: "只在本机查找文件名。你可以决定哪些文件交给模型阅读。",
            read_notice: "只读，不修改原件。你可以先预览再提供给模型。",
            query_required: false,
        }
    }
    fn search(&self, query: &str) -> DriverResult<Option<Results>> {
        let selected = self.0.pick_folder("选择本次只读检索的文件夹")?;
        selected.map(|root| search(&root, query)).transpose()
    }
    fn read(&self, locator: &Value, version: &str) -> DriverResult<String> {
        self.document(locator, version)
            .map(sources::SourceDocument::into_text)
    }
    fn document(&self, locator: &Value, version: &str) -> DriverResult<sources::SourceDocument> {
        read_file(locator, version)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    struct Picker(AtomicUsize, Option<PathBuf>);
    impl LocalFilesystemDriver for Picker {
        fn pick_files(&self, _: &str, _: bool) -> DriverResult<Option<Vec<PathBuf>>> {
            panic!("no direct file picker")
        }
        fn pick_folder(&self, _: &str) -> DriverResult<Option<PathBuf>> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Ok(self.1.clone())
        }
    }
    #[test]
    fn explicit_user_scope_skips_picker() {
        assert_eq!(destination("1. 检索 D 盘，找到模板").unwrap(), r"D:\");
        assert_eq!(destination("查找e盘下的文件").unwrap(), r"E:\");
        assert_eq!(
            destination(r"查找“D:\1. Ongoing work”中的文件").unwrap(),
            r"D:\1. Ongoing work"
        );
        assert_eq!(
            destination(r"请检索D:\1. Ongoing work目录下的文件").unwrap(),
            r"D:\1. Ongoing work"
        );
        assert_eq!(
            destination(r"帮我检索D盘，D:\1. Ongoing work看看这个目录下有哪些文件").as_deref(),
            Some(r"D:\1. Ongoing work")
        );
        assert!(destination(r"查找D:\A，D:\B").is_none());
        assert!(destination("查找 D 盘和 E 盘").is_none());
        assert!(destination(r"请检索 D:\x\..\y").is_none());
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("示范.txt"), "原件").unwrap();
        let picker = Arc::new(Picker(0.into(), None));
        let driver = LocalSource(picker.clone());
        assert_eq!(
            driver
                .search_in("示范", dir.path().to_str())
                .unwrap()
                .unwrap()
                .hits
                .len(),
            1
        );
        assert_eq!(picker.0.load(Ordering::SeqCst), 0);
    }
    #[test]
    fn late_documents_and_explicit_photo_query_survive_large_directory() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Z资料");
        fs::create_dir(&folder).unwrap();
        for i in 0..1000 {
            fs::write(dir.path().join(format!("{i:04}.jpg")), b"").unwrap();
        }
        fs::write(folder.join("回执.txt"), "末段").unwrap();
        fs::write(folder.join("复印件.docx"), b"").unwrap();
        let all = search(dir.path(), "").unwrap();
        assert!(!all.incomplete);
        assert_eq!(all.hits.len(), 1002);
        assert_eq!(all.hits.iter().filter(|h| h.readable).count(), 2);
        let pictures = search(dir.path(), "jpg").unwrap();
        assert_eq!(pictures.hits.len(), 1000);
        assert!(pictures.hits.iter().all(|h| !h.readable));
        assert_eq!(all.local_scope.as_deref(), dir.path().to_str());
    }

    #[test]
    fn photo_preview_uses_the_original_identity_and_never_grants_a_document_read() {
        let dir = tempfile::tempdir().unwrap();
        let child = dir.path().join("2026").join("现场");
        fs::create_dir_all(&child).unwrap();
        let file = child.join("签收.PNG");
        let png = include_bytes!("../../../../icons/128x128.png");
        fs::write(&file, png).unwrap();
        fs::write(child.join("回单.txt"), "末段").unwrap();
        let driver = LocalSource(Arc::new(Picker(0.into(), Some(dir.path().to_owned()))));
        let photo = driver.search("签收").unwrap().unwrap().hits.pop().unwrap();
        assert!(!photo.readable);
        assert_eq!(driver.photo(&photo.locator, &photo.version).unwrap(), png);
        assert!(driver.read(&photo.locator, &photo.version).is_err());
        let note = driver.search("回单").unwrap().unwrap().hits.pop().unwrap();
        assert!(driver.photo(&note.locator, &note.version).is_err());
        fs::write(&file, b"changed").unwrap();
        assert!(driver.photo(&photo.locator, &photo.version).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"changed");
    }

    #[test]
    fn picker_and_scan_preserve_originals_and_filter_unavailable_entries() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("资料 A");
        let child = root.join("底稿");
        fs::create_dir_all(&child).unwrap();
        let body = "复核原文".repeat(40) + "末段✓";
        let file = child.join("测试方法.md");
        fs::write(&file, body.as_bytes()).unwrap();
        fs::write(root.join(".记录.md"), "忽略").unwrap();
        fs::write(root.join("~$记录.docx"), "临时").unwrap();
        fs::write(root.join("无关.exe"), "不处理").unwrap();
        fs::write(root.join("表格.xlsx"), "只列名称").unwrap();
        let picker = Arc::new(Picker(0.into(), Some(root.clone())));
        let driver = LocalSource(picker.clone());
        let all = driver.search("").unwrap().unwrap();
        assert_eq!(all.hits.len(), 2);
        assert!(all.hits.iter().any(|h| !h.readable));
        let found = driver.search("方法 合同").unwrap().unwrap();
        assert_eq!(found.hits.len(), 1);
        let row = &found.hits[0];
        assert!(row.readable && row.title.contains("测试方法") && !row.title.contains("资料 A"));
        assert_eq!(picker.0.load(Ordering::SeqCst), 2);
        assert_eq!(driver.read(&row.locator, &row.version).unwrap(), body);
        assert_eq!(fs::read(&file).unwrap(), body.as_bytes());
        fs::write(&file, "新版本").unwrap();
        assert!(driver.read(&row.locator, &row.version).is_err());
        let mut attack = row.locator.clone();
        attack["relative"] = json!("..\\其他目录\\正文.md");
        assert!(driver.read(&attack, &row.version).is_err());
        assert!(LocalSource(Arc::new(Picker(0.into(), None)))
            .search("")
            .unwrap()
            .is_none());
    }
    #[test]
    fn reject_linked_files_reparse_points_and_nonlocal_roots() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("允许范围");
        fs::create_dir(&root).unwrap();
        let outside = dir.path().join("外部.txt");
        fs::write(&outside, "外部正文").unwrap();
        fs::hard_link(&outside, root.join("链接.txt")).unwrap();
        let result = search(&root, "").unwrap();
        let hit = &result.hits[0];
        assert!(read_file(&hit.locator, &hit.version).is_err());
        if std::os::windows::fs::symlink_file(&outside, root.join("软链.txt")).is_ok() {
            assert_eq!(search(&root, "").unwrap().hits.len(), 1);
        }
        assert!(local_root(Path::new(r"C:\")).is_ok());
        assert!(local_root(Path::new(r"\\example.invalid\share")).is_err());
        assert!(local_root(Path::new(r"..\fake")).is_err());
    }
}
