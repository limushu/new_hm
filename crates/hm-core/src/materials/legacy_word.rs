//! Read only the main story in Word 97–2003 binary documents. MS-DOC §2.4.1,
//! §2.9.73. Never scan unused sectors, load external fields or execute macros.
//! A saved field's display value can be read, its instruction must stay local.
use crate::{Error, Result};
use std::io::{Cursor, Read, Seek, SeekFrom};

pub(super) const MAX_CONTAINER: u64 = 128 * 1024 * 1024;
const MAX_CHARS: usize = 8 * 1024 * 1024;
const MAX_CLX: usize = 8 * 1024 * 1024;

fn invalid() -> Error {
    Error::Validation("word_review_legacy_format".into())
}
fn large() -> Error {
    Error::Validation("word_review_legacy_large".into())
}

fn u16le(bytes: &[u8], at: usize) -> Result<u16> {
    let b = bytes.get(at..at + 2).ok_or_else(invalid)?;
    Ok(u16::from_le_bytes([b[0], b[1]]))
}
fn u32le(bytes: &[u8], at: usize) -> Result<usize> {
    let b = bytes.get(at..at + 4).ok_or_else(invalid)?;
    Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize)
}
fn compressed(ch: u8) -> u16 {
    match ch {
        0x82 => 0x201a,
        0x83 => 0x0192,
        0x84 => 0x201e,
        0x85 => 0x2026,
        0x86 => 0x2020,
        0x87 => 0x2021,
        0x88 => 0x02c6,
        0x89 => 0x2030,
        0x8a => 0x0160,
        0x8b => 0x2039,
        0x8c => 0x0152,
        0x91 => 0x2018,
        0x92 => 0x2019,
        0x93 => 0x201c,
        0x94 => 0x201d,
        0x95 => 0x2022,
        0x96 => 0x2013,
        0x97 => 0x2014,
        0x98 => 0x02dc,
        0x99 => 0x2122,
        0x9a => 0x0161,
        0x9b => 0x203a,
        0x9c => 0x0153,
        0x9f => 0x0178,
        _ => ch.into(),
    }
}

fn piece_table(mut bytes: &[u8]) -> Result<&[u8]> {
    while bytes.first() == Some(&1) {
        let size = usize::from(u16le(bytes, 1)?);
        bytes = bytes.get(3 + size..).ok_or_else(invalid)?;
    }
    if bytes.first() != Some(&2) {
        return Err(invalid());
    }
    let len = u32le(bytes, 1)?;
    if len < 16 || (len - 4) % 12 != 0 || len != bytes.len() - 5 {
        return Err(invalid());
    }
    Ok(&bytes[5..])
}

fn visible(units: Vec<u16>) -> Result<String> {
    let mut fields = Vec::new();
    let mut hidden = 0;
    let mut text = String::new();
    for unit in char::decode_utf16(units) {
        match unit.map_err(|_| invalid())? {
            '\u{13}' if fields.len() < 64 => {
                fields.push(true);
                hidden += 1;
            }
            '\u{13}' => return Err(invalid()),
            '\u{14}' => {
                let instruction = fields.last_mut().ok_or_else(invalid)?;
                if !*instruction {
                    return Err(invalid());
                }
                *instruction = false;
                hidden -= 1;
            }
            '\u{15}' => {
                if fields.pop().ok_or_else(invalid)? {
                    hidden -= 1;
                }
            }
            _ if hidden > 0 => (),
            '\r' | '\u{7}' | '\u{b}' | '\u{c}' => text.push('\n'),
            '\t' => text.push('\t'),
            ch if !ch.is_control() => text.push(ch),
            _ => (),
        }
    }
    if !fields.is_empty() || text.trim().is_empty() {
        return Err(invalid());
    }
    Ok(text)
}

