//! Skill package exchange. Files stay in memory until reviewed and are never
//! unpacked to a directory or executed. The library owns the actual bytes.
#[cfg(test)]
mod tests;
use super::{collections, extension, hash, inspect, store::Document, ModelChat, ResultView};
use crate::model_chat::{
    err,
    history::storage,
    privacy,
    skills::{self, exchange, Base},
    workspace::Relative,
};
use hm_runtime::platform::{Document as Picked, DocumentDriver, DriverError, DriverResult};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    io::{Cursor, Read, Write},
    time::{Duration, Instant},
};
use uuid::Uuid;
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

const MAX_INPUT: usize = 32 * 1024 * 1024;
const MAX_EXPANDED: usize = 64 * 1024 * 1024;
const MAX_FILES: usize = 128;
const FORMAT: &str = "anjian.skill/1";
const HEADER: &str = "SKILL.md";
const MANIFEST: &str = "anjian.json";
fn invalid() -> DriverError {
    err("agent_bundle_invalid")
}
fn changed() -> DriverError {
    err("agent_skill_changed")
}
fn size() -> DriverError {
    err("agent_bundle_budget")
}

#[derive(Serialize, Deserialize, PartialEq, Eq, Clone)]
#[serde(deny_unknown_fields)]
pub struct FileInfo {
    path: String,
    bytes: usize,
    sha256: String,
}
#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Manifest {
    format: String,
    version: u32,
    dependencies: Vec<String>,
    files: Vec<FileInfo>,
}
impl FileInfo {
    fn new(path: &str, data: &[u8]) -> Self {
        Self {
            path: path.into(),
            bytes: data.len(),
            sha256: hash(data),
        }
    }
}
struct Content {
    preview: exchange::Preview,
    docs: Vec<Document>,
    manifest: Manifest,
    declared: bool,
    digest: String,
}
fn safe(path: &str) -> DriverResult<()> {
    if path == HEADER || path == MANIFEST {
        return Ok(());
    }
    let Some((root, _)) = path.split_once('/') else {
        return Err(invalid());
    };
    // The same component rules as the workspace, including DOS aliases,
    // hidden files, directional controls and alternate data streams.
    Relative::parse(path, true).map_err(|_| invalid())?;
    if !matches!(root, "assets" | "references" | "templates" | "examples")
        || !matches!(
            extension(path).as_str(),
            "md" | "txt" | "csv" | "docx" | "xlsx" | "pptx" | "pdf" | "dotx" | "xltx" | "potx"
        )
    {
        return Err(invalid());
    }
    Ok(())
}
fn bytes(doc: &mut dyn Picked) -> DriverResult<Vec<u8>> {
    let mut raw = vec![];
    doc.open()?
        .take(MAX_INPUT as u64 + 1)
        .read_to_end(&mut raw)?;
    if raw.len() > MAX_INPUT {
        return Err(size());
    }
    Ok(raw)
}

