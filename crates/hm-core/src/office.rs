//! Read actual workbook cells and slide paragraphs. Only approved text
//! or literal numbers can change. Re-read every visible row after rewriting.
use crate::{
    word_comments::{
        rewrite_parts, rewrite_runs, Replacement, SegmentEdit, WordPlan, MAX_WORD_BYTES,
    },
    Error, Result,
};
use roxmltree::{Document, Node};
use std::{
    collections::{BTreeMap, HashSet},
    io::{Cursor, Read},
    sync::Arc,
};
use zip::ZipArchive;

const SS: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const DRAW: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PPT: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MAX_ROWS: usize = 160_000;
const MAX_TEXT: usize = 16 * 1024 * 1024;
fn invalid() -> Error {
    Error::Validation("agent_source_format".into())
}
fn budget() -> Error {
    Error::Validation("agent_source_budget".into())
}
fn anchor() -> Error {
    Error::Validation("word_edit_anchor".into())
}
fn protected() -> Error {
    Error::Validation("agent_office_protected".into())
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Workbook,
    Presentation,
}
type Package<'a> = ZipArchive<Cursor<&'a [u8]>>;
fn open(data: &[u8], write: bool) -> Result<Package<'_>> {
    if data.len() as u64 > MAX_WORD_BYTES {
        return Err(budget());
    }
    let mut zip = ZipArchive::new(Cursor::new(data)).map_err(|_| invalid())?;
    if zip.len() > 4096
        || zip
            .decompressed_size()
            .is_none_or(|n| n > 256 * 1024 * 1024)
    {
        return Err(budget());
    }
    if !crate::package::unambiguous(data, &mut zip) || zip.by_name("[Content_Types].xml").is_err() {
        return Err(invalid());
    }
    if write {
        let mut seen = HashSet::new();
        for name in zip.file_names() {
            let lower = name.to_lowercase();
            if lower.starts_with("_xmlsignatures/")
                || lower.ends_with("vbaproject.bin")
                || lower.contains("/activex/")
                || lower.contains('\\')
                || lower.split('/').any(|s| s == "..")
                || !seen.insert(lower)
            {
                return Err(protected());
            }
        }
    }
    Ok(zip)
}
fn read(zip: &mut Package<'_>, path: &str, left: &mut u64) -> Result<String> {
    let file = zip.by_name(path).map_err(|_| invalid())?;
    if file.size() > *left {
        return Err(budget());
    }
    let mut s = String::new();
    file.take(*left + 1)
        .read_to_string(&mut s)
        .map_err(|_| invalid())?;
    *left = left.checked_sub(s.len() as u64).ok_or_else(budget)?;
    Ok(s)
}
fn parse(s: &str) -> Result<Document<'_>> {
    Document::parse_with_options(
        s,
        roxmltree::ParsingOptions {
            nodes_limit: 900_000,
            ..Default::default()
        },
    )
    .map_err(|_| invalid())
}
struct Part {
    path: String,
    label: String,
    hidden: bool,
}
fn parts(zip: &mut Package<'_>, fmt: Format, left: &mut u64) -> Result<Vec<Part>> {
    let (root, main, prefix, tag) = match fmt {
        Format::Workbook => ("xl", "workbook.xml", "worksheets/", (SS, "sheet")),
        Format::Presentation => ("ppt", "presentation.xml", "slides/", (PPT, "sldId")),
    };
    let rels = read(zip, &format!("{root}/_rels/{main}.rels"), left)?;
    let map = parse(&rels)?;
    let mut targets = BTreeMap::new();
    for rel in map
        .root_element()
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "Relationship")
    {
        let id = rel.attribute("Id").ok_or_else(invalid)?;
        let target = rel.attribute("Target").ok_or_else(invalid)?;
        if rel.attribute("TargetMode") == Some("External") {
            continue;
        }
        if targets.insert(id, target).is_some() {
            return Err(invalid());
        }
    }
    let main = read(zip, &format!("{root}/{main}"), left)?;
    let index = parse(&main)?;
    let mut result = vec![];
    let mut paths = HashSet::new();
    for (n, element) in index
        .descendants()
        .filter(|n| n.has_tag_name(tag))
        .enumerate()
    {
        let id = element.attribute((REL, "id")).ok_or_else(invalid)?;
        let to = targets.get(id).ok_or_else(invalid)?;
        let local = to.strip_prefix(&format!("/{root}/")).unwrap_or(to);
        if local.starts_with("chartsheets/") {
            continue;
        }
        let leaf = local.strip_prefix(prefix).ok_or_else(invalid)?;
        if leaf.contains(['\\', '/']) || !leaf.ends_with(".xml") || !paths.insert(leaf) {
            return Err(invalid());
        }
        let label = match fmt {
            Format::Presentation => format!("幻灯片 {}", n + 1),
            Format::Workbook => element
                .attribute("name")
                .filter(|v| v.len() <= 200)
                .ok_or_else(invalid)?
                .to_owned(),
        };
        result.push(Part {
            path: format!("{root}/{local}"),
            label,
            hidden: matches!(element.attribute("state"), Some("hidden" | "veryHidden")),
        });
        if result.len() > 2000 {
            return Err(budget());
        }
    }
    Ok(result)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Text,
    Number,
    Locked,
}
#[derive(Clone)]
struct Segment {
    text: String,
    starts: Vec<usize>,
    kind: Kind,
}
impl Segment {
    fn rich(group: Node<'_, '_>, ns: &str) -> Self {
        let mut result = Self {
            text: String::new(),
            starts: vec![],
            kind: Kind::Text,
        };
        for node in group.descendants().filter(|v| v.is_element()) {
            if node.has_tag_name((ns, "t"))
                && !node.ancestors().any(|p| p.has_tag_name((SS, "rPh")))
            {
                if let Some(s) = node.text().filter(|s| !s.is_empty()) {
                    result.text.push_str(s);
                    result.starts.push(node.range().start)
                }
            }
            if node.has_tag_name((ns, "br")) {
                result.text.push('\n');
                result.kind = Kind::Locked
            }
            if node.has_tag_name((ns, "fld")) || node.has_tag_name((SS, "rPh")) {
                result.kind = Kind::Locked
            }
        }
        result
    }
}
struct Row {
    label: String,
    part: Arc<str>,
    data: Arc<Segment>,
    shared: Option<usize>,
}
struct Index {
    rows: Vec<Row>,
    shared: Vec<u32>,
    size: usize,
}
impl Index {
    fn push(&mut self, row: Row) -> Result<()> {
        if row.data.text.trim().is_empty() {
            return Ok(());
        }
        self.size += row.data.text.len() + row.label.len() + 8;
        if self.size > MAX_TEXT || self.rows.len() >= MAX_ROWS {
            return Err(budget());
        }
        self.rows.push(row);
        Ok(())
    }
    fn scan(zip: &mut Package<'_>, fmt: Format) -> Result<Self> {
        let mut left = MAX_WORD_BYTES;
        let shared_path: Arc<str> = "xl/sharedStrings.xml".into();
        let mut strings = vec![];
        if fmt == Format::Workbook && zip.file_names().any(|v| v == &*shared_path) {
            let data = read(zip, &shared_path, &mut left)?;
            for si in parse(&data)?
                .root_element()
                .children()
                .filter(|n| n.has_tag_name((SS, "si")))
            {
                if strings.len() >= MAX_ROWS {
                    return Err(budget());
                }
                strings.push(Arc::new(Segment::rich(si, SS)));
            }
        }
        let mut out = Self {
            rows: vec![],
            shared: vec![0; strings.len()],
            size: 0,
        };
        for part in parts(zip, fmt, &mut left)? {
            let xml = read(zip, &part.path, &mut left)?;
            let path: Arc<str> = part.path.into();
            let doc = parse(&xml)?;
            let root = doc.root_element();
            if fmt == Format::Presentation {
                if !root.has_tag_name((PPT, "sld")) {
                    return Err(invalid());
                }
                if matches!(root.attribute("show"), Some("false" | "0")) {
                    continue;
                }
                for (n, p) in root
                    .descendants()
                    .filter(|v| v.has_tag_name((DRAW, "p")))
                    .enumerate()
                {
                    let data = Arc::new(Segment::rich(p, DRAW));
                    out.push(Row {
                        part: path.clone(),
                        data,
                        shared: None,
                        label: format!("{} · 段 {}", part.label, n + 1),
                    })?;
                }
                continue;
            }
            if !root.has_tag_name((SS, "worksheet")) {
                return Err(invalid());
            }
            let protected = root
                .children()
                .any(|n| n.has_tag_name((SS, "sheetProtection")));
            let hidden_columns = root
                .descendants()
                .filter(|n| {
                    n.has_tag_name((SS, "col"))
                        && matches!(n.attribute("hidden"), Some("true" | "1"))
                })
                .map(|n| Ok((attribute(n, "min")?, attribute(n, "max")?)))
                .collect::<Result<Vec<_>>>()?;
            if hidden_columns.len() > 2048 {
                return Err(budget());
            }
            for c in root.descendants().filter(|v| v.has_tag_name((SS, "c"))) {
                let Some(pos) = c.attribute("r") else {
                    return Err(invalid());
                };
                if pos.len() > 12 || !pos.bytes().all(|b| b.is_ascii_alphanumeric()) {
                    return Err(invalid());
                }
                let column = pos
                    .bytes()
                    .take_while(u8::is_ascii_alphabetic)
                    .try_fold(0u32, |v, ch| {
                        v.checked_mul(26)?
                            .checked_add((ch.to_ascii_uppercase() - b'A' + 1) as u32)
                    })
                    .ok_or_else(invalid)?;
                let hidden = part.hidden
                    || c.parent_element()
                        .is_some_and(|p| matches!(p.attribute("hidden"), Some("1" | "true")))
                    || hidden_columns
                        .iter()
                        .any(|(low, high)| (*low..=*high).contains(&column));
                let typ = c.attribute("t").unwrap_or("n");
                let formula = c.children().any(|e| e.has_tag_name((SS, "f")));
                let (key, mut data, shared) = if typ == "inlineStr" {
                    (path.clone(), Arc::new(Segment::rich(c, SS)), None)
                } else {
                    let Some(v) = c.children().find(|v| v.has_tag_name((SS, "v"))) else {
                        continue;
                    };
                    let Some(value) = v.text() else { continue };
                    if typ == "s" {
                        let id = value.trim().parse::<usize>().map_err(|_| invalid())?;
                        let segment = strings.get(id).ok_or_else(invalid)?;
                        out.shared[id] += 1;
                        (shared_path.clone(), segment.clone(), Some(id))
                    } else {
                        (
                            path.clone(),
                            Arc::new(Segment {
                                text: value.into(),
                                starts: vec![v.range().start],
                                kind: if typ == "n" {
                                    Kind::Number
                                } else {
                                    Kind::Locked
                                },
                            }),
                            None,
                        )
                    }
                };
                if hidden {
                    continue;
                }
                if formula || protected {
                    Arc::make_mut(&mut data).kind = Kind::Locked
                }
                let suffix = if formula {
                    " · 公式缓存"
                } else if typ == "n" {
                    " · 原始数值"
                } else {
                    ""
                };
                out.push(Row {
                    part: key,
                    data,
                    shared,
                    label: format!("{}!{pos}{suffix}", part.label),
                })?
            }
        }
        Ok(out)
    }
}
fn attribute(node: Node<'_, '_>, key: &str) -> Result<u32> {
    node.attribute(key)
        .and_then(|s| s.parse().ok())
        .ok_or_else(invalid)
}

