//! Classification is a local hint. A template name is never proof of safe reuse.
use super::{err, extension, sources};
use hm_runtime::platform::DriverResult;
use std::io::{Cursor, Read};

pub(super) struct Review {
    pub category: &'static str,
    pub text: String,
    pub recommended: bool,
}

pub(super) fn likely(name: &str) -> bool {
    let s = name.to_lowercase();
    [
        "模板", "范本", "空白", "样本", "模版", "底稿", "示范", "template", "blank", ".dotx",
        ".potx", ".xltx",
    ]
    .iter()
    .any(|v| s.contains(v))
}
pub(super) fn creatable(ext: &str) -> bool {
    sources::can_extract(ext) || matches!(ext, "pptx" | "xlsx" | "doc")
}
fn office_text(ext: &str, bytes: &[u8]) -> DriverResult<String> {
    let invalid = || err("agent_source_format");
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| invalid())?;
    let ppt = matches!(ext, "potx" | "pptx");
    let main = if ppt {
        "ppt/presentation.xml"
    } else {
        "xl/workbook.xml"
    };
    if zip.by_name(main).is_err() || zip.by_name("[Content_Types].xml").is_err() {
        return Err(invalid());
    }
    let mut parts = zip
        .file_names()
        .filter(|name| {
            name.ends_with(".xml")
                && if ppt {
                    name.starts_with("ppt/slides/slide")
                } else {
                    *name == "xl/sharedStrings.xml" || name.starts_with("xl/worksheets/sheet")
                }
        })
        .map(String::from)
        .collect::<Vec<_>>();
    if parts.len() > 2000 {
        return Err(err("agent_source_budget"));
    }
    parts.sort();
    let mut text = String::new();
    let mut capacity = sources::EXTRACTION_BYTES;
    for path in parts {
        let f = zip.by_name(&path).map_err(|_| invalid())?;
        let mut data = Vec::new();
        f.take(capacity + 1)
            .read_to_end(&mut data)
            .map_err(|_| invalid())?;
        capacity = capacity
            .checked_sub(data.len() as u64)
            .ok_or_else(|| err("agent_source_budget"))?;
        let mut xml = quick_xml::Reader::from_reader(data.as_slice());
        use quick_xml::events::Event;
        let mut reading = false;
        loop {
            match xml.read_event().map_err(|_| invalid())? {
                Event::Start(t) => reading = matches!(t.local_name().as_ref(), "t" | "v"),
                Event::End(_) => reading = false,
                Event::Text(t) if reading => {
                    text.push_str(&t.xml10_content());
                    text.push('\n');
                }
                Event::DocType(_) => return Err(invalid()),
                Event::Eof => break,
                _ => {}
            }
        }
    }
    Ok(text)
}
pub(super) fn analyze(name: &str, bytes: &[u8]) -> DriverResult<Review> {
    if bytes.is_empty() || bytes.len() as u64 > sources::EXTRACTION_BYTES {
        return Err(err("agent_source_budget"));
    }
    let ext = extension(name);
    let text = match ext.as_str() {
        "doc" => hm_core::Store::legacy_word_text(bytes).map_err(|_| err("agent_source_format"))?,
        "docx" | "dotx" => {
            hm_core::Store::validate_word_original(bytes)
                .map_err(|_| err("agent_source_format"))?;
            sources::extract("docx", bytes.to_vec())?
        }
        "pptx" | "potx" | "xlsx" | "xltx" => office_text(&ext, bytes)?,
        "wps" | "wpt" | "dps" | "dpt" | "et" | "ett" | "xls" | "ppt" | "rtf" | "pdf" => {
            String::new()
        }
        _ => sources::extract(&ext, bytes.to_vec())?,
    };
    let fields = ["{{", "____", "【待填", "[待填", "（请填写", "${", "【填写"]
        .iter()
        .any(|token| text.contains(token));
    let specific = [
        "身份证号",
        "委托人：",
        "案号：",
        "收件人：",
        "被告：",
        "原告：",
    ]
    .iter()
    .any(|token| text.contains(token));
    let category = if !creatable(&ext) {
        if ext == "pdf" {
            "仅供参考"
        } else {
            "待转换"
        }
    } else if specific {
        "核对旧案信息"
    } else if fields {
        "含待填字段"
    } else if likely(name) {
        "疑似底本"
    } else {
        "参考资料"
    };
    Ok(Review {
        category,
        recommended: matches!(category, "含待填字段" | "疑似底本" | "核对旧案信息"),
        text,
    })
}