// Reject ambiguous archives. A duplicate entry must not disappear behind a
// library's by-name lookup, and a file must have just one interpretation.
fn unpack(raw: &[u8]) -> DriverResult<Content> {
    if raw.len() > MAX_INPUT {
        return Err(size());
    }
    let mut archive = ZipArchive::new(Cursor::new(raw)).map_err(|_| invalid())?;
    if archive.len() > MAX_FILES + 32
        || archive
            .decompressed_size()
            .is_none_or(|s| s > MAX_EXPANDED as u128)
    {
        return Err(size());
    }
    let end = raw
        .windows(4)
        .rposition(|s| s == b"PK\x05\x06")
        .ok_or_else(invalid)?;
    let tail = raw.get(end..end + 22).ok_or_else(invalid)?;
    if usize::from(u16::from_le_bytes([tail[10], tail[11]])) != archive.len()
        || end + 22 + usize::from(u16::from_le_bytes([tail[20], tail[21]])) != raw.len()
        || archive.offset() != 0
        || archive.has_overlapping_files().map_err(|_| invalid())?
    {
        return Err(invalid());
    }
    let mut names = HashSet::new();
    let mut files = BTreeMap::new();
    let mut used = 0;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|_| invalid())?;
        let path = entry.name().to_string();
        if path.len() > 500
            || path.contains('\\')
            || entry.name_raw() != path.as_bytes()
            || entry.is_symlink()
            || entry.encrypted()
            || entry.enclosed_name().is_none()
            || !names.insert(path.trim_end_matches('/').to_lowercase())
        {
            return Err(invalid());
        }
        if entry.is_dir() {
            if entry.size() != 0 {
                return Err(invalid());
            }
            Relative::parse(path.strip_suffix('/').ok_or_else(invalid)?, true)
                .map_err(|_| invalid())?;
            continue;
        }
        if !entry.is_file()
            || entry
                .unix_mode()
                .is_some_and(|m| !matches!(m & 0o170000, 0 | 0o100000))
        {
            return Err(invalid());
        }
        let cap = if path == MANIFEST || path == HEADER || path.ends_with("/SKILL.md") {
            64 * 1024
        } else {
            super::sources::EXTRACTION_BYTES as usize
        };
        if entry.size() > cap as u64 || entry.size() + used > MAX_EXPANDED as u64 {
            return Err(size());
        }
        let mut data = vec![];
        let length = entry.size();
        entry
            .by_ref()
            .take(length + 1)
            .read_to_end(&mut data)
            .map_err(|_| invalid())?;
        if data.len() as u64 != entry.size() {
            return Err(invalid());
        }
        used += entry.size();
        files.insert(path, data);
    }
    let mut headers = files.keys().filter_map(|name| {
        name.strip_suffix(HEADER)
            .filter(|d| d.is_empty() || d.ends_with('/'))
    });
    let prefix = headers.next().ok_or_else(invalid)?.to_owned();
    if headers.next().is_some() || prefix.matches('/').count() > 1 || files.len() > MAX_FILES + 2 {
        return Err(invalid());
    }
    Relative::parse(&format!("{prefix}{HEADER}"), true).map_err(|_| invalid())?;
    let header = files
        .remove(&format!("{prefix}{HEADER}"))
        .ok_or_else(invalid)?;
    let mut preview = exchange::decode(&header)?;
    let digest = hash(raw);
    preview.source.digest = digest.clone();
    let declared = files
        .remove(&format!("{prefix}{MANIFEST}"))
        .map(|raw| serde_json::from_slice::<Manifest>(&raw).map_err(|_| invalid()))
        .transpose()?;
    let mut info = vec![FileInfo::new(HEADER, &header)];
    let mut docs = vec![];
    let mut seen = HashSet::new();
    for (name, bytes) in files {
        let path = name.strip_prefix(&prefix).ok_or_else(invalid)?;
        safe(path)?;
        if path == HEADER || path == MANIFEST {
            return Err(invalid());
        }
        let file = FileInfo::new(path, &bytes);
        if !seen.insert(file.sha256.clone()) {
            return Err(err("agent_bundle_duplicate"));
        }
        let name = path.rsplit('/').next().ok_or_else(invalid)?.to_owned();
        let review = inspect::analyze(&name, &bytes)?;
        privacy::check(&review.text)?;
        docs.push(Document {
            name,
            origin: format!("bundle:{path}"),
            digest: file.sha256.clone(),
            bytes,
            review,
        });
        info.push(file);
    }
    if docs.is_empty() {
        return Err(invalid());
    }
    let relative_links =
        regex::Regex::new(r"\]\(<?((?:assets|references|templates|examples)/[^)>\n]+)>?\)")
            .map_err(|_| invalid())?;
    for link in relative_links.captures_iter(&preview.draft.instructions) {
        let path = link[1].split('#').next().ok_or_else(invalid)?;
        if !info.iter().any(|entry| entry.path == path) {
            return Err(err("agent_bundle_missing"));
        }
    }
    let manifest = Manifest {
        format: FORMAT.into(),
        version: declared.as_ref().map_or(1, |m| m.version),
        dependencies: preview.draft.dependencies.clone(),
        files: info,
    };
    if manifest.version == 0 || declared.as_ref().is_some_and(|v| v != &manifest) {
        return Err(err("agent_bundle_manifest"));
    }
    Ok(Content {
        preview,
        docs,
        manifest,
        declared: declared.is_some(),
        digest,
    })
}

