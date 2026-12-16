//! Local inspection and receipt verification use the same scope and byte
//! checks as agent reads. No index, derivative file or extra permission.
use super::{
    expired, extension, hash, inspect,
    store::{self, Document},
    Base,
};
use crate::model_chat::{
    agent::Source,
    attachments::{self, DocumentText, Location},
    err,
    history::HistoryStore,
    originals, passage, sources, FileRef,
};
use hm_runtime::platform::DriverResult;
use serde::Serialize;

pub(super) fn document(name: &str, bytes: &[u8]) -> DriverResult<DocumentText> {
    if bytes.is_empty() || bytes.len() as u64 > sources::EXTRACTION_BYTES {
        return Err(err("agent_source_budget"));
    }
    if extension(name) == "pdf" {
        return attachments::pdf_document(bytes);
    }
    let body = inspect::analyze(name, bytes)?.text;
    if body.trim().is_empty() {
        return Err(err("agent_source_format"));
    }
    Ok(DocumentText::plain(body))
}

pub(super) fn preview(doc: &Document) -> DriverResult<String> {
    if extension(&doc.name) != "pdf" {
        return Ok(doc.review.text.chars().take(40001).collect());
    }
    let pages = document(&doc.name, &doc.bytes)?;
    let mut preview = pages.coverage();
    for n in 1..=pages.page_count() {
        let p = pages.page(n).ok_or_else(expired)?;
        preview.push_str(&format!("\n\n第 {n} 页\n"));
        preview.extend(pages.body()[p.bytes.clone()].chars().take(40001));
        if preview.len() > 160004 {
            break;
        }
    }
    Ok(preview)
}

pub(in crate::model_chat) fn locate(
    history: &HistoryStore,
    owner: &str,
    case: &str,
    source: &Source,
) -> DriverResult<Location> {
    if source.origin.as_deref() != Some("resource.read") || source.version.len() != 64 {
        return Err(expired());
    }
    let (id, more) = source.id.split_once('/').ok_or_else(expired)?;
    let (revision, key) = more.split_once('/').ok_or_else(expired)?;
    let base = Base {
        id: id.into(),
        revision: revision.into(),
    };
    let db = history.open()?;
    let get = || {
        let (name, bytes) = store::original_bytes(&db, owner, case, &base, key)?;
        if name != source.name || hash(&bytes) != source.version {
            return Err(expired());
        }
        Ok(bytes)
    };
    let bytes = get()?;
    let file = FileRef {
        id: source.id.clone(),
        name: source.name.clone(),
        size: bytes.len(),
        mime: originals::mime(&source.name)
            .unwrap_or("application/octet-stream")
            .into(),
        digest: source.version.clone(),
    };
    let doc = document(&source.name, &bytes)?;
    drop(bytes);
    let checked = attachments::locate_in(file, &doc, source)?;
    get()?;
    Ok(checked)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub digest: String,
    pub coverage: String,
    pub pages: usize,
    pub page: Option<usize>,
    pub start: usize,
    pub end: usize,
    pub text: String,
    pub next: Option<usize>,
    pub hit: Option<usize>,
    pub find_next: Option<usize>,
}
pub(super) fn view(
    name: &str,
    bytes: &[u8],
    offset: usize,
    find: Option<&str>,
    page: Option<usize>,
) -> DriverResult<View> {
    if offset > 32 * 1024 * 1024
        || find.is_some_and(|v| !passage::valid_query(v) || !sources::safe_text(v))
        || (page.is_some() && (find.is_some() || offset != 0))
    {
        return Err(err("agent_source_location"));
    }
    let doc = document(name, bytes)?;
    let mut v = View {
        digest: hash(bytes),
        coverage: doc.coverage(),
        pages: doc.page_count(),
        page,
        start: offset,
        end: offset,
        text: String::new(),
        next: None,
        hit: None,
        find_next: None,
    };
    let from = if let Some(n) = page {
        let p = doc.page(n).ok_or_else(|| err("agent_source_location"))?;
        if p.chars.is_empty() {
            return Ok(v);
        }
        p.chars.start
    } else {
        offset
    };
    if let Some(part) = passage::select(&doc, from, find, 3200, 12000) {
        v.page = part.page;
        v.start = part.start;
        v.end = part.end;
        v.text = part.excerpt;
        v.next = part.next.then_some(part.end);
        v.hit = part.hit.map(|(n, _)| n);
        v.find_next = part.hit.map(|(_, n)| n);
    }
    Ok(v)
}
