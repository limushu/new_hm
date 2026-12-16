//! PDF format adapter. No paths or passwords come from a model. No
//! extracted text index is written outside the existing conversation.
use super::{DocumentText, FileRef};
use crate::model_chat::err;
use hm_runtime::platform::{DriverError, DriverResult};
use lopdf::{Document, LoadOptions};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Seek},
};

const MAX_CONTAINER: usize = 128 * 1024 * 1024;
const MAX_PAGES: usize = 2000;
const MAX_STREAM: usize = 16 * 1024 * 1024;

fn failure(reason: lopdf::Error) -> DriverError {
    err(match reason {
        lopdf::Error::Decryption(_) | lopdf::Error::InvalidPassword => "agent_pdf_encrypted",
        lopdf::Error::Decompress(lopdf::DecompressError::MemoryLimitExceeded { .. }) => {
            "agent_source_budget"
        }
        _ => "agent_pdf_unreadable",
    })
}

pub(super) fn extract(file: &mut File, expected: &FileRef) -> DriverResult<DocumentText> {
    let size = expected.size;
    if size > MAX_CONTAINER {
        return Err(err("agent_pdf_container"));
    }
    super::pdf(file)?;
    file.rewind()
        .map_err(|_| err("research_attachment_invalid"))?;
    let mut bytes = Vec::with_capacity(size);
    file.take(size as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| err("research_attachment_invalid"))?;
    if bytes.len() != size || format!("{:x}", Sha256::digest(&bytes)) != expected.digest {
        return Err(err("research_attachment_changed"));
    }
    from_bytes(&bytes)
}

pub(in crate::model_chat) fn from_bytes(bytes: &[u8]) -> DriverResult<DocumentText> {
    if bytes.len() > MAX_CONTAINER {
        return Err(err("agent_pdf_container"));
    }
    if !bytes.starts_with(b"%PDF-") {
        return Err(err("agent_pdf_unreadable"));
    }
    std::panic::catch_unwind(|| decode(bytes)).map_err(|_| err("agent_pdf_unreadable"))?
}

fn decode(bytes: &[u8]) -> DriverResult<DocumentText> {
    let doc =
        Document::load_mem_with_options(bytes, LoadOptions::with_max_decompressed_size(MAX_STREAM))
            .map_err(failure)?;
    if doc.is_encrypted() {
        return Err(err("agent_pdf_encrypted"));
    }
    let count = doc.page_iter().take(MAX_PAGES + 1).count();
    if count == 0 {
        return Err(err("agent_pdf_unreadable"));
    }
    if count > MAX_PAGES {
        return Err(err("agent_pdf_pages"));
    }
    let mut body = DocumentText::default();
    for page in 1..=count {
        let text = match doc.extract_text_with_limit(&[page as u32], MAX_STREAM) {
            Ok(value) => value,
            Err(
                reason @ lopdf::Error::Decompress(lopdf::DecompressError::MemoryLimitExceeded {
                    ..
                }),
            ) => return Err(failure(reason)),
            Err(_) => String::new(),
        };
        if text.contains('\u{fffd}') || text.chars().any(|c| c.is_control() && !c.is_whitespace()) {
            body.push("")?;
        } else {
            body.push(&text)?;
        }
    }
    if body.missing() == body.page_count() {
        return Err(err("agent_pdf_no_text"));
    }
    Ok(body)
}
