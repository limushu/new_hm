//! Add native Word comments to existing paragraphs. Untouched package parts are copied verbatim.
use crate::{Error, Result, Store};
use roxmltree::{Document, Node};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    io::{Cursor, Read, Write},
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

const WORD: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const REL: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const TYPES: &str = "http://schemas.openxmlformats.org/package/2006/content-types";
const COMMENT_REL: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments";
const COMMENT_TYPE: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml";
pub const MAX_WORD_BYTES: u64 = 32 * 1024 * 1024;
const MAX: u64 = MAX_WORD_BYTES;
pub const MAX_REVIEW_ITEMS: usize = 32;
pub const DEFAULT_COMMENT_AUTHOR: &str = "案笺案件助手";

pub fn comment_author(name: &str) -> Result<&str> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.encode_utf16().count() > 80
        || name
            .chars()
            .any(|c| c.is_control() || matches!(c, '\u{fffe}' | '\u{ffff}'))
    {
        return Err(Error::Validation("word_comment_author".into()));
    }
    Ok(trimmed)
}
#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct WordComment {
    pub quote: String,
    pub comment: String,
}

fn invalid() -> Error {
    Error::Validation("word_comment_format".into())
}
fn parse(xml: &str) -> Result<Document<'_>> {
    Document::parse(xml).map_err(|_| invalid())
}
fn read_part(zip: &mut ZipArchive<Cursor<&[u8]>>, path: &str) -> Result<String> {
    let file = zip.by_name(path).map_err(|_| invalid())?;
    if file.size() > MAX {
        return Err(invalid());
    }
    let mut text = String::new();
    file.take(MAX + 1)
        .read_to_string(&mut text)
        .map_err(|_| invalid())?;
    if text.len() as u64 > MAX {
        return Err(invalid());
    }
    Ok(text)
}
fn append(xml: &str, namespace: &str, name: &str, extra: &str) -> Result<String> {
    let doc = parse(xml)?;
    let root = doc.root_element();
    if !root.has_tag_name((namespace, name)) {
        return Err(invalid());
    }
    let mut text = xml.to_owned();
    let range = root.range();
    let source = &xml[range.clone()];
    if source.ends_with("/>") {
        let tag = source[1..]
            .split(|c: char| c.is_whitespace() || c == '/')
            .next()
            .ok_or_else(invalid)?;
        text.replace_range(range.end - 2..range.end, &format!(">{extra}</{tag}>"));
    } else {
        let close = source.rfind("</").ok_or_else(invalid)?;
        text.insert_str(range.start + close, extra);
    }
    Ok(text)
}
fn body_paragraphs<'a>(doc: &'a Document<'a>) -> Vec<(Node<'a, 'a>, String)> {
    doc.descendants()
        .filter(|n| {
            n.has_tag_name((WORD, "p")) && n.ancestors().any(|a| a.has_tag_name((WORD, "body")))
        })
        .map(|p| {
            let text = p
                .descendants()
                .filter(|n| {
                    n.has_tag_name((WORD, "t"))
                        && n.ancestors().find(|a| a.has_tag_name((WORD, "p"))) == Some(p)
                })
                .filter_map(|n| n.text())
                .collect::<String>();
            (p, text)
        })
        .collect()
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentComment {
    pub id: String,
    pub author: String,
    pub text: String,
    pub quote: String,
    pub paragraph: Option<usize>,
    pub offset: usize,
}

