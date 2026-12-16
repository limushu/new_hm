//! Structural checks for small, single-disk ZIP packages before interpreting
//! an entry by name. Limits on individual and total expanded sizes belong
//! to the importer.
use std::io::Cursor;
use zip::ZipArchive;

/// A name-based index can collapse exact duplicates. Reject archives where
/// the original directory and the index do not agree, including ZIP64.
pub fn unambiguous(bytes: &[u8], archive: &mut ZipArchive<Cursor<&[u8]>>) -> bool {
    let Some(end) = bytes.windows(4).rposition(|s| s == b"PK\x05\x06") else {
        return false;
    };
    let Some(tail) = bytes.get(end..end + 22) else {
        return false;
    };
    let field = |at: usize| usize::from(u16::from_le_bytes([tail[at], tail[at + 1]]));
    field(4) == 0
        && field(6) == 0
        && field(8) == archive.len()
        && field(10) == archive.len()
        && end + 22 + field(20) == bytes.len()
        && archive.offset() == 0
        && matches!(archive.has_overlapping_files(), Ok(false))
}

#[cfg(test)]
mod tests {
    use super::*;
    use zip::{write::SimpleFileOptions, ZipWriter};
    #[test]
    fn duplicate_not_hidden_by_name_index() {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for key in ["a.xml", "b.xml"] {
            zip.start_file(key, SimpleFileOptions::default()).unwrap()
        }
        let mut raw = zip.finish().unwrap().into_inner();
        let check = |data: &[u8]| {
            ZipArchive::new(Cursor::new(data)).is_ok_and(|mut z| unambiguous(data, &mut z))
        };
        assert!(check(&raw));
        for i in 0..raw.len() - 4 {
            if &raw[i..i + 5] == b"b.xml" {
                raw[i] = b'a';
            }
        }
        assert!(!check(&raw));
    }
}
