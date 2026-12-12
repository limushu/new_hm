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
const MAX: u64 = 32 * 1024 * 1024;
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
pub fn apply(bytes: &[u8], notes: &[WordComment]) -> Result<Vec<u8>> {
    if bytes.len() as u64 > MAX || notes.is_empty() || notes.len() > 32 {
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
    for note in notes {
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
        let (p, _) = hits
            .next()
            .ok_or_else(|| Error::Validation("word_comment_anchor".into()))?;
        if hits.next().is_some() {
            return Err(Error::Validation("word_comment_anchor".into()));
        }
        let mut content = p
            .children()
            .filter(|c| c.is_element() && !c.has_tag_name((WORD, "pPr")));
        let first = content.next().ok_or_else(invalid)?;
        let last = content.last().unwrap_or(first);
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
        new_comments.push_str(&format!("<w:comment xmlns:w=\"{WORD}\" w:id=\"{id}\" w:author=\"案笺案件助手\"><w:p><w:r><w:t xml:space=\"preserve\">{body}</w:t></w:r></w:p></w:comment>"));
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
            .start_file(name, SimpleFileOptions::default())
            .map_err(|_| invalid())?;
        output.write_all(data.as_bytes())?;
    }
    let updated = output.finish().map_err(|_| invalid())?.into_inner();
    Store::validate_word_original(&updated)?;
    Ok(updated)
}

impl Store {
    /// Keep the case material identity and the original archive. Publish the new body by
    /// switching its storage pointer inside one transaction, after the new ZIP has been synced.
    pub fn annotate_case_word(
        &self,
        case: &str,
        id: &str,
        expected_digest: &str,
        notes: &[WordComment],
    ) -> Result<()> {
        let item = self.material(id)?;
        if item.case_id != case || !item.name.to_ascii_lowercase().ends_with(".docx") {
            return Err(Error::NotFound);
        }
        let tx = self.connection.unchecked_transaction()?;
        let path = self.material_path(id)?;
        let file = std::fs::File::open(&path)?;
        let mut bytes = Vec::new();
        file.take(MAX + 1).read_to_end(&mut bytes)?;
        if format!("{:x}", Sha256::digest(&bytes)) != expected_digest {
            return Err(Error::Validation("word_comment_changed".into()));
        }
        let revised = apply(&bytes, notes)?;
        let checksum = format!("{:x}", Sha256::digest(&revised));
        let stored = format!("批注-{}.docx", &checksum[..32]);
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
        Ok(())
    }
}
