//! A local preview never produces an observation or a model-readable handle.
//! Reject oversized raster dimensions before handing bytes to the webview.
use super::{err, Candidate, SourceDriver};
use crate::model_chat::originals;
use hm_runtime::platform::DriverResult;
pub const MAX_IMAGE: usize = 16 * 1024 * 1024;
const PIXELS: u64 = 48_000_000;
pub(super) fn supported(name: &str) -> bool {
    matches!(originals::mime(name), Ok("image/png" | "image/jpeg"))
}
pub(in crate::model_chat) fn check_header(mime: &str, bytes: &[u8]) -> DriverResult<()> {
    if bytes.len() > MAX_IMAGE {
        return Err(err("agent_image_too_large"));
    }
    match mime {
        "image/png" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => Ok(()),
        "image/jpeg" if bytes.starts_with(&[0xff, 0xd8, 0xff]) => Ok(()),
        _ => Err(err("agent_result_missing")),
    }
}

fn jpeg_size(bytes: &[u8]) -> Option<(u32, u32)> {
    let mut data = bytes.get(2..)?;
    while !data.is_empty() {
        if *data.first()? != 0xff {
            return None;
        }
        let marker = data.iter().position(|&b| b != 0xff)?;
        let id = data[marker];
        data = &data[marker + 1..];
        if matches!(id, 0x00 | 0xd8..=0xda) {
            return None;
        }
        if matches!(id, 0x01 | 0xd0..=0xd7) {
            continue;
        }
        let length = u16::from_be_bytes(data.get(..2)?.try_into().ok()?) as usize;
        if length < 2 {
            return None;
        }
        let part = data.get(..length)?;
        if matches!(id,0xc0..=0xc3|0xc5..=0xc7|0xc9..=0xcb|0xcd..=0xcf) {
            let height = u16::from_be_bytes(part.get(3..5)?.try_into().ok()?) as u32;
            let width = u16::from_be_bytes(part.get(5..7)?.try_into().ok()?) as u32;
            return Some((width, height));
        }
        data = &data[length..];
    }
    None
}
fn size(mime: &str, bytes: &[u8]) -> Option<(u32, u32)> {
    if mime == "image/png" {
        if bytes.get(8..16)? != b"\0\0\0\rIHDR" {
            return None;
        }
        Some((
            u32::from_be_bytes(bytes.get(16..20)?.try_into().ok()?),
            u32::from_be_bytes(bytes.get(20..24)?.try_into().ok()?),
        ))
    } else {
        jpeg_size(bytes)
    }
}

pub(super) fn preview(driver: &dyn SourceDriver, row: &Candidate) -> DriverResult<Vec<u8>> {
    let changed = || err("agent_source_changed");
    let pic = &row.locator["photo"];
    let title = pic["title"].as_str().ok_or_else(changed)?;
    let version = pic["version"].as_str().ok_or_else(changed)?;
    if !driver.supports_photo_preview()
        || !driver.allow_selected_reads()
        || !supported(title)
        || row.text != format!("{title} · 仅名称")
        || !row.locator["reference"].is_null()
    {
        return Err(changed());
    }
    let mime = originals::mime(title)?;
    let bytes = driver.photo(&pic["locator"], version)?;
    check_header(mime, &bytes).map_err(|e| {
        if e.code == "agent_image_too_large" {
            e
        } else {
            err("agent_photo_invalid")
        }
    })?;
    let (w, h) = size(mime, &bytes)
        .filter(|&(w, h)| w > 0 && h > 0)
        .ok_or_else(|| err("agent_photo_invalid"))?;
    if u64::from(w) * u64::from(h) > PIXELS || w > 32768 || h > 32768 {
        return Err(err("agent_photo_dimensions"));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dimensions_validate_segments_and_ignore_exif_thumbnail() {
        let bytes = [
            0xff, 0xd8, 0xff, 0xe1, 0, 6, 0xff, 0xc0, 0, 0, 0xff, 0xc2, 0, 8, 8, 0x01, 0x23, 0x02,
            0x34, 1,
        ];
        assert_eq!(jpeg_size(&bytes), Some((0x234, 0x123)));
        for i in 0..bytes.len() {
            assert_eq!(jpeg_size(&bytes[..i]), None);
        }
        assert!(jpeg_size(&[0xff, 0xd8, 0xff, 0xe1, 0, 0]).is_none());
        assert!(jpeg_size(&[0xff, 0xd8, 0xff, 0xff]).is_none());
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Address {
    pub session: String,
    pub choice: String,
    pub row: usize,
}