/// Read anchored review content from the OOXML package, including files imported from Word.
pub fn read_comments(bytes: &[u8]) -> Result<Vec<DocumentComment>> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|_| invalid())?;
    let rel_name = "word/_rels/document.xml.rels";
    if zip.index_for_name(rel_name).is_none() {
        return Ok(vec![]);
    }
    let rels = read_part(&mut zip, rel_name)?;
    let relations = parse(&rels)?;
    let Some(relation) = relations.descendants().find(|n| {
        n.has_tag_name((REL, "Relationship")) && n.attribute("Type") == Some(COMMENT_REL)
    }) else {
        return Ok(vec![]);
    };
    let target = relation.attribute("Target").ok_or_else(invalid)?;
    let path = if let Some(absolute) = target.strip_prefix("/word/") {
        format!("word/{absolute}")
    } else {
        format!("word/{target}")
    };
    if relation.attribute("TargetMode") == Some("External")
        || path.contains(['\\', ':'])
        || path
            .split('/')
            .any(|p| p.is_empty() || p == ".." || p == ".")
    {
        return Err(invalid());
    }
    let notes = read_part(&mut zip, &path)?;
    let notes = parse(&notes)?;
    let main = read_part(&mut zip, "word/document.xml")?;
    let main = parse(&main)?;
    let mut text = String::new();
    let mut starts = BTreeMap::new();
    let mut ends = BTreeMap::new();
    let mut count = 0usize;
    let mut paragraph = 0usize;
    let mut offset = 0usize;
    let body = main
        .descendants()
        .find(|n| n.has_tag_name((WORD, "body")))
        .ok_or_else(invalid)?;
    for n in body
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().namespace() == Some(WORD))
    {
        match n.tag_name().name() {
            "p" => {
                if count > 0 {
                    text.push('\n');
                }
                paragraph = count;
                count += 1;
                offset = 0;
            }
            "t" | "tab" | "br" | "cr" => {
                let segment = match n.tag_name().name() {
                    "tab" => "\t",
                    "br" | "cr" => "\n",
                    _ => n.text().unwrap_or_default(),
                };
                offset += segment.encode_utf16().count();
                text.push_str(segment);
            }
            "commentRangeStart" => {
                if let Some(id) = n.attribute((WORD, "id")) {
                    starts.insert(id, (paragraph, offset, text.len()));
                }
            }
            "commentRangeEnd" => {
                if let Some(id) = n.attribute((WORD, "id")) {
                    ends.insert(id, text.len());
                }
            }
            _ => {}
        }
    }
    let mut result = Vec::new();
    let mut total_quoted_bytes = 0;
    for n in notes
        .root_element()
        .children()
        .filter(|n| n.has_tag_name((WORD, "comment")))
    {
        let Some(id) = n.attribute((WORD, "id")) else {
            continue;
        };
        let entry = starts.get(id);
        let quote = entry
            .and_then(|(_, _, start)| ends.get(id).and_then(|end| text.get(*start..*end)))
            .unwrap_or_default();
        total_quoted_bytes += quote.len() as u64;
        if total_quoted_bytes > MAX || result.len() >= 8192 {
            return Err(invalid());
        }
        let paragraphs = n
            .descendants()
            .filter(|n| n.has_tag_name((WORD, "p")))
            .map(|p| {
                p.descendants()
                    .filter(|r| r.has_tag_name((WORD, "t")))
                    .filter_map(|r| r.text())
                    .collect::<String>()
            })
            .collect::<Vec<_>>();
        result.push(DocumentComment {
            id: id.to_owned(),
            author: n.attribute((WORD, "author")).unwrap_or_default().to_owned(),
            text: paragraphs.join("\n"),
            quote: quote.to_owned(),
            paragraph: entry.map(|v| v.0),
            offset: entry.map_or(0, |v| v.1),
        });
    }
    Ok(result)
}
pub fn preserve_review(original: &[u8], edited: &[u8]) -> Result<()> {
    let conflict = || Error::Validation("word_review_loss".into());
    let before = read_comments(original).map_err(|_| conflict())?;
    if before.is_empty() {
        return Ok(());
    }
    let after: BTreeMap<_, _> = read_comments(edited)
        .map_err(|_| conflict())?
        .into_iter()
        .map(|c| (c.id.clone(), c))
        .collect();
    for old in before {
        let current = after.get(&old.id).ok_or_else(conflict)?;
        if old.text != current.text
            || old.author != current.author
            || (!old.quote.is_empty() && current.quote.is_empty())
        {
            return Err(conflict());
        }
    }
    Ok(())
}
pub fn apply(bytes: &[u8], notes: &[WordComment]) -> Result<Vec<u8>> {
    apply_with_author(bytes, notes, DEFAULT_COMMENT_AUTHOR)
}