fn build(chat: &ModelChat, owner: &str, case: &str, base: &Base) -> DriverResult<Vec<u8>> {
    let history = chat.history()?;
    let entries = history.skills(owner, case, skills::Action::Versions { base: base.clone() })?;
    let entry = entries
        .first()
        .filter(|e| e.base == *base)
        .ok_or_else(changed)?;
    let header = exchange::encode(entry)?.into_bytes();
    let db = history.open()?;
    let mut query=db.prepare("SELECT a.name,a.origin,a.digest,a.content,length(a.content)
      FROM assistant_skills s JOIN assistant_skill_libraries j ON j.skill=s.id
      JOIN assistant_libraries l ON l.id=j.library JOIN assistant_skill_assets a ON a.id=l.id
      WHERE s.id=? AND s.revision=? AND s.owner=? AND (s.scope='' OR s.scope=?)
      AND l.owner=s.owner AND l.scope IN ('',s.scope) AND a.enabled=1 ORDER BY l.id,a.resource_id LIMIT 129").map_err(storage)?;
    let mut rows = query
        .query(params![base.id, base.revision, owner, case])
        .map_err(storage)?;
    let mut content = BTreeMap::new();
    let mut used = header.len();
    while let Some(r) = rows.next().map_err(storage)? {
        let n = r.get::<_, u32>(4).map_err(storage)? as usize;
        if n > super::sources::EXTRACTION_BYTES as usize
            || n + used > MAX_EXPANDED
            || content.len() >= MAX_FILES
        {
            return Err(size());
        }
        let name = r.get::<_, String>(0).map_err(storage)?;
        let origin = r.get::<_, String>(1).map_err(storage)?;
        let digest = r.get::<_, String>(2).map_err(storage)?;
        let data = r.get::<_, Vec<u8>>(3).map_err(storage)?;
        if hash(&data) != digest || data.len() != n {
            return Err(changed());
        }
        let relative = if let Some(path) = origin.strip_prefix("bundle:") {
            path.to_string()
        } else {
            // Absolute source locations never travel with an archive.
            format!("assets/{}", name.replace('\\', "/"))
        };
        safe(&relative)?;
        if content.insert(relative, data).is_some() {
            return Err(err("agent_bundle_duplicate"));
        }
        used += n;
    }
    if content.is_empty() {
        return Err(err("agent_bundle_empty"));
    }
    let mut files = vec![FileInfo::new(HEADER, &header)];
    files.extend(
        content
            .iter()
            .map(|(path, bytes)| FileInfo::new(path, bytes)),
    );
    let manifest = Manifest {
        format: FORMAT.into(),
        version: entry.version,
        dependencies: entry.draft.dependencies.clone(),
        files,
    };
    content.insert(HEADER.into(), header);
    content.insert(
        MANIFEST.into(),
        serde_json::to_vec_pretty(&manifest).map_err(storage)?,
    );
    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in content {
        out.start_file(
            name,
            SimpleFileOptions::default().last_modified_time(
                zip::DateTime::from_date_and_time(2000, 1, 1, 0, 0, 0).map_err(|_| invalid())?,
            ),
        )
        .map_err(|_| invalid())?;
        out.write_all(&bytes)?;
    }
    let raw = out.finish().map_err(|_| invalid())?.into_inner();
    if raw.len() > MAX_INPUT {
        return Err(size());
    }
    Ok(raw)
}

enum Task {
    Import(Box<dyn Picked>),
    Export(Base),
}
pub(in crate::model_chat) struct Pending {
    owner: String,
    case: String,
    session: String,
    start: Instant,
    digest: String,
    task: Task,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Select,
    Prepare { base: Base },
    Dismiss { session: String },
    Install { session: String, personal: bool },
    Export { session: String },
}
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Reply {
    Preview {
        session: String,
        preview: Box<exchange::Preview>,
        files: Vec<FileInfo>,
        version: u32,
        declared: bool,
        export: bool,
        bytes: usize,
    },
    Saved {
        skill: Base,
        count: u32,
    },
    Exported,
    Cancelled,
}
impl ModelChat {
    pub fn exchange_bundle(
        &self,
        owner: &str,
        case: &str,
        action: Action,
        driver: &dyn DocumentDriver,
        verify: impl FnOnce() -> DriverResult<()>,
    ) -> DriverResult<Reply> {
        if owner.is_empty() || Uuid::parse_str(case).is_err() {
            return Err(changed());
        }
        let (task, raw) = match action {
            Action::Select => {
                let Some(mut files) = driver.pick("选择包含资料的技能包", false)? else {
                    return Ok(Reply::Cancelled);
                };
                if files.len() != 1 {
                    return Err(invalid());
                }
                let mut doc = files.remove(0);
                if !doc.name().to_ascii_lowercase().ends_with(".zip") {
                    return Err(invalid());
                }
                let raw = bytes(doc.as_mut())?;
                (Task::Import(doc), raw)
            }
            Action::Prepare { base } => {
                let raw = build(self, owner, case, &base)?;
                (Task::Export(base), raw)
            }
            Action::Dismiss { ref session }
            | Action::Install { ref session, .. }
            | Action::Export { ref session } => {
                let mut pending = self
                    .bundle
                    .lock()
                    .map_err(storage)?
                    .take_if(|p| p.session == *session && p.case == case && p.owner == owner)
                    .ok_or_else(changed)?;
                if pending.start.elapsed() > Duration::from_secs(900) {
                    return Err(changed());
                }
                return match (&mut pending.task, &action) {
                    (_, Action::Dismiss { .. }) => Ok(Reply::Cancelled),
                    (Task::Import(doc), Action::Install { personal, .. }) => {
                        let raw = bytes(doc.as_mut())?;
                        if hash(&raw) != pending.digest {
                            return Err(changed());
                        }
                        let data = unpack(&raw)?;
                        verify()?;
                        let draft = data.preview.draft;
                        let result = self.save_collection(
                            owner,
                            case,
                            collections::Save {
                                session,
                                personal: *personal,
                                docs: data.docs,
                                request: None,
                                title: draft.name.clone(),
                                library: None,
                                draft: Some(Box::new(draft)),
                                source: Some(data.preview.source),
                            },
                        )?;
                        let ResultView::Saved {
                            skill: Some(skill),
                            count,
                            ..
                        } = result
                        else {
                            return Err(changed());
                        };
                        Ok(Reply::Saved { skill, count })
                    }
                    (Task::Export(base), Action::Export { .. }) => {
                        let raw = build(self, owner, case, base)?;
                        if hash(&raw) != pending.digest {
                            return Err(changed());
                        }
                        verify()?;
                        match driver.export(
                            "导出已核对的技能包",
                            "案笺技能包.zip",
                            &mut raw.as_slice(),
                        )? {
                            None => Ok(Reply::Cancelled),
                            Some(n) if n == raw.len() as u64 => Ok(Reply::Exported),
                            _ => Err(err("agent_skill_partial_export")),
                        }
                    }
                    _ => Err(changed()),
                };
            }
        };
        let data = unpack(&raw)?;
        verify()?;
        let session = Uuid::new_v4().to_string();
        let export = matches!(&task, Task::Export(_));
        *self.bundle.lock().map_err(storage)? = Some(Pending {
            session: session.clone(),
            owner: owner.into(),
            case: case.into(),
            start: Instant::now(),
            task,
            digest: data.digest,
        });
        Ok(Reply::Preview {
            session,
            preview: Box::new(data.preview),
            files: data.manifest.files,
            version: data.manifest.version,
            declared: data.declared,
            export,
            bytes: raw.len(),
        })
    }
}