pub fn text(bytes: &[u8], fmt: Format) -> Result<String> {
    let index = Index::scan(&mut open(bytes, false)?, fmt)?;
    let mut out = String::with_capacity(index.size);
    for row in index.rows {
        out.push_str(&row.label);
        out.push_str("　");
        out.push_str(&row.data.text);
        out.push('\n');
    }
    Ok(out)
}

pub fn plan(bytes: &[u8], fmt: Format, changes: &[Replacement]) -> Result<WordPlan> {
    if changes.is_empty() || changes.len() > 40 {
        return Err(anchor());
    }
    let mut zip = open(bytes, true)?;
    let index = Index::scan(&mut zip, fmt)?;
    let mut edits: BTreeMap<&str, Vec<SegmentEdit<'_>>> = BTreeMap::new();
    let mut by_row: BTreeMap<usize, Vec<(usize, usize, &str)>> = BTreeMap::new();
    for (i, change) in changes.iter().enumerate() {
        if change.before == change.after
            || change.before.trim().is_empty()
            || change.before.len() > 16384
            || change.after.len() > 16384
            || change
                .before
                .chars()
                .chain(change.after.chars())
                .any(|c| c.is_control() || matches!(c, '\u{fffe}' | '\u{ffff}'))
        {
            return Err(anchor());
        }
        let mut hits = index.rows.iter().enumerate().filter_map(|(row, r)| {
            r.data
                .text
                .find(&change.before)
                .map(|start| (row, r, start))
        });
        let (n, row, start) = hits.next().ok_or_else(anchor)?;
        let s = &row.data.text;
        if hits.next().is_some() || s.rfind(&change.before) != Some(start) {
            return Err(anchor());
        }
        if row.data.kind == Kind::Locked || row.shared.is_some_and(|at| index.shared[at] != 1) {
            return Err(protected());
        }
        if row.data.kind == Kind::Number && (*s != change.before || !valid_number(&change.after)) {
            return Err(protected());
        }
        let end = start + change.before.len();
        by_row
            .entry(n)
            .or_default()
            .push((start, end, &change.after));
        edits.entry(&row.part).or_default().push(SegmentEdit {
            starts: &row.data.starts,
            range: start..end,
            change,
            index: i,
        });
    }
    let mut expected = vec![];
    for (i, row) in index.rows.iter().enumerate() {
        let mut value = row.data.text.clone();
        if let Some(changes) = by_row.get_mut(&i) {
            changes.sort_by_key(|(start, _, _)| *start);
            let mut bound = value.len();
            for &(start, end, replacement) in changes.iter().rev() {
                if end > bound {
                    return Err(anchor());
                }
                value.replace_range(start..end, replacement);
                bound = start;
            }
            if value.trim().is_empty() || value == row.data.text {
                return Err(anchor());
            }
        }
        expected.push((&row.label, value))
    }
    let mut mixed = vec![];
    let mut changed = BTreeMap::new();
    let mut left = MAX_WORD_BYTES;
    for (path, items) in edits {
        let xml = read(&mut zip, path, &mut left)?;
        changed.insert(path.to_owned(), rewrite_runs(&xml, &items, &mut mixed)?);
    }
    let bytes = rewrite_parts(zip, changed)?;
    let actual = Index::scan(&mut open(&bytes, true)?, fmt)?;
    if expected.len() != actual.rows.len()
        || actual
            .rows
            .iter()
            .zip(expected)
            .any(|(r, (name, text))| r.label != *name || r.data.text != text)
    {
        return Err(invalid());
    }
    mixed.sort_unstable();
    Ok(WordPlan { bytes, mixed })
}
fn valid_number(s: &str) -> bool {
    let body = s.strip_prefix('-').unwrap_or(s);
    let (integer, decimal) = body.split_once('.').unwrap_or((body, ""));
    !integer.is_empty()
        && !body.ends_with('.')
        && (integer == "0" || !integer.starts_with('0'))
        && integer.len() + decimal.len() <= 15
        && integer
            .bytes()
            .chain(decimal.bytes())
            .all(|b| b.is_ascii_digit())
}
#[cfg(test)]
mod tests;