pub fn apply_with_author(bytes: &[u8], notes: &[WordComment], author: &str) -> Result<Vec<u8>> {
    let author = quick_xml::escape::escape(comment_author(author)?);
    if bytes.len() as u64 > MAX || notes.is_empty() || notes.len() > MAX_REVIEW_ITEMS {
        return Err(invalid());
    }
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|_| invalid())?;
    if zip.len() > 4096 || zip.file_names().any(|p| p.starts_with("_xmlsignatures/")) {
        return Err(invalid());
    }
    let main = read_part(&mut zip, "word/document.xml")?;
    let types = read_part(&mut zip, "[Content_Types].xml")?;
    let rel_name = "word/_rels/document.xml.rels";
    let rels = if zip.index_for_name(rel_name).is_some() {
        read_part(&mut zip, rel_name)?
    } else {
        format!("<Relationships xmlns=\"{REL}\"/>")
    };
    let rel_doc = parse(&rels)?;
    let comment_rels: Vec<_> = rel_doc
        .descendants()
        .filter(|n| {
            n.has_tag_name((REL, "Relationship")) && n.attribute("Type") == Some(COMMENT_REL)
        })
        .collect();
    if comment_rels.len() > 1 {
        return Err(invalid());
    }
    let target = comment_rels
        .first()
        .and_then(|n| n.attribute("Target"))
        .unwrap_or("comments.xml");
    if target.contains(['/', '\\', ':'])
        || !target.ends_with(".xml")
        || comment_rels
            .iter()
            .any(|n| n.attribute("TargetMode") == Some("External"))
    {
        return Err(invalid());
    }
    let comment_path = format!("word/{target}");
    let original_comments = if zip.index_for_name(&comment_path).is_some() {
        read_part(&mut zip, &comment_path)?
    } else if comment_rels.is_empty() {
        format!("<w:comments xmlns:w=\"{WORD}\"/>")
    } else {
        return Err(invalid());
    };
    let doc = parse(&main)?;
    let old = parse(&original_comments)?;
    let mut used = HashSet::new();
    for n in old.descendants().chain(doc.descendants()).filter(|n| {
        n.is_element()
            && n.tag_name().namespace() == Some(WORD)
            && matches!(
                n.tag_name().name(),
                "comment" | "commentReference" | "commentRangeStart" | "commentRangeEnd"
            )
    }) {
        if let Some(id) = n
            .attribute((WORD, "id"))
            .and_then(|s| s.parse::<u32>().ok())
        {
            used.insert(id);
        }
    }
    let paragraphs = body_paragraphs(&doc);
    let mut edits: BTreeMap<usize, String> = BTreeMap::new();
    let mut new_comments = String::new();
    let mut number = 0u32;
    let mut distinct = HashSet::new();
    for (index, note) in notes.iter().enumerate() {
        let quote = note.quote.trim();
        let comment = note.comment.trim();
        if quote.is_empty()
            || quote.len() > 4096
            || comment.is_empty()
            || comment.len() > 8192
            || !distinct.insert((quote, comment))
            || comment
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        {
            return Err(invalid());
        }
        let mut hits = paragraphs.iter().filter(|(_, text)| text.contains(quote));
        let conflict = || Error::CommentAnchor {
            position: index + 1,
        };
        let (p, _) = hits.next().ok_or_else(conflict)?;
        if hits.next().is_some() {
            return Err(conflict());
        }
        let mut content = p
            .children()
            .filter(|c| c.is_element() && !c.has_tag_name((WORD, "pPr")));
        let first = content.next().ok_or_else(invalid)?;
        let last = content.next_back().unwrap_or(first);
        while used.contains(&number) {
            number = number.checked_add(1).ok_or_else(invalid)?;
        }
        let id = number;
        used.insert(id);
        edits
            .entry(first.range().start)
            .or_default()
            .push_str(&format!(
                "<w:commentRangeStart xmlns:w=\"{WORD}\" w:id=\"{id}\"/>"
            ));
        edits.entry(last.range().end).or_default().insert_str(0,&format!("<w:commentRangeEnd xmlns:w=\"{WORD}\" w:id=\"{id}\"/><w:r xmlns:w=\"{WORD}\"><w:commentReference w:id=\"{id}\"/></w:r>"));
        let body = quick_xml::escape::escape(comment);
        new_comments.push_str(&format!("<w:comment xmlns:w=\"{WORD}\" w:id=\"{id}\" w:author=\"{author}\"><w:p><w:r><w:t xml:space=\"preserve\">{body}</w:t></w:r></w:p></w:comment>"));
    }
    let mut annotated = main.clone();
    for (pos, insert) in edits.into_iter().rev() {
        annotated.insert_str(pos, &insert);
    }
    let mut changed = BTreeMap::from([
        ("word/document.xml".to_owned(), annotated),
        (
            comment_path.clone(),
            append(&original_comments, WORD, "comments", &new_comments)?,
        ),
    ]);
    if comment_rels.is_empty() {
        let mut n = 1;
        while rel_doc
            .descendants()
            .any(|e| e.attribute("Id") == Some(&*format!("rId{n}")))
        {
            n += 1;
        }
        changed.insert(rel_name.into(),append(&rels,REL,"Relationships",&format!("<Relationship xmlns=\"{REL}\" Id=\"rId{n}\" Type=\"{COMMENT_REL}\" Target=\"comments.xml\"/>"))?);
    }
    let part = format!("/{comment_path}");
    let types_doc = parse(&types)?;
    if let Some(entry) = types_doc
        .descendants()
        .find(|n| n.has_tag_name((TYPES, "Override")) && n.attribute("PartName") == Some(&*part))
    {
        if entry.attribute("ContentType") != Some(COMMENT_TYPE) {
            return Err(invalid());
        }
    } else {
        changed.insert("[Content_Types].xml".into(),append(&types,TYPES,"Types",&format!("<Override xmlns=\"{TYPES}\" PartName=\"{part}\" ContentType=\"{COMMENT_TYPE}\"/>"))?);
    }
    write_parts(zip, changed)
}