pub(super) fn body(bytes: &[u8]) -> Result<String> {
    if bytes.len() as u64 > MAX_CONTAINER {
        return Err(large());
    }
    let mut doc = cfb::CompoundFile::open(Cursor::new(bytes)).map_err(|_| invalid())?;
    let mut word = doc.open_stream("/WordDocument").map_err(|_| invalid())?;
    let mut fib = [0; 0x1aa];
    word.read_exact(&mut fib).map_err(|_| invalid())?;
    if u16le(&fib, 0)? != 0xa5ec || u16le(&fib, 2)? < 0xc1 {
        return Err(invalid());
    }
    let flags = u16le(&fib, 10)?;
    if flags & 0x8100 != 0 {
        return Err(Error::Validation("word_review_encrypted".into()));
    }
    let total = u32le(&fib, 0x4c)?;
    let offset = u32le(&fib, 0x1a2)?;
    let len = u32le(&fib, 0x1a6)?;
    if total > MAX_CHARS || len > MAX_CLX {
        return Err(large());
    }
    let stream = if flags & 0x200 != 0 {
        "/1Table"
    } else {
        "/0Table"
    };
    let mut table = doc.open_stream(stream).map_err(|_| invalid())?;
    if offset
        .checked_add(len)
        .is_none_or(|end| end as u64 > table.len())
    {
        return Err(invalid());
    }
    table
        .seek(SeekFrom::Start(offset as u64))
        .map_err(|_| invalid())?;
    let mut clx = vec![0; len];
    table.read_exact(&mut clx).map_err(|_| invalid())?;
    let pieces = piece_table(&clx)?;
    let count = (pieces.len() - 4) / 12;
    let mut text = Vec::with_capacity(total);
    if u32le(pieces, 0)? != 0 || count > 100_000 {
        return Err(invalid());
    }
    let mut buf = Vec::new();
    for i in 0..count {
        let end = u32le(pieces, 4 * (i + 1))?.min(total);
        let n = end.checked_sub(text.len()).ok_or_else(invalid)?;
        let fc = u32le(pieces, 4 * (count + 1) + 8 * i + 2)?;
        let compact = fc & 0x4000_0000 != 0;
        let at = if compact { (fc & 0x3fff_ffff) / 2 } else { fc };
        let size = if compact { n } else { 2 * n };
        if fc & 0x8000_0000 != 0
            || at < fib.len()
            || at.checked_add(size).is_none_or(|e| e as u64 > word.len())
        {
            return Err(invalid());
        }
        word.seek(SeekFrom::Start(at as u64))
            .map_err(|_| invalid())?;
        buf.resize(size, 0);
        word.read_exact(&mut buf).map_err(|_| invalid())?;
        if compact {
            text.extend(buf.iter().copied().map(compressed));
        } else {
            text.extend(
                buf.as_chunks::<2>()
                    .0
                    .iter()
                    .copied()
                    .map(u16::from_le_bytes),
            );
        }
        if text.len() == total {
            return visible(text);
        }
    }
    Err(invalid())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    fn fixture(flags: u16, bad: bool) -> Vec<u8> {
        let mut file = cfb::CompoundFile::create(Cursor::new(Vec::new())).unwrap();
        let first = b"ABC\x97";
        let story = "签收\u{13}PRIVATE\u{14}结果\u{15}\r末段🔍";
        let n = (first.len() + story.encode_utf16().count()) as u32;
        let mut word = vec![0; 2048];
        word[0..2].copy_from_slice(&0xa5ecu16.to_le_bytes());
        word[2..4].copy_from_slice(&0xc1u16.to_le_bytes());
        word[10..12].copy_from_slice(&flags.to_le_bytes());
        word[0x4c..0x50].copy_from_slice(&n.to_le_bytes());
        word[0x1a6..0x1aa].copy_from_slice(&33u32.to_le_bytes());
        word.extend(first);
        word.extend(
            format!("{story}不属于正文")
                .encode_utf16()
                .flat_map(u16::to_le_bytes),
        );
        let mut table = vec![2u8; 33];
        for (at, value) in [
            (1, 28u32),
            (5, 0),
            (9, 4),
            (13, n + 6),
            (19, 0x40001000),
            (27, if bad { 0xffff_ffff } else { 2052 }),
        ] {
            table[at..at + 4].copy_from_slice(&value.to_le_bytes());
        }
        file.create_stream("/WordDocument")
            .unwrap()
            .write_all(&word)
            .unwrap();
        file.create_stream(if flags & 0x200 == 0 {
            "/0Table"
        } else {
            "/1Table"
        })
        .unwrap()
        .write_all(&table)
        .unwrap();
        file.into_inner().into_inner()
    }
    #[test]
    fn legacy_word_reads_unicode_main_story_but_not_field_instructions_or_other_stories() {
        for flag in [0, 0x200] {
            assert_eq!(body(&fixture(flag, false)).unwrap(), "ABC—签收结果\n末段🔍");
        }
        assert!(body(&fixture(0, true)).is_err());
        assert!(
            matches!(body(&fixture(0x100,false)),Err(Error::Validation(code)) if code=="word_review_encrypted")
        );
        assert!(body(b"fake.doc").is_err());
    }
}
