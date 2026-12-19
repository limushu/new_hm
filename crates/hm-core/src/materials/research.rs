use crate::word_comments::MAX_WORD_BYTES;
use crate::{Error, Result, Store};
use quick_xml::{events::Event, Reader};
use std::io::{Cursor, Read, Seek};

pub const INLINE_BINARY_BYTES: u64 = 8 * 1024 * 1024;
fn invalid() -> Error {
    Error::Validation("research_attachment_invalid".into())
}
fn too_large() -> Error {
    Error::Validation("research_attachment_large".into())
}

impl Store {
    pub const MAX_LEGACY_WORD_BYTES: u64 = super::legacy_word::MAX_CONTAINER;

    /// Extract the main story only. Binary Word is a read-only input.
    pub fn legacy_word_text(bytes: &[u8]) -> Result<String> {
        super::legacy_word::body(bytes)
    }

    /// Selecting a long document does not give a model the entire container.
    /// Only the main XML story is inflated, with an independent expansion cap.
    pub fn word_reference_text(file: std::fs::File) -> Result<String> {
        word_xml(file, MAX_WORD_BYTES as usize)
    }

    pub fn word_review_text(bytes: &[u8]) -> Result<String> {
        read_word_body(Cursor::new(bytes))
    }

    pub fn validate_word_original(bytes: &[u8]) -> Result<()> {
        if bytes.len() as u64 > MAX_WORD_BYTES {
            return Err(Error::Validation("word_review_file_large".into()));
        }
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|_| invalid())?;
        if !zip.file_names().any(|n| n == "[Content_Types].xml") {
            return Err(invalid());
        }
        let entry = zip.by_name("word/document.xml").map_err(|_| invalid())?;
        if entry.size() > MAX_WORD_BYTES {
            return Err(Error::Validation("word_review_xml_large".into()));
        }
        let mut xml = Vec::new();
        entry
            .take(MAX_WORD_BYTES + 1)
            .read_to_end(&mut xml)
            .map_err(|_| invalid())?;
        if xml.len() as u64 > MAX_WORD_BYTES {
            return Err(Error::Validation("word_review_xml_large".into()));
        }
        let mut parser = Reader::from_reader(xml.as_slice());
        let mut document = false;
        let mut body = false;
        let mut end = false;
        loop {
            match parser.read_event().map_err(|_| invalid())? {
                Event::Start(e) if e.local_name().as_ref() == "document" => document = true,
                Event::Start(e) | Event::Empty(e)
                    if document && e.local_name().as_ref() == "body" =>
                {
                    body = true
                }
                Event::End(e) if e.local_name().as_ref() == "document" => end = true,
                Event::DocType(_) => return Err(invalid()),
                Event::Eof => break,
                _ => {}
            }
        }
        if !document || !body || !end {
            return Err(invalid());
        }
        Ok(())
    }
    /// Read only a live, archived file within the requested case. A caller never supplies a path.
    pub fn read_case_attachment(
        &self,
        case_id: &str,
        id: &str,
    ) -> Result<(String, &'static str, Vec<u8>)> {
        let item = self.material(id)?;
        if item.case_id != case_id || item.kind != "file" {
            return Err(Error::NotFound);
        }
        let ext = std::path::Path::new(&item.name)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext == "txt" || ext == "md" {
            return Ok((
                item.name,
                "text/plain",
                self.read_text_document(id)?.into_bytes(),
            ));
        }
        let f = std::fs::File::open(self.material_path(id)?)?;
        if ext == "doc" {
            let mut bytes = Vec::new();
            f.take(Self::MAX_LEGACY_WORD_BYTES + 1)
                .read_to_end(&mut bytes)?;
            return Ok((
                item.name,
                "text/plain",
                Self::legacy_word_text(&bytes)?.into_bytes(),
            ));
        }
        if ext == "docx" {
            if f.metadata()?.len() > MAX_WORD_BYTES {
                return Err(Error::Validation("word_review_file_large".into()));
            }
            return Ok((item.name, "text/plain", read_word_body(f)?.into_bytes()));
        }
        if f.metadata()?.len() > INLINE_BINARY_BYTES {
            return Err(too_large());
        }
        let mut bytes = Vec::new();
        f.take(INLINE_BINARY_BYTES + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > INLINE_BINARY_BYTES {
            return Err(too_large());
        }
        let mime = match ext.as_str() {
            "pdf" if bytes.starts_with(b"%PDF-") => "application/pdf",
            "png" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => "image/png",
            "jpeg" | "jpg" if bytes.starts_with(&[255, 216, 255]) => "image/jpeg",
            "webp" if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(&b"WEBP"[..]) => {
                "image/webp"
            }
            _ => return Err(invalid()),
        };
        Ok((item.name, mime, bytes))
    }
}

fn read_word_body(source: impl Read + Seek) -> Result<String> {
    word_xml(source, 2 * 1024 * 1024)
}

fn word_xml(source: impl Read + Seek, text_limit: usize) -> Result<String> {
    let mut archive = zip::ZipArchive::new(source).map_err(|_| invalid())?;
    let document = archive
        .by_name("word/document.xml")
        .map_err(|_| invalid())?;
    if document.size() > MAX_WORD_BYTES {
        return Err(Error::Validation("word_review_xml_large".into()));
    }
    let mut xml = String::new();
    document
        .take(MAX_WORD_BYTES + 1)
        .read_to_string(&mut xml)
        .map_err(|_| invalid())?;
    if xml.len() as u64 > MAX_WORD_BYTES {
        return Err(Error::Validation("word_review_xml_large".into()));
    }
    word_body(&xml, text_limit)
}

fn word_body(xml: &str, text_limit: usize) -> Result<String> {
    let mut r = Reader::from_str(xml);
    let mut body = String::new();
    let mut in_text = false;
    let mut in_body = false;
    loop {
        match r.read_event().map_err(|_| invalid())? {
            Event::Start(e) if e.local_name().as_ref() == "body" => in_body = true,
            Event::End(e) if e.local_name().as_ref() == "body" => in_body = false,
            Event::Start(e) if in_body && e.local_name().as_ref() == "t" => in_text = true,
            Event::End(e) if e.local_name().as_ref() == "t" => in_text = false,
            Event::Text(t) if in_body && in_text => body.push_str(&t.xml10_content()),
            Event::CData(t) if in_body && in_text => body.push_str(&t.xml10_content()),
            Event::GeneralRef(r) if in_body && in_text => {
                if let Some(c) = r.resolve_char_ref().map_err(|_| invalid())? {
                    body.push(c);
                } else {
                    body.push_str(
                        quick_xml::escape::resolve_xml_entity(r.as_ref()).ok_or_else(invalid)?,
                    );
                }
            }
            Event::End(e) if in_body && e.local_name().as_ref() == "p" => body.push('\n'),
            Event::Empty(e) if in_body && e.local_name().as_ref() == "tab" => body.push('\t'),
            Event::Empty(e) if in_body && e.local_name().as_ref() == "br" => body.push('\n'),
            Event::DocType(_) => return Err(invalid()),
            Event::Eof => break,
            _ => {}
        }
        if body.len() > text_limit {
            return Err(Error::Validation("word_review_text_large".into()));
        }
    }
    if body.trim().is_empty() {
        return Err(invalid());
    }
    Ok(body)
}