fn write_parts(
    mut zip: ZipArchive<Cursor<&[u8]>>,
    changed: BTreeMap<String, String>,
) -> Result<Vec<u8>> {
    for xml in changed.values() {
        parse(xml)?;
    }
    let mut output = ZipWriter::new(Cursor::new(Vec::new()));
    for i in 0..zip.len() {
        let file = zip.by_index(i).map_err(|_| invalid())?;
        if !changed.contains_key(file.name()) {
            output.raw_copy_file(file).map_err(|_| invalid())?;
        }
    }
    for (name, data) in changed {
        output
            .start_file(
                name,
                SimpleFileOptions::default().last_modified_time(zip::DateTime::default()),
            )
            .map_err(|_| invalid())?;
        output.write_all(data.as_bytes())?;
    }
    let updated = output.finish().map_err(|_| invalid())?.into_inner();
    Store::validate_word_original(&updated)?;
    Ok(updated)
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Replacement {
    pub before: String,
    pub after: String,
}

/// Replace a unique span of ordinary runs in a single paragraph. Keep run properties,
/// comment markers and all package parts intact. Refuse fields and revision markup.
pub fn replace_text(bytes: &[u8], changes: &[Replacement]) -> Result<Vec<u8>> {
    let fail = || Error::Validation("word_edit_anchor".into());
    if changes.is_empty() || changes.len() > MAX_REVIEW_ITEMS {
        return Err(fail());
    }
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|_| invalid())?;
    if zip.len() > 4096 || zip.file_names().any(|p| p.starts_with("_xmlsignatures/")) {
        return Err(invalid());
    }
    let main = read_part(&mut zip, "word/document.xml")?;
    let xml = parse(&main)?;
    let paragraphs = body_paragraphs(&xml);
    let mut patches = Vec::new();
    for c in changes {
        if c.before.trim().is_empty()
            || c.before == c.after
            || c.before.len() > 16384
            || c.after.len() > 16384
            || c.before
                .chars()
                .chain(c.after.chars())
                .any(char::is_control)
        {
            return Err(fail());
        }
        let mut found = None;
        for (p, text) in &paragraphs {
            if let Some(start) = text.find(&c.before) {
                if found.is_some()
                    || text[start + c.before.chars().next().unwrap().len_utf8()..]
                        .contains(&c.before)
                {
                    return Err(fail());
                }
                found = Some((*p, start, start + c.before.len()));
            }
        }
        let (p, start, end) = found.ok_or_else(fail)?;
        let mut pos = 0;
        let mut affected = Vec::new();
        for t in p.descendants().filter(|n| n.has_tag_name((WORD, "t"))) {
            let body = t.text().unwrap_or("");
            let next = pos + body.len();
            if start < next && end > pos && !body.is_empty() {
                if !t
                    .parent()
                    .is_some_and(|r| r.has_tag_name((WORD, "r")) && r.parent() == Some(p))
                {
                    return Err(fail());
                }
                affected.push((t, start.saturating_sub(pos), (end - pos).min(body.len())));
            }
            pos = next;
        }
        let first = affected.first().ok_or_else(fail)?.0.range().start;
        let last = affected.last().ok_or_else(fail)?.0.range().end;
        if p.descendants().any(|n| {
            n.is_element()
                && n.range().start > first
                && n.range().start < last
                && matches!(
                    n.tag_name().name(),
                    "tab"
                        | "br"
                        | "cr"
                        | "drawing"
                        | "fldChar"
                        | "instrText"
                        | "del"
                        | "ins"
                        | "commentRangeStart"
                        | "commentRangeEnd"
                        | "bookmarkStart"
                        | "bookmarkEnd"
                )
        }) {
            return Err(fail());
        }
        for (i, (t, from, to)) in affected.into_iter().enumerate() {
            let n = t
                .first_child()
                .filter(|n| n.is_text() && n.next_sibling().is_none())
                .ok_or_else(fail)?;
            patches.push((
                n.range(),
                from,
                to,
                if i == 0 { c.after.as_str() } else { "" },
                n.text().unwrap_or(""),
            ));
        }
    }
    patches.sort_by_key(|patch| std::cmp::Reverse((patch.0.start, patch.1)));
    let mut changed = main.clone();
    let mut i = 0;
    while i < patches.len() {
        let (range, _, _, _, original) = &patches[i];
        let mut text = original.to_string();
        let mut last = original.len();
        while i < patches.len() && patches[i].0 == *range {
            let (_, start, end, replacement, _) = &patches[i];
            if *end > last {
                return Err(fail());
            }
            text.replace_range(*start..*end, replacement);
            last = *start;
            i += 1;
        }
        changed.replace_range(range.clone(), &quick_xml::escape::escape(text.as_str()));
    }
    write_parts(zip, BTreeMap::from([("word/document.xml".into(), changed)]))
}

impl Store {
    pub fn case_word_bytes(&self, case: &str, id: &str) -> Result<Vec<u8>> {
        let item = self.material(id)?;
        if item.case_id != case
            || item.kind != "file"
            || !item.name.to_ascii_lowercase().ends_with(".docx")
        {
            return Err(Error::NotFound);
        }
        let mut bytes = Vec::new();
        std::fs::File::open(self.material_path(id)?)?
            .take(MAX + 1)
            .read_to_end(&mut bytes)?;
        Store::validate_word_original(&bytes)?;
        Ok(bytes)
    }
    pub fn annotate_case_word(
        &self,
        case: &str,
        id: &str,
        expected_digest: &str,
        notes: &[WordComment],
    ) -> Result<()> {
        let author = self.setting("word_comment_author")?;
        self.update_case_word(case, id, expected_digest, |original| {
            apply_with_author(
                original,
                notes,
                author.as_deref().unwrap_or(DEFAULT_COMMENT_AUTHOR),
            )
        })
        .map(|_| ())
    }
    pub fn update_case_word(
        &self,
        case: &str,
        id: &str,
        expected_digest: &str,
        edit: impl FnOnce(&[u8]) -> Result<Vec<u8>>,
    ) -> Result<String> {
        let tx = self.connection.unchecked_transaction()?;
        let path = self.material_path(id)?;
        let bytes = self.case_word_bytes(case, id)?;
        if expected_digest != format!("{:x}", Sha256::digest(&bytes)) {
            return Err(Error::Validation("word_comment_changed".into()));
        }
        let revised = edit(&bytes)?;
        Store::validate_word_original(&revised)?;
        let checksum = format!("{:x}", Sha256::digest(&revised));
        let current = format!("{:x}", Sha256::digest(&bytes));
        if checksum == current {
            return Ok(current);
        }
        let stored = format!("版本-{}.docx", &checksum[..32]);
        let dir = path.parent().ok_or_else(invalid)?;
        let dest = dir.join(&stored);
        if !dest.exists() {
            let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
            tmp.write_all(&revised)?;
            tmp.as_file().sync_all()?;
            tmp.persist_noclobber(&dest)
                .map_err(|e| Error::Io(e.error))?;
        } else if std::fs::read(&dest)? != revised {
            return Err(invalid());
        }
        // A change by an external Word editor during preparation invalidates the review.
        if std::fs::read(&path)? != bytes {
            return Err(Error::Validation("word_comment_changed".into()));
        }
        let old = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(invalid)?;
        if tx.execute("UPDATE materials SET storage_name=?1,size=?2 WHERE id=?3 AND case_id=?4 AND storage_name=?5 AND deleted_at IS NULL",
            rusqlite::params![stored,revised.len() as i64,id,case,old])?!=1 {return Err(Error::Validation("word_comment_changed".into()));}
        tx.commit()?;
        Ok(checksum)
    }
}
